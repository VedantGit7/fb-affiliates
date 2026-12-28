/**
 * Split commission against the database (SPEC MT-4). The rules are in network-rules.ts.
 *
 *   splitAt / setSplit      the split in force for a sub, and setting one (a new one ends the one
 *                           before; moving the sub to another master ends it, see setMaster)
 *   applyMasterSplits       the splits a master chose for their subs (one share for all, a group's,
 *                           a sub's own), capped by the highest share staff allow, made into splits
 *                           from now; subs whose split staff set by hand are left alone
 *   createSplits            the two rows of every split commission, for new commissions of a sub
 *                           (any kind, any revision). Run by createOverrides, so everything that
 *                           writes commissions makes them. Idempotent
 *   matureSplits            the sub's side is ready to pay when the commission is
 *   rejectSplitSides        a master's share rejected: the sub's side goes too
 *
 * Refunds reverse both sides with the commission (reconcileOrder), and rejecting the commission
 * rejects both (rejectOverrides).
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { percentUnits } from './calc';
import { splitShare } from './network-rules';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

// ─── Split commission (MT-4) ──────────────────────────────────────

export interface SplitInForce {
  id: string;
  masterId: string;
  percent: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
}

/** The split a sub gives their master at `at`, or null. */
export async function splitAt(db: Db, affiliateId: string, at: Date): Promise<SplitInForce | null> {
  const s = await db.affiliateSplit.findFirst({
    where: {
      affiliateId,
      effectiveFrom: { lte: at },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
    },
    orderBy: { effectiveFrom: 'desc' },
  });
  return s
    ? {
        id: s.id,
        masterId: s.masterId,
        percent: s.percent.toString(),
        effectiveFrom: s.effectiveFrom,
        effectiveTo: s.effectiveTo,
      }
    : null;
}

export class SplitError extends Error {
  constructor(
    public code: 'no_master' | 'later_split' | 'past',
    message: string,
  ) {
    super(message);
    this.name = 'SplitError';
  }
}

/**
 * A sub gives `percent` of their commissions to their current master from `from`; null ends the
 * split from then. The split in force then ends at `from`; one that starts later cannot be passed
 * over (end or delete it first).
 */
export async function setSplit(
  tx: Tx,
  a: {
    affiliateId: string;
    percent: string | null;
    from: Date;
    note?: string | null;
    by?: string | null;
    /** STAFF (by hand, the default) or MASTER (from the master's own choices) */
    source?: 'STAFF' | 'MASTER';
  },
): Promise<{ id: string | null; ended: number }> {
  await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${a.affiliateId} FOR NO KEY UPDATE`;
  const me = await tx.affiliate.findUniqueOrThrow({
    where: { id: a.affiliateId },
    select: { brandId: true, masterId: true },
  });
  if (a.percent != null && !me.masterId)
    throw new SplitError('no_master', 'this partner has no master to split with');
  const later = await tx.affiliateSplit.findFirst({
    where: { affiliateId: a.affiliateId, effectiveFrom: { gt: a.from } },
    select: { id: true },
  });
  if (later) throw new SplitError('later_split', 'a split starts after this date: end or delete it first');
  const ended = await tx.affiliateSplit.updateMany({
    where: {
      affiliateId: a.affiliateId,
      effectiveFrom: { lt: a.from },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: a.from } }],
    },
    data: { effectiveTo: a.from },
  });
  // One starting at the same moment is replaced
  await tx.affiliateSplit.deleteMany({ where: { affiliateId: a.affiliateId, effectiveFrom: a.from } });
  if (a.percent == null) return { id: null, ended: ended.count };
  const row = await tx.affiliateSplit.create({
    data: {
      brandId: me.brandId,
      affiliateId: a.affiliateId,
      masterId: me.masterId as string,
      percent: a.percent,
      effectiveFrom: a.from,
      note: a.note?.slice(0, 500) ?? null,
      source: a.source ?? 'STAFF',
      createdById: a.by ?? null,
    },
    select: { id: true },
  });
  return { id: row.id, ended: ended.count };
}

/** A sub moved to another master (or to the top): their split ends now, and later ones go. */
export async function endSplits(tx: Tx, affiliateId: string, now: Date): Promise<void> {
  await tx.affiliateSplit.deleteMany({ where: { affiliateId, effectiveFrom: { gte: now } } });
  await tx.affiliateSplit.updateMany({
    where: { affiliateId, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
    data: { effectiveTo: now },
  });
}

/** A sub's split share chosen by their master, before the cap: own, else group, else all subs. */
export function chosenShare(c: { own: string | null; group: string | null; all: string | null }): {
  percent: string | null;
  from: 'OWN' | 'GROUP' | 'ALL' | 'NONE';
} {
  if (c.own != null) return { percent: c.own, from: 'OWN' };
  if (c.group != null) return { percent: c.group, from: 'GROUP' };
  if (c.all != null) return { percent: c.all, from: 'ALL' };
  return { percent: null, from: 'NONE' };
}

/** The share that applies: the choice capped at the highest allowed; 0 or nothing is no split. */
export function cappedShare(choice: string | null, max: string): string | null {
  if (choice == null) return null;
  const c = percentUnits(choice);
  if (c <= 0) return null;
  const m = percentUnits(max);
  if (m <= 0) return null;
  return c > m ? String(max) : String(choice);
}

export interface MasterSplitChange {
  affiliateId: string;
  /** The share before and after (null: none) */
  before: string | null;
  after: string | null;
}

const sameShare = (a: string | null, b: string | null) =>
  a == null || b == null ? a === b : percentUnits(a) === percentUnits(b);

/**
 * Makes a master's choices the splits of their direct subs (all, or `subIds`) from `now`: what
 * the master chose for each sub, capped by the highest share allowed for this master (theirs if
 * staff set one, else the programme's). With the programme switch off, splits a master set end.
 * Left alone: subs whose split staff set by hand (splitByStaff) and subs with a split planned for
 * later; a staff split of a sub handed back gives way to the master's choice. Returns the subs whose share changed.
 */
export async function applyMasterSplits(
  tx: Tx,
  a: { masterId: string; subIds?: string[]; now: Date; by?: string | null },
): Promise<MasterSplitChange[]> {
  const master = await tx.affiliate.findUnique({
    where: { id: a.masterId },
    select: {
      subSplitMax: true,
      subSplitDefault: true,
      brand: { select: { masterSplits: true, masterSplitMax: true } },
    },
  });
  if (!master) return [];
  const on = master.brand.masterSplits;
  const max = (master.subSplitMax ?? master.brand.masterSplitMax).toString();
  const all = master.subSplitDefault?.toString() ?? null;
  const subs = await tx.affiliate.findMany({
    where: { masterId: a.masterId, ...(a.subIds && { id: { in: a.subIds } }) },
    select: {
      id: true,
      status: true,
      splitByStaff: true,
      masterSplitPercent: true,
      masterGroup: { select: { percent: true, masterId: true } },
    },
  });
  const changes: MasterSplitChange[] = [];
  for (const s of subs) {
    if (s.splitByStaff) continue;
    const rows = await tx.affiliateSplit.findMany({
      where: { affiliateId: s.id, OR: [{ effectiveTo: null }, { effectiveTo: { gt: a.now } }] },
      select: { percent: true, effectiveFrom: true, source: true, masterId: true },
    });
    if (rows.some((r) => r.effectiveFrom > a.now)) continue;
    // A split staff set stays until staff hand the sub back (splitByStaff off): then it gives way
    const current = rows.find((r) => r.effectiveFrom <= a.now) ?? null;
    const before = current?.percent.toString() ?? null;
    const group =
      s.masterGroup && s.masterGroup.masterId === a.masterId ? s.masterGroup.percent.toString() : null;
    // Declined or closed subs earn nothing: no split for them (one the master set ends)
    const counts = s.status === 'ACTIVE' || s.status === 'PENDING' || s.status === 'SUSPENDED';
    const after =
      on && counts
        ? cappedShare(chosenShare({ own: s.masterSplitPercent?.toString() ?? null, group, all }).percent, max)
        : null;
    const unchanged =
      sameShare(before, after) &&
      (!current || (current.source === 'MASTER' && current.masterId === a.masterId));
    if (unchanged) continue;
    await setSplit(tx, {
      affiliateId: s.id,
      percent: after,
      from: a.now,
      by: a.by ?? null,
      source: 'MASTER',
    });
    if (!sameShare(before, after)) changes.push({ affiliateId: s.id, before, after });
  }
  return changes;
}

export interface CreatedSplit {
  sourceId: string;
  subRowId: string;
  masterRowId: string;
  masterId: string;
  amountCents: number;
}

/**
 * The split rows of these (new) commissions: for each of a sub's own commissions earned while a
 * split was in force, the sub gives up the share (a level-0 SPLIT row of the opposite sign) and
 * their master gets it (a level-1 SPLIT row). Both are held like the commission: the sub's until
 * it is ready to pay, the master's until it is approved. A master who is not active gets none.
 */
export async function createSplits(tx: Tx, sourceIds: readonly string[]): Promise<CreatedSplit[]> {
  if (!sourceIds.length) return [];
  const sources = await tx.commission.findMany({
    where: {
      id: { in: [...sourceIds] },
      tierLevel: 0,
      kind: { notIn: ['SPLIT'] },
      status: { notIn: ['REJECTED', 'CANCELLED'] },
    },
    include: { event: { select: { occurredAt: true } }, affiliate: { select: { referralCode: true } } },
  });
  const out: CreatedSplit[] = [];
  for (const s of sources) {
    if (!s.kind || s.amountCents === 0) continue;
    const at = s.event?.occurredAt ?? s.earnedAt ?? s.createdAt;
    const split = await splitAt(tx, s.affiliateId, at);
    if (!split) continue;
    // Once per commission; a level-1 row already there (an override) keeps it as it is
    const existing = await tx.commission.count({ where: { sourceCommissionId: s.id } });
    if (existing) continue;
    const master = await tx.affiliate.findUnique({
      where: { id: split.masterId },
      select: { userId: true, referralCode: true, status: true },
    });
    if (!master || master.status !== 'ACTIVE') continue;
    const share = splitShare(s.amountCents, split.percent);
    if (share === 0) continue;
    const common = {
      brandId: s.brandId,
      traderId: s.traderId,
      planId: s.planId,
      planVersion: s.planVersion,
      kind: 'SPLIT' as const,
      baseCents: s.amountCents,
      rate: percentUnits(split.percent) / 1_000_000,
      revision: s.revision,
      earnedAt: at,
      period: s.period,
      recalculationId: s.recalculationId,
      maturesAt: s.maturesAt,
      status: 'PENDING' as const,
      sourceCommissionId: s.id,
    };
    const calc = {
      split: true,
      percent: split.percent,
      sourceKind: s.kind,
      sourceCents: s.amountCents,
      sub: s.affiliate.referralCode,
      master: master.referralCode,
    };
    const subRow = await tx.commission.create({
      data: {
        ...common,
        affiliateId: s.affiliateId,
        userId: s.userId,
        tierLevel: 0,
        amountCents: -share,
        sourceAffiliateId: split.masterId,
        calc: { ...calc, side: 'sub' },
      },
      select: { id: true },
    });
    const masterRow = await tx.commission.create({
      data: {
        ...common,
        affiliateId: split.masterId,
        userId: master.userId,
        tierLevel: 1,
        amountCents: share,
        sourceAffiliateId: s.affiliateId,
        calc: { ...calc, side: 'master' },
      },
      select: { id: true },
    });
    out.push({
      sourceId: s.id,
      subRowId: subRow.id,
      masterRowId: masterRow.id,
      masterId: split.masterId,
      amountCents: share,
    });
  }
  return out;
}

/** A sub's split rows wait for their commission: ready to pay when it is (or later). */
export async function matureSplits(db: Db, now: Date): Promise<number> {
  return db.$executeRaw`
    UPDATE commissions o SET status = 'READY', updated_at = ${now}
      FROM commissions s
     WHERE o.source_commission_id = s.id AND o.kind::text = 'SPLIT' AND o.tier_level = 0
       AND o.status = 'PENDING' AND o.matures_at <= ${now}
       AND s.status::text IN ('READY', 'IN_APPROVAL', 'APPROVED', 'PAID')`;
}

/**
 * The master's share of a split was rejected (in the master's payment): the sub keeps it, so
 * their side goes too while it is not paid yet.
 */
export async function rejectSplitSides(
  db: Db,
  rejectedIds: readonly string[],
  reason: string,
  by: string | null,
): Promise<number> {
  if (!rejectedIds.length) return 0;
  const masters = await db.commission.findMany({
    where: { id: { in: [...rejectedIds] }, kind: 'SPLIT', tierLevel: 1 },
    select: { sourceCommissionId: true },
  });
  const sources = masters.map((m) => m.sourceCommissionId).filter((x): x is string => !!x);
  if (!sources.length) return 0;
  const r = await db.commission.updateMany({
    where: {
      sourceCommissionId: { in: sources },
      kind: 'SPLIT',
      tierLevel: 0,
      status: { in: ['PENDING', 'READY', 'IN_APPROVAL'] },
    },
    data: { status: 'REJECTED', reason: `master's share rejected: ${reason}`.slice(0, 500), approvedBy: by },
  });
  return r.count;
}
