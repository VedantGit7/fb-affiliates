/**
 * Sub-affiliates against the database (SPEC MT-1..5).
 *
 *   setMaster         put a partner (and everyone below them) under a master, or at the top.
 *                     The tree is a closure table (affiliate_tree), changed under one lock, and a
 *                     partner can never end up below themselves
 *   chainOf           a partner's masters, nearest first, at any depth
 *   createOverrides   the masters' overrides on new commissions of their subs (any kind, any
 *                     revision): one per master with a rate for that level, made at the master's
 *                     plan in force when the sub earned it. Idempotent. Split commissions (MT-4,
 *                     splits.ts) are made first: a sub who splits with their master gives them
 *                     a share instead of the master's level-1 override, so the master never gets both
 *   matureOverrides   an override is held (PENDING) until its sub's commission is approved for
 *                     payment, and its own hold is over; then it is READY for the master's payment
 *   rejectOverrides   rejecting a sub's commission rejects the overrides made on it
 *
 * Refunds need nothing here: an override sits on the same event as the sub's commission, so the
 * refund reverses it in the same proportion (reconcileOrder), with a clawback if it was paid.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { resolvePlan } from './apply';
import { carriesSale, overrideLine, readOverrides } from './override-rules';
import { applyMasterSplits, createSplits, endSplits } from './splits';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

export class TreeError extends Error {
  constructor(
    public code: 'not_found' | 'self' | 'cycle',
    message: string,
  ) {
    super(message);
    this.name = 'TreeError';
  }
}

/** Statuses of a sub's commission that let its overrides be paid */
const SOURCE_APPROVED = ['APPROVED', 'PAID'] as const;

export interface SetMasterInput {
  affiliateId: string;
  /** null = no master (top of the tree) */
  masterId: string | null;
  reason?: string | null;
  by?: string | null;
  /** How the partner joined, when this is their sign-up (STAFF: added by staff under the master) */
  via?: 'SUB_LINK' | 'INVITE' | 'STAFF';
  now?: Date;
}

/** Moves a partner and their whole subtree. Returns false when nothing changed. */
export async function setMaster(tx: Tx, input: SetMasterInput): Promise<boolean> {
  const { affiliateId, masterId } = input;
  const now = input.now ?? new Date();
  // Every tree change waits for the one before, so two moves can never make a loop together
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('affiliate_tree'))::text`;
  const me = await tx.affiliate.findUnique({
    where: { id: affiliateId },
    select: { brandId: true, masterId: true },
  });
  if (!me) throw new TreeError('not_found', 'partner not found');
  if (me.masterId === masterId) return false;
  if (masterId) {
    if (masterId === affiliateId) throw new TreeError('self', 'a partner cannot be their own master');
    const master = await tx.affiliate.findUnique({ where: { id: masterId }, select: { brandId: true } });
    if (!master || master.brandId !== me.brandId) throw new TreeError('not_found', 'master not found');
    const below = await tx.affiliateTree.findUnique({
      where: { ancestorId_descendantId: { ancestorId: affiliateId, descendantId: masterId } },
      select: { depth: true },
    });
    if (below) throw new TreeError('cycle', 'the master is one of this partner’s own subs');
  }
  // Detach: the links from the partner's old ancestors to the partner and their subtree
  await tx.$executeRaw`
    DELETE FROM affiliate_tree t
     WHERE t.descendant_id IN (SELECT descendant_id FROM affiliate_tree WHERE ancestor_id = ${affiliateId}
                               UNION SELECT ${affiliateId})
       AND t.ancestor_id IN (SELECT ancestor_id FROM affiliate_tree WHERE descendant_id = ${affiliateId})`;
  // Attach: the new master and their ancestors above the partner and their subtree
  if (masterId)
    await tx.$executeRaw`
      INSERT INTO affiliate_tree (ancestor_id, descendant_id, depth)
      SELECT a.ancestor_id, d.descendant_id, a.depth + d.depth + 1
        FROM (SELECT ancestor_id, depth FROM affiliate_tree WHERE descendant_id = ${masterId}
              UNION ALL SELECT ${masterId}, 0) a
       CROSS JOIN (SELECT descendant_id, depth FROM affiliate_tree WHERE ancestor_id = ${affiliateId}
                   UNION ALL SELECT ${affiliateId}, 0) d`;
  await tx.affiliate.update({
    where: { id: affiliateId },
    data: {
      masterId,
      masterSince: masterId ? now : null,
      ...(input.via && { joinedVia: input.via }),
      // The old master's choices for this sub, and staff's hand on its split, end with the move
      masterSplitPercent: null,
      masterGroupId: null,
      splitByStaff: false,
    },
  });
  // A split was agreed with the old master (MT-4)
  await endSplits(tx, affiliateId, now);
  // The new master's share for all their subs (or none) applies from now
  if (masterId) await applyMasterSplits(tx, { masterId, subIds: [affiliateId], now, by: input.by ?? null });
  await tx.affiliateMasterChange.create({
    data: {
      affiliateId,
      fromMasterId: me.masterId,
      toMasterId: masterId,
      reason: input.reason?.slice(0, 500) ?? null,
      changedById: input.by ?? null,
      createdAt: now,
    },
  });
  return true;
}

export interface ChainMember {
  id: string;
  /** Levels above the partner: 1 = their master */
  depth: number;
  userId: string;
  referralCode: string;
  name: string;
  partnerGroupId: string | null;
  country: string | null;
  /** Only active partners earn overrides */
  active: boolean;
}

/** The partner's masters, nearest first. */
export async function chainOf(db: Db, affiliateId: string): Promise<ChainMember[]> {
  const rows = await db.affiliateTree.findMany({
    where: { descendantId: affiliateId },
    orderBy: { depth: 'asc' },
    select: {
      depth: true,
      ancestor: {
        select: {
          id: true,
          userId: true,
          referralCode: true,
          partnerGroupId: true,
          country: true,
          status: true,
          user: { select: { name: true } },
        },
      },
    },
  });
  return rows.map((r) => ({
    id: r.ancestor.id,
    depth: r.depth,
    userId: r.ancestor.userId,
    referralCode: r.ancestor.referralCode,
    name: r.ancestor.user.name,
    partnerGroupId: r.ancestor.partnerGroupId,
    country: r.ancestor.country,
    active: r.ancestor.status === 'ACTIVE',
  }));
}

export interface CreatedOverride {
  id: string;
  affiliateId: string;
  level: number;
  kind: string;
  amountCents: number;
}

/** The masters' overrides on these (new) commissions of their subs. */
export async function createOverrides(tx: Tx, sourceIds: readonly string[]): Promise<CreatedOverride[]> {
  if (!sourceIds.length) return [];
  await createSplits(tx, sourceIds);
  const sources = await tx.commission.findMany({
    where: {
      id: { in: [...sourceIds] },
      tierLevel: 0,
      kind: { notIn: ['SPLIT'] },
      status: { notIn: ['REJECTED', 'CANCELLED'] },
    },
    include: {
      event: { select: { occurredAt: true } },
      affiliate: { select: { referralCode: true } },
    },
  });
  const chains = new Map<string, ChainMember[]>();
  const kindsOnSale = new Map<string, string[]>();
  const created: CreatedOverride[] = [];
  for (const s of sources) {
    if (!s.kind) continue;
    let chain = chains.get(s.affiliateId);
    if (!chain) {
      chain = await chainOf(tx, s.affiliateId);
      chains.set(s.affiliateId, chain);
    }
    if (!chain.length) continue;
    const at = s.event?.occurredAt ?? s.earnedAt ?? s.createdAt;
    let kinds: string[] = [];
    if (s.eventId && (s.kind === 'CPA' || s.kind === 'REVSHARE')) {
      kinds = kindsOnSale.get(s.eventId) ?? [];
      if (!kindsOnSale.has(s.eventId)) {
        kinds = (
          await tx.commission.findMany({
            where: { eventId: s.eventId, tierLevel: 0, revision: 0 },
            select: { kind: true },
          })
        ).map((c) => c.kind as string);
        kindsOnSale.set(s.eventId, kinds);
      }
    }
    const done = new Set(
      (
        await tx.commission.findMany({ where: { sourceCommissionId: s.id }, select: { tierLevel: true } })
      ).map((c) => c.tierLevel),
    );
    for (const m of chain) {
      if (!m.active || done.has(m.depth)) continue;
      const resolved = await resolvePlan(tx, s.brandId, {
        campaignId: null,
        affiliateId: m.id,
        partnerGroupId: m.partnerGroupId,
        country: m.country,
        at,
        acquiredAt: at,
      });
      const rules = readOverrides(resolved?.plan.overrides);
      if (!resolved || !rules) continue;
      const line = overrideLine(rules, m.depth, {
        kind: s.kind,
        amountCents: s.amountCents,
        baseCents: s.baseCents,
        revision: s.revision,
        carriesSale: carriesSale(s.kind, kinds),
      });
      if (!line) continue;
      const row = await tx.commission.create({
        data: {
          brandId: s.brandId,
          affiliateId: m.id,
          userId: m.userId,
          eventId: s.eventId,
          traderId: s.traderId,
          planId: resolved.plan.id,
          planVersion: resolved.plan.version,
          tierLevel: m.depth,
          kind: s.kind,
          amountCents: line.amountCents,
          baseCents: line.baseCents,
          rate: line.rate,
          revision: s.revision,
          earnedAt: s.earnedAt,
          period: s.period,
          recalculationId: s.recalculationId,
          maturesAt: s.maturesAt,
          // Held until the sub's commission is approved for payment (matureOverrides)
          status: 'PENDING',
          sourceCommissionId: s.id,
          sourceAffiliateId: s.affiliateId,
          calc: { ...line.calc, sub: s.affiliate.referralCode, sourceCents: s.amountCents },
        },
        select: { id: true },
      });
      created.push({
        id: row.id,
        affiliateId: m.id,
        level: m.depth,
        kind: s.kind,
        amountCents: line.amountCents,
      });
    }
  }
  return created;
}

/** PENDING overrides whose hold is over and whose sub's commission is approved → READY. */
export async function matureOverrides(db: Db, now: Date): Promise<number> {
  return db.$executeRaw`
    UPDATE commissions o SET status = 'READY', updated_at = ${now}
      FROM commissions s
     WHERE o.source_commission_id = s.id AND o.tier_level > 0 AND o.status = 'PENDING'
       AND o.matures_at <= ${now} AND s.status::text IN (${SOURCE_APPROVED[0]}, ${SOURCE_APPROVED[1]})`;
}

/** The overrides made on these sub commissions are rejected with them (they are never approved first). */
export async function rejectOverrides(
  db: Db,
  sourceIds: readonly string[],
  reason: string,
  by: string | null,
): Promise<number> {
  if (!sourceIds.length) return 0;
  const r = await db.commission.updateMany({
    where: {
      sourceCommissionId: { in: [...sourceIds] },
      status: { in: ['PENDING', 'READY', 'IN_APPROVAL'] },
    },
    data: {
      status: 'REJECTED',
      reason: `sub's commission rejected: ${reason}`.slice(0, 500),
      approvedBy: by,
    },
  });
  return r.count;
}

export interface TreeNode {
  id: string;
  masterId: string | null;
  /** Levels below the root: 1 = the root's own subs */
  depth: number;
}

/** Everyone below a partner, at any depth, nearest first. */
export async function subtreeOf(db: Db, affiliateId: string): Promise<TreeNode[]> {
  const rows = await db.affiliateTree.findMany({
    where: { ancestorId: affiliateId },
    orderBy: [{ depth: 'asc' }, { descendantId: 'asc' }],
    select: { depth: true, descendant: { select: { id: true, masterId: true } } },
  });
  return rows.map((r) => ({ id: r.descendant.id, masterId: r.descendant.masterId, depth: r.depth }));
}
