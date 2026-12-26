/**
 * Tier settlement against the database (SPEC COM-10). The rules are in tier-rules.ts.
 *
 *   settleTierPeriods  for each plan with tiers and each period that has ended (the last two by
 *                      default, so late events and refunds are caught), each partner paid under
 *                      the plan in it gets a TIER_ADJUSTMENT commission for the difference between
 *                      what the period's commissions come to at the tier and what they paid. Run
 *                      again, it only writes what changed since (nothing, usually).
 *   tierStatus         where a partner stands in the current period (portal, simulator)
 *
 * The adjustment counts on the period's last day, goes through the hold and the payment cycle
 * like any commission, and may be negative (a refund moved the partner down a tier). A period in
 * which staff rejected an adjustment is left alone for that partner.
 */
import { Prisma, type PrismaClient } from '@fb/db';
import { resolvePlan } from './apply';
import { addDays } from './calc';
import { partnerKpis } from './kpis';
import { createOverrides } from './overrides';
import {
  endedPeriods,
  levelReached,
  type Period,
  periodByKey,
  periodOf,
  readTiers,
  settleTiers,
  type TierCommission,
  type TierSettlement,
  type Tiers,
  tierProgress,
} from './tier-rules';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const NOT_COUNTED = ['REJECTED', 'CANCELLED'] as const;

export interface SettleOptions {
  now?: Date;
  brandId?: string;
  planId?: string;
  affiliateId?: string;
  /** How many ended periods to look at (default 2) */
  periods?: number;
  /** Only this period, e.g. "2026-11" (it must have ended) */
  periodKey?: string;
}

export interface SettledTier {
  planId: string;
  affiliateId: string;
  period: string;
  level: number;
  value: number | null;
  /** What was written this time (0: nothing changed) */
  adjustmentCents: number;
  commissionId: string | null;
  skipped?: string;
}

export async function settleTierPeriods(
  prisma: PrismaClient,
  opts: SettleOptions = {},
): Promise<SettledTier[]> {
  const now = opts.now ?? new Date();
  const plans = await prisma.commissionPlan.findMany({
    where: {
      ...(opts.brandId && { brandId: opts.brandId }),
      ...(opts.planId && { id: opts.planId }),
      tiers: { not: Prisma.DbNull },
    },
    select: {
      id: true,
      brandId: true,
      version: true,
      tiers: true,
      cpaCents: true,
      revSharePercent: true,
      holdDays: true,
    },
  });
  const out: SettledTier[] = [];
  for (const plan of plans) {
    const { tiers } = readTiers(plan.tiers);
    if (!tiers) continue;
    let periods: Period[];
    if (opts.periodKey) {
      const p = periodByKey(opts.periodKey);
      periods = p && p.end <= now && opts.periodKey.includes('Q') === (tiers.period === 'QUARTER') ? [p] : [];
    } else periods = endedPeriods(now, tiers.period, opts.periods ?? 2);

    for (const period of periods) {
      const at = { gte: period.start, lt: period.end };
      const [paid, adjusted] = await Promise.all([
        prisma.commission.findMany({
          where: {
            planId: plan.id,
            tierLevel: 0,
            kind: { in: ['CPA', 'REVSHARE'] },
            status: { notIn: [...NOT_COUNTED] },
            event: { occurredAt: at },
            ...(opts.affiliateId && { affiliateId: opts.affiliateId }),
          },
          distinct: ['affiliateId'],
          select: { affiliateId: true },
        }),
        prisma.commission.findMany({
          where: {
            planId: plan.id,
            tierLevel: 0,
            kind: 'TIER_ADJUSTMENT',
            period: period.key,
            ...(opts.affiliateId && { affiliateId: opts.affiliateId }),
          },
          distinct: ['affiliateId'],
          select: { affiliateId: true },
        }),
      ]);
      const affiliates = [...new Set([...paid, ...adjusted].map((r) => r.affiliateId))].sort();
      for (const affiliateId of affiliates)
        out.push(
          await prisma.$transaction((tx) => settleOne(tx, { plan, tiers, period, affiliateId, now }), {
            timeout: 30_000,
          }),
        );
    }
  }
  return out;
}

async function settleOne(
  tx: Tx,
  a: {
    plan: {
      id: string;
      brandId: string;
      version: number;
      cpaCents: number | null;
      revSharePercent: Prisma.Decimal | null;
      holdDays: number | null;
    };
    tiers: Tiers;
    period: Period;
    affiliateId: string;
    now: Date;
  },
): Promise<SettledTier> {
  const { plan, tiers, period, affiliateId, now } = a;
  // One settlement per partner at a time (and never alongside their payment approval)
  await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${affiliateId} FOR NO KEY UPDATE`;
  const base = { planId: plan.id, affiliateId, period: period.key };
  const existing = await tx.commission.findMany({
    where: { planId: plan.id, affiliateId, tierLevel: 0, kind: 'TIER_ADJUSTMENT', period: period.key },
    select: { amountCents: true, status: true },
  });
  if (existing.some((c) => c.status === 'REJECTED'))
    return {
      ...base,
      level: -1,
      value: null,
      adjustmentCents: 0,
      commissionId: null,
      skipped: 'staff rejected a tier adjustment for this period',
    };

  const s = await tierSettlement(tx, { brandId: plan.brandId, plan, tiers, period, affiliateId });
  const before = existing
    .filter((c) => !(NOT_COUNTED as readonly string[]).includes(c.status))
    .reduce((sum, c) => sum + c.amountCents, 0);
  const delta = s.adjustmentCents - before;
  if (delta === 0) return { ...base, level: s.level, value: s.value, adjustmentCents: 0, commissionId: null };

  const [affiliate, brand] = await Promise.all([
    tx.affiliate.findUniqueOrThrow({ where: { id: affiliateId }, select: { userId: true } }),
    tx.brand.findUniqueOrThrow({ where: { id: plan.brandId }, select: { commissionHoldDays: true } }),
  ]);
  const holdDays = plan.holdDays ?? brand.commissionHoldDays;
  const maturesAt = addDays(period.end, holdDays);
  const level = s.level >= 0 ? tiers.levels[s.level] : null;
  const row = await tx.commission.create({
    data: {
      brandId: plan.brandId,
      affiliateId,
      userId: affiliate.userId,
      planId: plan.id,
      planVersion: plan.version,
      kind: 'TIER_ADJUSTMENT',
      amountCents: delta,
      rate: 0,
      period: period.key,
      // The period's last moment: it counts on the period's last day
      earnedAt: new Date(period.end.getTime() - 1),
      maturesAt,
      status: maturesAt <= now ? 'READY' : 'PENDING',
      calc: {
        period: period.key,
        kpi: tiers.kpi,
        mode: tiers.mode,
        value: s.value,
        level: s.level + 1,
        levelFrom: level?.from ?? null,
        targetCents: s.targetCents,
        currentCents: s.currentCents,
        alreadyAdjustedCents: before,
        commissionsByLevel: JSON.stringify(s.byLevel),
        holdDays,
      } as Prisma.InputJsonObject,
    },
    select: { id: true },
  });
  // The masters' overrides on it (MT-2)
  await createOverrides(tx, [row.id]);
  return { ...base, level: s.level, value: s.value, adjustmentCents: delta, commissionId: row.id };
}

/** What a partner's commissions under a plan come to at its tiers, for one period. */
export async function tierSettlement(
  db: Db,
  a: {
    brandId: string;
    plan: { id: string; cpaCents: number | null; revSharePercent: Prisma.Decimal | string | null };
    tiers: Tiers;
    period: Period;
    affiliateId: string;
  },
): Promise<TierSettlement> {
  const at = { gte: a.period.start, lt: a.period.end };
  const [rows, sales, kpis] = await Promise.all([
    db.commission.findMany({
      where: {
        planId: a.plan.id,
        affiliateId: a.affiliateId,
        tierLevel: 0,
        kind: { in: ['CPA', 'REVSHARE'] },
        status: { notIn: [...NOT_COUNTED] },
        event: { occurredAt: at },
      },
      select: {
        eventId: true,
        kind: true,
        amountCents: true,
        reversedCents: true,
        baseCents: true,
        revision: true,
        calc: true,
      },
      orderBy: { revision: 'asc' },
    }),
    a.tiers.mode === 'MARGINAL'
      ? db.platformEvent.findMany({
          where: {
            affiliateId: a.affiliateId,
            status: 'PROCESSED',
            type: { in: ['PURCHASE', 'RESET'] },
            occurredAt: at,
            // A sale waiting for review or rejected in it does not count (FRD-3, DRM-1)
            OR: [{ reviewStatus: null }, { reviewStatus: 'APPROVED' }],
          },
          orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
          select: { id: true, isFirstPurchase: true, netBaseCents: true },
        })
      : [],
    a.tiers.mode === 'RETROACTIVE'
      ? partnerKpis(db, {
          brandId: a.brandId,
          affiliateId: a.affiliateId,
          from: a.period.start,
          to: a.period.end,
        })
      : null,
  ]);
  const groups = new Map<string, TierCommission>();
  for (const r of rows) {
    const key = `${r.eventId}:${r.kind}`;
    const calc = (r.calc ?? {}) as { rateFrom?: string; rule?: string | null };
    const g = groups.get(key) ?? {
      eventId: r.eventId as string,
      kind: r.kind as 'CPA' | 'REVSHARE',
      grossCents: 0,
      netCents: 0,
      baseCents: 0,
      tierable: true,
    };
    g.grossCents += r.amountCents;
    g.netCents += r.amountCents - r.reversedCents;
    if (r.baseCents != null) g.baseCents = r.baseCents;
    if (r.revision === 0) g.tierable = calc.rateFrom ? calc.rateFrom === 'plan' : !calc.rule;
    groups.set(key, g);
  }
  const value = a.tiers.mode === 'RETROACTIVE' ? (kpis?.[a.tiers.kpi] ?? null) : null;
  const s = settleTiers(
    a.tiers,
    { cpaCents: a.plan.cpaCents, revSharePercent: a.plan.revSharePercent?.toString() ?? null },
    {
      value,
      sales: sales.map((e) => ({
        eventId: e.id,
        isFirstPurchase: e.isFirstPurchase === true,
        netBaseCents: e.netBaseCents ?? 0,
      })),
      commissions: [...groups.values()],
    },
  );
  if (a.tiers.mode === 'MARGINAL') {
    // For staff: the KPI's value at the end of the period
    const total =
      a.tiers.kpi === 'revenueCents'
        ? sales.reduce((sum, e) => sum + Math.max(0, e.netBaseCents ?? 0), 0)
        : sales.filter((e) => a.tiers.kpi === 'purchases' || e.isFirstPurchase).length;
    return { ...s, value: total };
  }
  return s;
}

export interface TierStatus {
  planId: string;
  planName: string;
  tiers: Tiers;
  period: Period;
  value: number | null;
  /** -1: the plan's own rate */
  level: number;
  next: { level: number; from: number; missing: number } | null;
}

/** Where a partner stands in the current period of their plan's tiers, or null (no tiers). */
export async function tierStatus(
  db: Db,
  a: { brandId: string; affiliateId: string; at?: Date },
): Promise<TierStatus | null> {
  const at = a.at ?? new Date();
  const affiliate = await db.affiliate.findUniqueOrThrow({
    where: { id: a.affiliateId },
    select: { partnerGroupId: true, country: true },
  });
  const resolved = await resolvePlan(db, a.brandId, {
    campaignId: null,
    affiliateId: a.affiliateId,
    partnerGroupId: affiliate.partnerGroupId,
    country: affiliate.country,
    at,
    acquiredAt: at,
  });
  if (!resolved) return null;
  const row = await db.commissionPlan.findUnique({
    where: { id: resolved.plan.id },
    select: { tiers: true },
  });
  const { tiers } = readTiers(row?.tiers);
  if (!tiers) return null;
  const period = periodOf(at, tiers.period);
  const values = await partnerKpis(db, {
    brandId: a.brandId,
    affiliateId: a.affiliateId,
    from: period.start,
    to: new Date(at.getTime() + 1),
  });
  const value = values[tiers.kpi] ?? null;
  const progress = tierProgress(tiers, value);
  return {
    planId: resolved.plan.id,
    planName: resolved.plan.name,
    tiers,
    period,
    value,
    level: levelReached(tiers.levels, value),
    next: progress.next,
  };
}
