/**
 * Totals for a period from daily_stats, and the same totals counted straight from the source
 * tables, so they can be compared (SPEC REP-6: "totals reconcile with the raw events").
 * The raw count is written independently of the refresh's SQL on purpose.
 */
import { Prisma, type PrismaClient } from '@fb/db';
import { BASE_MEASURES, type BaseMeasureKey, type BaseTotals, emptyTotals } from '@fb/shared/reports';
import { dayBounds } from '@fb/shared/time-zone';
import { reportTimeZone } from './refresh';
import type { DayRange } from './sources';

export interface TotalsScope extends DayRange {
  affiliateId?: string;
  /** Only these partners (a staff member's data scope); null or absent means all */
  affiliateIds?: string[] | null;
  /** Only this brand's partners (the nightly check) */
  brandId?: string;
}

export async function aggregateTotals(prisma: PrismaClient, s: TotalsScope): Promise<BaseTotals> {
  const sums = Prisma.raw(
    BASE_MEASURES.map((m) => `COALESCE(SUM("${m.column}"), 0)::bigint AS "${m.key}"`).join(', '),
  );
  const [row] = await prisma.$queryRaw<Record<BaseMeasureKey, bigint>[]>`
    SELECT ${sums} FROM daily_stats
    WHERE day >= ${s.from}::date AND day < ${s.to}::date
      ${s.affiliateId ? Prisma.sql`AND affiliate_id = ${s.affiliateId}` : Prisma.empty}
      ${s.affiliateIds ? Prisma.sql`AND affiliate_id = ANY(${s.affiliateIds}::text[])` : Prisma.empty}
      ${s.brandId ? Prisma.sql`AND brand_id = ${s.brandId}` : Prisma.empty}`;
  const t = emptyTotals();
  for (const m of BASE_MEASURES) t[m.key] = Number(row?.[m.key] ?? 0);
  return t;
}

export async function rawTotals(prisma: PrismaClient, s: TotalsScope): Promise<BaseTotals> {
  const b = dayBounds(s.from, s.to, await reportTimeZone(prisma, s.brandId));
  const at = { gte: b.from, lt: b.to };
  // Banner views are counts per day already
  const days = { gte: new Date(`${s.from}T00:00:00Z`), lt: new Date(`${s.to}T00:00:00Z`) };
  const aff = s.affiliateId ?? { not: null };
  const brand = s.brandId && { brandId: s.brandId };
  const clickWhere = { ...brand, ...(s.affiliateId && { affiliateId: s.affiliateId }), createdAt: at };
  const ev = { ...brand, affiliateId: aff, status: 'PROCESSED' as const, occurredAt: at };
  const counted = {
    eventId: { not: null },
    status: { notIn: ['REJECTED' as const, 'CANCELLED' as const] },
    ...brand,
    ...(s.affiliateId && { affiliateId: s.affiliateId }),
  };
  // Commissions on an event count on its day; those without one (tier adjustments, bounties) on earned_at
  const earnedIn = {
    status: counted.status,
    ...brand,
    ...(s.affiliateId && { affiliateId: s.affiliateId }),
    OR: [{ event: { occurredAt: at } }, { eventId: null, earnedAt: at }],
  };
  const sumNet = (types: ('PURCHASE' | 'RESET' | 'REFUND' | 'CHARGEBACK' | 'TRADER_PAYOUT')[]) =>
    prisma.platformEvent
      .aggregate({ where: { ...ev, type: { in: types } }, _sum: { netBaseCents: true } })
      .then((r) => r._sum.netBaseCents ?? 0);
  const count = (
    type:
      | 'PURCHASE'
      | 'RESET'
      | 'REFUND'
      | 'CHARGEBACK'
      | 'CHALLENGE_PASSED'
      | 'CHALLENGE_FAILED'
      | 'FUNDED'
      | 'ACCOUNT_CLOSED'
      | 'TRADER_PAYOUT',
  ) => prisma.platformEvent.count({ where: { ...ev, type } });
  type Kind =
    | 'CPA'
    | 'REVSHARE'
    | 'MILESTONE'
    | 'PAYOUT_DEDUCTION'
    | 'TIER_ADJUSTMENT'
    | 'BOOST'
    | 'BOUNTY'
    | 'CPL'
    | 'CPC'
    | 'FORMULA'
    | 'HWM_ADJUSTMENT'
    | 'IB'
    | 'SPLIT'
    | 'BINARY'
    | 'LOYALTY'
    | 'LOYALTY_BONUS'
    | 'PRIZE';
  // A kind is the partner's own commissions (level 0); 'OVERRIDE' their overrides on subs. A split
  // counts at both ends: the sub's share given (level 0) and the master's received (level 1)
  const earned = (...kinds: (Kind | 'OVERRIDE')[]) =>
    prisma.commission
      .aggregate({
        where: {
          ...earnedIn,
          ...(kinds[0] === 'OVERRIDE'
            ? { tierLevel: { gt: 0 }, OR: [{ kind: null }, { kind: { not: 'SPLIT' } }] }
            : kinds[0] === 'SPLIT'
              ? { kind: 'SPLIT' }
              : kinds.length && { tierLevel: 0, kind: { in: kinds as Kind[] } }),
        },
        _sum: { amountCents: true },
      })
      .then((r) => r._sum.amountCents ?? 0);

  const [
    clicks,
    uniqueClicks,
    botClicks,
    signups,
    firstPurchases,
    purchasesOnly,
    resets,
    revenueCents,
    refunds,
    chargebacks,
    refundCents,
    passes,
    funded,
    traderPayouts,
    traderPayoutCents,
    earnedCents,
    cpaCents,
    revshareCents,
    reversed,
    fails,
    closedAccounts,
    fees,
    milestoneCents,
    deductionCents,
    tierCents,
    promoCents,
    overrideCents,
    cplCents,
    cpcCents,
    formulaCents,
    hwmCents,
    ibCents,
    splitCents,
    binaryCents,
    loyaltyCents,
    prizeCents,
  ] = await Promise.all([
    prisma.click.count({ where: { ...clickWhere, isBot: false } }),
    prisma.click.count({ where: { ...clickWhere, isBot: false, isUnique: true } }),
    prisma.click.count({ where: { ...clickWhere, isBot: true } }),
    prisma.trader.count({ where: { ...brand, affiliateId: aff, signedUpAt: at } }),
    prisma.platformEvent.count({ where: { ...ev, type: 'PURCHASE', isFirstPurchase: true } }),
    count('PURCHASE'),
    count('RESET'),
    sumNet(['PURCHASE', 'RESET']),
    count('REFUND'),
    count('CHARGEBACK'),
    sumNet(['REFUND', 'CHARGEBACK']),
    count('CHALLENGE_PASSED'),
    count('FUNDED'),
    count('TRADER_PAYOUT'),
    sumNet(['TRADER_PAYOUT']),
    earned(),
    earned('CPA'),
    earned('REVSHARE'),
    prisma.commissionReversal.aggregate({
      where: { event: { occurredAt: at }, commission: counted },
      _sum: { amountCents: true },
    }),
    count('CHALLENGE_FAILED'),
    count('ACCOUNT_CLOSED'),
    prisma.platformEvent.aggregate({
      where: { ...ev, type: { in: ['PURCHASE', 'RESET'] } },
      _sum: { feeBaseCents: true },
    }),
    earned('MILESTONE'),
    earned('PAYOUT_DEDUCTION'),
    earned('TIER_ADJUSTMENT'),
    earned('BOOST', 'BOUNTY'),
    earned('OVERRIDE'),
    earned('CPL'),
    earned('CPC'),
    earned('FORMULA'),
    earned('HWM_ADJUSTMENT'),
    earned('IB'),
    earned('SPLIT'),
    earned('BINARY'),
    earned('LOYALTY', 'LOYALTY_BONUS'),
    earned('PRIZE'),
  ]);
  // Trading, straight from the trades (the refresh reads the daily totals made from them)
  const traded = await prisma.trade.aggregate({
    where: { closedAt: at, trader: { ...brand, affiliateId: aff } },
    _count: { _all: true },
    _sum: { lotsHundredths: true, notionalBaseCents: true },
  });
  const viewed = await prisma.impressionDay.aggregate({
    where: { ...brand, ...(s.affiliateId && { affiliateId: s.affiliateId }), day: days },
    _sum: { impressions: true },
  });
  const bannerClicks = await prisma.click.count({ where: { ...clickWhere, isBot: false, fromBanner: true } });
  return {
    impressions: viewed._sum.impressions ?? 0,
    bannerClicks,
    trades: traded._count._all,
    lotsHundredths: traded._sum.lotsHundredths ?? 0,
    volumeCents: Number(traded._sum.notionalBaseCents ?? 0),
    clicks,
    uniqueClicks,
    botClicks,
    signups,
    firstPurchases,
    purchases: purchasesOnly + resets,
    resets,
    revenueCents,
    refunds,
    chargebacks,
    refundCents,
    passes,
    funded,
    traderPayouts,
    traderPayoutCents,
    earnedCents,
    cpaCents,
    revshareCents,
    reversedCents: reversed._sum.amountCents ?? 0,
    fails,
    closedAccounts,
    paymentFeeCents: fees._sum.feeBaseCents ?? 0,
    milestoneCents,
    deductionCents,
    tierCents,
    promoCents,
    overrideCents,
    cplCents,
    cpcCents,
    formulaCents,
    hwmCents,
    ibCents,
    splitCents,
    binaryCents,
    loyaltyCents,
    prizeCents,
  };
}

export interface Reconciliation {
  ok: boolean;
  aggregate: BaseTotals;
  raw: BaseTotals;
  /** Measures that differ: aggregate minus raw */
  differences: Partial<Record<BaseMeasureKey, number>>;
}

export async function reconcile(prisma: PrismaClient, s: TotalsScope): Promise<Reconciliation> {
  const [aggregate, raw] = await Promise.all([aggregateTotals(prisma, s), rawTotals(prisma, s)]);
  const differences: Partial<Record<BaseMeasureKey, number>> = {};
  for (const m of BASE_MEASURES) {
    const d = aggregate[m.key] - raw[m.key];
    if (d !== 0) differences[m.key] = d;
  }
  return { ok: Object.keys(differences).length === 0, aggregate, raw, differences };
}
