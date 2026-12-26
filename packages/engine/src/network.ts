/**
 * The binary tree and binary bonus against the database (SPEC BEY-12). The rules are in
 * network-rules.ts; split commissions (MT-4) are in splits.ts.
 *
 *   placeBinary             put a partner (with everyone placed below them) under a parent on one
 *                           side of the binary tree, a closure table changed under one lock
 *   binarySpot              where a new partner goes under a master: the bottom of one leg
 *   settleBinaryPeriods     per ended week or month, the binary bonus of every partner whose plan
 *                           has one, written as the difference from what was paid (so runs can be
 *                           repeated); the carry-forward of each period is kept in binary_periods
 *   previewBinary           a partner's legs and pairing for any period, the running one included
 */
import { Prisma, type PrismaClient } from '@fb/db';
import { zonedNow } from '@fb/shared/time-zone';
import {
  type BinaryResult,
  type BinaryRules,
  binaryPair,
  binaryPeriodByKey,
  binaryPeriodOf,
  endedBinaryPeriods,
  previousBinaryPeriod,
  readBinary,
} from './network-rules';
import { paidFor, planAt, type SettledPeriod, writeDelta } from './periodic';
import type { Period } from './tier-rules';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;
type Side = 'LEFT' | 'RIGHT';

// ─── Binary tree (BEY-12) ─────────────────────────────────────────

export class BinaryTreeError extends Error {
  constructor(
    public code: 'not_found' | 'self' | 'cycle' | 'taken' | 'has_children',
    message: string,
  ) {
    super(message);
    this.name = 'BinaryTreeError';
  }
}

const lockTree = (tx: Tx) => tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('binary_tree'))::text`;

/**
 * Puts a partner (and everyone placed below them) under `parentId` on `side`. The spot must be
 * free, and the parent cannot be below the partner. Returns false when nothing changed.
 */
export async function placeBinary(
  tx: Tx,
  a: { affiliateId: string; parentId: string; side: Side; now?: Date },
): Promise<boolean> {
  const now = a.now ?? new Date();
  await lockTree(tx);
  if (a.parentId === a.affiliateId)
    throw new BinaryTreeError('self', 'a partner cannot be placed under themselves');
  const [me, parent] = await Promise.all([
    tx.affiliate.findUnique({
      where: { id: a.affiliateId },
      select: { brandId: true, binaryParentId: true, binarySide: true },
    }),
    tx.affiliate.findUnique({ where: { id: a.parentId }, select: { brandId: true } }),
  ]);
  if (!me) throw new BinaryTreeError('not_found', 'partner not found');
  if (!parent || parent.brandId !== me.brandId) throw new BinaryTreeError('not_found', 'parent not found');
  if (me.binaryParentId === a.parentId && me.binarySide === a.side) return false;
  const below = await tx.binaryTree.findUnique({
    where: { ancestorId_descendantId: { ancestorId: a.affiliateId, descendantId: a.parentId } },
    select: { depth: true },
  });
  if (below) throw new BinaryTreeError('cycle', 'the parent is placed below this partner');
  const taken = await tx.affiliate.findFirst({
    where: { binaryParentId: a.parentId, binarySide: a.side },
    select: { referralCode: true },
  });
  if (taken)
    throw new BinaryTreeError(
      'taken',
      `the ${a.side.toLowerCase()} side of that partner is taken (by ${taken.referralCode})`,
    );
  await detach(tx, a.affiliateId);
  await tx.$executeRaw`
    INSERT INTO binary_tree (ancestor_id, descendant_id, depth, leg)
    SELECT x.ancestor_id, d.descendant_id, x.depth + d.depth + 1, x.leg
      FROM (SELECT ancestor_id, depth, leg FROM binary_tree WHERE descendant_id = ${a.parentId}
            UNION ALL SELECT ${a.parentId}, 0, ${a.side}::"BinarySide") x
     CROSS JOIN (SELECT descendant_id, depth FROM binary_tree WHERE ancestor_id = ${a.affiliateId}
                 UNION ALL SELECT ${a.affiliateId}, 0) d`;
  await tx.affiliate.update({
    where: { id: a.affiliateId },
    data: { binaryParentId: a.parentId, binarySide: a.side, binaryPlacedAt: now },
  });
  return true;
}

/** The links from a partner's binary ancestors to the partner and everyone placed below them. */
async function detach(tx: Tx, affiliateId: string) {
  await tx.$executeRaw`
    DELETE FROM binary_tree t
     WHERE t.descendant_id IN (SELECT descendant_id FROM binary_tree WHERE ancestor_id = ${affiliateId}
                               UNION SELECT ${affiliateId})
       AND t.ancestor_id IN (SELECT ancestor_id FROM binary_tree WHERE descendant_id = ${affiliateId})`;
}

/** Takes a partner out of the binary tree; only one with nobody placed below them. */
export async function removeFromBinary(tx: Tx, affiliateId: string): Promise<boolean> {
  await lockTree(tx);
  const me = await tx.affiliate.findUnique({
    where: { id: affiliateId },
    select: { binaryParentId: true, _count: { select: { binaryChildren: true } } },
  });
  if (!me) throw new BinaryTreeError('not_found', 'partner not found');
  if (me._count.binaryChildren)
    throw new BinaryTreeError('has_children', 'partners are placed below this one: move them first');
  if (!me.binaryParentId) return false;
  await detach(tx, affiliateId);
  await tx.affiliate.update({
    where: { id: affiliateId },
    data: { binaryParentId: null, binarySide: null, binaryPlacedAt: null },
  });
  return true;
}

/** How many partners are placed in each leg of a partner. */
export async function legCounts(db: Db, affiliateId: string): Promise<Record<Side, number>> {
  const rows = await db.binaryTree.groupBy({ by: ['leg'], where: { ancestorId: affiliateId }, _count: true });
  const out: Record<Side, number> = { LEFT: 0, RIGHT: 0 };
  for (const r of rows) out[r.leg] = r._count;
  return out;
}

/**
 * The free spot for a new partner under `rootId`: the bottom of its left or right leg (always
 * taking that side on the way down), or of whichever leg has fewer partners.
 */
export async function binarySpot(
  db: Db,
  rootId: string,
  mode: 'LEFT' | 'RIGHT' | 'WEAKER',
): Promise<{ parentId: string; side: Side }> {
  let side: Side = mode === 'RIGHT' ? 'RIGHT' : 'LEFT';
  if (mode === 'WEAKER') {
    const c = await legCounts(db, rootId);
    side = c.RIGHT < c.LEFT ? 'RIGHT' : 'LEFT';
  }
  let at = rootId;
  for (let i = 0; i < 10_000; i++) {
    const child = await db.affiliate.findFirst({
      where: { binaryParentId: at, binarySide: side },
      select: { id: true },
    });
    if (!child) return { parentId: at, side };
    at = child.id;
  }
  throw new Error('binary leg too deep');
}

/** Places a new sub under their master as the programme's binary placement says (or not). */
export async function autoPlaceBinary(
  tx: Tx,
  affiliateId: string,
  masterId: string,
  now: Date,
): Promise<boolean> {
  const brand = await tx.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { binaryParentId: true, brand: { select: { binaryPlacement: true } } },
  });
  const mode = brand.brand.binaryPlacement;
  if (mode === 'OFF' || brand.binaryParentId) return false;
  await lockTree(tx);
  const spot = await binarySpot(tx, masterId, mode);
  return placeBinary(tx, { affiliateId, parentId: spot.parentId, side: spot.side, now });
}

// ─── Binary bonus (BEY-12) ────────────────────────────────────────

/** Each leg's volume over a period: its partners' daily totals. */
export async function legVolumes(
  db: Db,
  affiliateId: string,
  basis: BinaryRules['basis'],
  period: Period,
): Promise<Record<Side, number>> {
  const measure = basis === 'TRADING_VOLUME' ? LEG_VOLUME : LEG_NET_REVENUE;
  const rows = await db.$queryRaw<{ leg: Side; cents: bigint | null }[]>`
    SELECT bt.leg::text AS leg, SUM(${measure})::bigint AS cents
      FROM binary_tree bt JOIN daily_stats ds ON ds.affiliate_id = bt.descendant_id
     WHERE bt.ancestor_id = ${affiliateId} AND ds.day >= ${period.start} AND ds.day < ${period.end}
     GROUP BY bt.leg`;
  const out: Record<Side, number> = { LEFT: 0, RIGHT: 0 };
  for (const r of rows) out[r.leg] = Number(r.cents ?? 0);
  return out;
}
// What a leg's volume is made of: its partners' net revenue (sales less refunds) or traders' volume
const LEG_NET_REVENUE = Prisma.sql`ds.revenue_cents - ds.refund_cents`;
const LEG_VOLUME = Prisma.sql`ds.volume_cents`;

export interface BinaryWorked extends BinaryResult {
  period: string;
  planId: string;
  rules: BinaryRules;
}

/** A partner's binary bonus for a period under a plan's rules, carrying in from the period before. */
export async function binaryFor(
  db: Db,
  a: { affiliateId: string; planId: string; rules: BinaryRules; period: Period },
): Promise<BinaryWorked> {
  const prev = previousBinaryPeriod(a.period, a.rules.period);
  const [before, legs] = await Promise.all([
    db.binaryPeriod.findUnique({
      where: {
        affiliateId_planId_period: { affiliateId: a.affiliateId, planId: a.planId, period: prev.key },
      },
      select: { carryOutLeft: true, carryOutRight: true },
    }),
    legVolumes(db, a.affiliateId, a.rules.basis, a.period),
  ]);
  const r = binaryPair(a.rules, {
    leftCents: legs.LEFT,
    rightCents: legs.RIGHT,
    carryInLeft: Number(before?.carryOutLeft ?? 0),
    carryInRight: Number(before?.carryOutRight ?? 0),
  });
  return { ...r, period: a.period.key, planId: a.planId, rules: a.rules };
}

export interface BinaryOptions {
  now?: Date;
  brandId?: string;
  affiliateId?: string;
  /** Ended periods to settle, oldest first (default 2: late refunds and stats are caught) */
  periods?: number;
}

export interface SettledBinary {
  affiliateId: string;
  planId: string;
  period: string;
  targetCents: number;
  deltaCents: number;
  commissionId: string | null;
  skipped?: string;
}

const big = (n: number) => BigInt(n);

/**
 * The binary bonus of every partner with someone placed below them, for the last ended weeks and
 * months, under their plan in force at each period's end. Periods are worked out oldest first so
 * each one's carry-forward feeds the next; each writes only the difference from what was paid.
 */
export async function settleBinaryPeriods(
  prisma: PrismaClient,
  opts: BinaryOptions = {},
): Promise<SettledBinary[]> {
  const now = opts.now ?? new Date();
  const n = Math.min(Math.max(opts.periods ?? 2, 1), 12);
  const plans = await prisma.commissionPlan.findMany({
    where: { ...(opts.brandId && { brandId: opts.brandId }) },
    select: { id: true, binary: true },
  });
  const types = new Set(plans.map((p) => readBinary(p.binary)?.period).filter(Boolean));
  if (!types.size) return [];
  const roots = await prisma.binaryTree.findMany({
    where: { ...(opts.affiliateId && { ancestorId: opts.affiliateId }) },
    distinct: ['ancestorId'],
    select: {
      ancestorId: true,
      ancestor: { select: { brandId: true, brand: { select: { statsTimeZone: true } } } },
    },
  });
  const out: SettledBinary[] = [];
  for (const root of roots) {
    if (opts.brandId && root.ancestor.brandId !== opts.brandId) continue;
    // The volumes are daily totals in the reports' time zone (SET-1): a week or month has ended when
    // it has ended there and in UTC
    const there = zonedNow(now, root.ancestor.brand.statsTimeZone);
    const ended = there < now ? there : now;
    for (const type of types) {
      for (const period of endedBinaryPeriods(ended, type as BinaryRules['period'], n)) {
        const resolved = await planAt(
          prisma,
          root.ancestor.brandId,
          root.ancestorId,
          null,
          new Date(period.end.getTime() - 1),
        );
        if (!resolved) continue;
        const plan = await prisma.commissionPlan.findUniqueOrThrow({
          where: { id: resolved.plan.id },
          include: { productRules: true },
        });
        const rules = readBinary(plan.binary);
        if (!rules || rules.period !== type) continue;
        const settled = await prisma.$transaction(async (tx): Promise<SettledPeriod> => {
          await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${root.ancestorId} FOR NO KEY UPDATE`;
          const w = await binaryFor(tx, { affiliateId: root.ancestorId, planId: plan.id, rules, period });
          const data = {
            leftCents: big(w.leftCents),
            rightCents: big(w.rightCents),
            carryInLeft: big(w.carryInLeft),
            carryInRight: big(w.carryInRight),
            pairedCents: big(w.pairedCents),
            bonusCents: big(w.bonusCents),
            carryOutLeft: big(w.carryOutLeft),
            carryOutRight: big(w.carryOutRight),
            capped: w.capped,
          };
          await tx.binaryPeriod.upsert({
            where: {
              affiliateId_planId_period: {
                affiliateId: root.ancestorId,
                planId: plan.id,
                period: period.key,
              },
            },
            create: {
              brandId: plan.brandId,
              planId: plan.id,
              affiliateId: root.ancestorId,
              period: period.key,
              ...data,
            },
            update: data,
          });
          // Nothing paired and nothing paid before: no commission to write
          const paid = await paidFor(tx, {
            planId: plan.id,
            affiliateId: root.ancestorId,
            kind: 'BINARY',
            period: period.key,
          });
          if (w.bonusCents === 0 && paid.cents === 0)
            return {
              kind: 'BINARY',
              planId: plan.id,
              affiliateId: root.ancestorId,
              period: period.key,
              targetCents: 0,
              deltaCents: 0,
              commissionId: null,
            };
          return writeDelta(tx, {
            plan,
            affiliateId: root.ancestorId,
            kind: 'BINARY',
            period,
            targetCents: w.bonusCents,
            calc: {
              binary: true,
              basis: rules.basis,
              percent: rules.percent,
              leftCents: w.leftCents,
              rightCents: w.rightCents,
              carryInLeft: w.carryInLeft,
              carryInRight: w.carryInRight,
              pairedCents: w.pairedCents,
              capped: w.capped,
              capCents: rules.capCents ?? null,
              carryOutLeft: w.carryOutLeft,
              carryOutRight: w.carryOutRight,
            },
            now,
          });
        });
        out.push({
          affiliateId: settled.affiliateId,
          planId: settled.planId,
          period: settled.period,
          targetCents: settled.targetCents,
          deltaCents: settled.deltaCents,
          commissionId: settled.commissionId,
          ...(settled.skipped && { skipped: settled.skipped }),
        });
      }
    }
  }
  return out;
}

export interface BinaryPreview {
  placed: { parentId: string; side: Side } | null;
  legs: Record<Side, number>;
  rules: BinaryRules | null;
  plan: { id: string; name: string } | null;
  /** The period asked for (default the running one), worked out now; null without a binary plan */
  current: (BinaryWorked & { start: string; end: string; paidCents: number }) | null;
}

/** A partner's binary standing: placement, partners per leg and the period's pairing so far. */
export async function previewBinary(
  db: Db,
  a: { affiliateId: string; at?: Date; period?: string },
): Promise<BinaryPreview> {
  const at = a.at ?? new Date();
  const me = await db.affiliate.findUniqueOrThrow({
    where: { id: a.affiliateId },
    select: { brandId: true, binaryParentId: true, binarySide: true },
  });
  const legs = await legCounts(db, a.affiliateId);
  const placed =
    me.binaryParentId && me.binarySide ? { parentId: me.binaryParentId, side: me.binarySide } : null;
  const resolved = await planAt(db, me.brandId, a.affiliateId, null, at);
  const planRow = resolved
    ? await db.commissionPlan.findUnique({ where: { id: resolved.plan.id }, select: { binary: true } })
    : null;
  const rules = readBinary(planRow?.binary);
  if (!resolved || !rules) return { placed, legs, rules: null, plan: null, current: null };
  const period = (a.period && binaryPeriodByKey(a.period)) || binaryPeriodOf(at, rules.period);
  const w = await binaryFor(db, { affiliateId: a.affiliateId, planId: resolved.plan.id, rules, period });
  const paid = await paidFor(db, {
    planId: resolved.plan.id,
    affiliateId: a.affiliateId,
    kind: 'BINARY',
    period: period.key,
  });
  return {
    placed,
    legs,
    rules,
    plan: { id: resolved.plan.id, name: resolved.plan.name },
    current: {
      ...w,
      start: period.start.toISOString(),
      end: period.end.toISOString(),
      paidCents: paid.cents,
    },
  };
}
