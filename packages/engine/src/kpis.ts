/**
 * A partner's KPIs over a time window (SPEC COM-16), for plan rules worked out while an event is
 * processed: the built-in KPIs, counted straight from the source rows (the daily report totals
 * may not include the last minutes yet), plus the brand's formula KPIs.
 *
 * Counted by the same rules as the reports (@fb/stats sources): bots left out of clicks, sign-ups
 * for the trader's partner now, processed events for the partner they were credited to,
 * commissions (not rejected or cancelled) at the time of their event, reversals at the time of
 * the refund, closed trades for the trader's partner now. A test checks the two agree for whole
 * days. Banner impressions are kept per day, so they count for whole UTC days. One difference: a sale held for review (fraud or a customer quality rule, DRM-1) or
 * rejected in review does not count here until it is approved; the reports show every sale.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { checkFormulaKpis, computeKpis } from '@fb/shared/kpi';
import { type BaseTotals, emptyTotals, withDerived } from '@fb/shared/reports';

type Db = PrismaClient | Prisma.TransactionClient;

export interface KpiWindow {
  brandId: string;
  affiliateId: string;
  from: Date;
  /** Exclusive */
  to: Date;
  /**
   * For competitions (GAM-2): a refund counts against the sale it belongs to, whenever it came in,
   * as far as it was known at `asOf`. A sale refunded in full does not count at all; one refunded
   * in part counts for what is left, so "Refund amount" stays 0. Refunds of sales made before the
   * window change nothing. Refund and chargeback counts are those of the window's own sales.
   */
  refundsWithSale?: { asOf: Date /** Already read for this window */; sales?: SaleAfterRefunds[] };
  /**
   * Only the source rows these KPIs need (`kpiSources`); every source when left out. A competition
   * that scores purchases does not count each partner's clicks (step 5.3)
   */
  need?: ReadonlySet<KpiSource>;
}

/** The source rows a partner's totals are counted from, one query each */
export type KpiSource =
  | 'clicks'
  | 'signups'
  | 'events'
  | 'firstPurchases'
  | 'commissions'
  | 'reversals'
  | 'trades'
  | 'impressions';
const EVENT_MEASURES = [
  'purchases',
  'resets',
  'revenueCents',
  'paymentFeeCents',
  'refunds',
  'chargebacks',
  'refundCents',
  'passes',
  'fails',
  'funded',
  'closedAccounts',
  'traderPayouts',
  'traderPayoutCents',
] as const;
/** What each built-in KPI is counted from; a formula KPI or one not listed reads every source */
const SOURCES_OF: Record<string, readonly KpiSource[]> = {
  ...Object.fromEntries(['clicks', 'uniqueClicks', 'botClicks', 'bannerClicks'].map((k) => [k, ['clicks']])),
  ...Object.fromEntries(EVENT_MEASURES.map((k) => [k, ['events']])),
  signups: ['signups'],
  firstPurchases: ['firstPurchases'],
  impressions: ['impressions'],
  trades: ['trades'],
  lotsHundredths: ['trades'],
  volumeCents: ['trades'],
  lots: ['trades'],
  reversedCents: ['reversals'],
  netRevenueCents: ['events'],
  averageOrderCents: ['events'],
  refundRate: ['events'],
  passRate: ['events'],
  netAfterCostsCents: ['events'],
  fundedRate: ['events', 'firstPurchases'],
  firstPurchaseRate: ['firstPurchases', 'signups'],
  conversionRate: ['signups', 'clicks'],
  clickRate: ['clicks', 'impressions'],
  commissionCents: ['commissions', 'reversals'],
  epcCents: ['commissions', 'reversals', 'clicks'],
};
const COMMISSION_MEASURES = [
  'earnedCents',
  'splitCents',
  'overrideCents',
  'cpaCents',
  'revshareCents',
  'milestoneCents',
  'deductionCents',
  'tierCents',
  'promoCents',
  'cplCents',
  'cpcCents',
  'formulaCents',
  'hwmCents',
  'ibCents',
  'binaryCents',
  'loyaltyCents',
  'prizeCents',
];
for (const k of COMMISSION_MEASURES) SOURCES_OF[k] = ['commissions'];

/** The sources the given KPIs are counted from, or undefined (all) when one is not built in. */
export function kpiSources(keys: readonly string[]): Set<KpiSource> | undefined {
  const out = new Set<KpiSource>();
  for (const k of keys) {
    const from = SOURCES_OF[k];
    if (!from) return undefined;
    for (const x of from) out.add(x);
  }
  return out;
}

/** The built-in base measures for one partner in [from, to). */
export async function partnerTotals(db: Db, w: KpiWindow): Promise<BaseTotals> {
  const at = { gte: w.from, lt: w.to };
  const counted = { notIn: ['REJECTED' as const, 'CANCELLED' as const] };
  // Not a sale that waits for review or was rejected in it
  const reviewed = { OR: [{ reviewStatus: null }, { reviewStatus: 'APPROVED' as const }] };
  const needs = (x: KpiSource) => !w.need || w.need.has(x);
  const none = <T>(v: T) => Promise.resolve(v);
  const [clicks, signups, events, firstPurchases, commissions, reversed, traded, viewed] = await Promise.all([
    needs('clicks')
      ? db.click.groupBy({
          by: ['isBot', 'isUnique', 'fromBanner'],
          where: { affiliateId: w.affiliateId, createdAt: at },
          _count: { _all: true },
        })
      : none([]),
    needs('signups') ? db.trader.count({ where: { affiliateId: w.affiliateId, signedUpAt: at } }) : none(0),
    needs('events')
      ? db.platformEvent.groupBy({
          by: ['type'],
          where: { affiliateId: w.affiliateId, status: 'PROCESSED', occurredAt: at, ...reviewed },
          _count: { _all: true },
          _sum: { netBaseCents: true, feeBaseCents: true },
        })
      : none([]),
    needs('firstPurchases')
      ? db.platformEvent.count({
          where: {
            affiliateId: w.affiliateId,
            status: 'PROCESSED',
            occurredAt: at,
            type: 'PURCHASE',
            isFirstPurchase: true,
            ...reviewed,
          },
        })
      : none(0),
    needs('commissions')
      ? db.commission.groupBy({
          by: ['kind', 'tierLevel'],
          where: {
            affiliateId: w.affiliateId,
            status: counted,
            // On an event, or (tier adjustments, bounties) dated by earned_at
            OR: [{ event: { occurredAt: at } }, { eventId: null, earnedAt: at }],
          },
          _sum: { amountCents: true },
        })
      : none([]),
    needs('reversals')
      ? db.commissionReversal.aggregate({
          where: {
            event: { occurredAt: at },
            commission: { affiliateId: w.affiliateId, eventId: { not: null }, status: counted },
          },
          _sum: { amountCents: true },
        })
      : none({ _sum: { amountCents: null } }),
    needs('trades')
      ? db.trade.aggregate({
          where: { closedAt: at, trader: { affiliateId: w.affiliateId } },
          _count: { _all: true },
          _sum: { lotsHundredths: true, notionalBaseCents: true },
        })
      : none({ _count: { _all: 0 }, _sum: { lotsHundredths: null, notionalBaseCents: null } }),
    needs('impressions')
      ? db.impressionDay.aggregate({
          where: { affiliateId: w.affiliateId, day: { gte: w.from, lt: w.to } },
          _sum: { impressions: true },
        })
      : none({ _sum: { impressions: null } }),
  ]);

  const t = emptyTotals();
  t.impressions = viewed._sum.impressions ?? 0;
  t.trades = traded._count._all;
  t.lotsHundredths = traded._sum.lotsHundredths ?? 0;
  t.volumeCents = Number(traded._sum.notionalBaseCents ?? 0);
  for (const c of clicks) {
    if (c.isBot) t.botClicks += c._count._all;
    else {
      t.clicks += c._count._all;
      if (c.isUnique) t.uniqueClicks += c._count._all;
      if (c.fromBanner) t.bannerClicks += c._count._all;
    }
  }
  t.signups = signups;
  t.firstPurchases = firstPurchases;
  for (const e of events) {
    const n = e._count._all;
    const net = e._sum.netBaseCents ?? 0;
    switch (e.type) {
      case 'PURCHASE':
      case 'RESET':
        t.purchases += n;
        if (e.type === 'RESET') t.resets += n;
        t.revenueCents += net;
        t.paymentFeeCents += e._sum.feeBaseCents ?? 0;
        break;
      case 'REFUND':
      case 'CHARGEBACK':
        if (e.type === 'REFUND') t.refunds += n;
        else t.chargebacks += n;
        t.refundCents += net;
        break;
      case 'CHALLENGE_PASSED':
        t.passes += n;
        break;
      case 'CHALLENGE_FAILED':
        t.fails += n;
        break;
      case 'FUNDED':
        t.funded += n;
        break;
      case 'ACCOUNT_CLOSED':
        t.closedAccounts += n;
        break;
      case 'TRADER_PAYOUT':
        t.traderPayouts += n;
        t.traderPayoutCents += net;
        break;
    }
  }
  for (const c of commissions) {
    const sum = c._sum.amountCents ?? 0;
    t.earnedCents += sum;
    // The kinds are the partner's own commissions; their overrides on subs are one total (MT-2).
    // A split counts at both ends (MT-4): the sub's share given and the master's share received
    if (c.kind === 'SPLIT') {
      t.splitCents += sum;
      continue;
    }
    if (c.tierLevel > 0) {
      t.overrideCents += sum;
      continue;
    }
    if (c.kind === 'CPA') t.cpaCents += sum;
    if (c.kind === 'REVSHARE') t.revshareCents += sum;
    if (c.kind === 'MILESTONE') t.milestoneCents += sum;
    if (c.kind === 'PAYOUT_DEDUCTION') t.deductionCents += sum;
    if (c.kind === 'TIER_ADJUSTMENT') t.tierCents += sum;
    if (c.kind === 'BOOST' || c.kind === 'BOUNTY') t.promoCents += sum;
    if (c.kind === 'CPL') t.cplCents += sum;
    if (c.kind === 'CPC') t.cpcCents += sum;
    if (c.kind === 'FORMULA') t.formulaCents += sum;
    if (c.kind === 'HWM_ADJUSTMENT') t.hwmCents += sum;
    if (c.kind === 'IB') t.ibCents += sum;
    if (c.kind === 'BINARY') t.binaryCents += sum;
    if (c.kind === 'LOYALTY' || c.kind === 'LOYALTY_BONUS') t.loyaltyCents += sum;
    if (c.kind === 'PRIZE') t.prizeCents += sum;
  }
  t.reversedCents = reversed._sum.amountCents ?? 0;
  if (w.refundsWithSale && (needs('events') || needs('firstPurchases')))
    Object.assign(t, await salesAfterRefunds(db, w, w.refundsWithSale.asOf, w.refundsWithSale.sales));
  return t;
}

export interface SaleAfterRefunds {
  type: 'PURCHASE' | 'RESET';
  occurredAt: Date;
  isFirstPurchase: boolean;
  netCents: number;
  feeCents: number;
  refunds: number;
  chargebacks: number;
  /** What is left of the sale; null when nothing is, so it does not count */
  leftCents: number | null;
}
/**
 * A partner's sales in the window with the refunds that belong to them, matched as the commission
 * engine matches them (reconcileOrder): by order, from the same source or entered by staff.
 */
export async function salesWithRefunds(
  db: Db,
  w: Pick<KpiWindow, 'affiliateId' | 'from' | 'to'>,
  asOf: Date,
): Promise<SaleAfterRefunds[]> {
  const rows = await db.$queryRaw<
    {
      type: 'PURCHASE' | 'RESET';
      at: Date;
      first: boolean | null;
      net: number | null;
      fee: number | null;
      refunds: bigint | null;
      chargebacks: bigint | null;
      refunded: bigint | null;
    }[]
  >`
    SELECT e.type::text AS type, e.occurred_at AS at, e.is_first_purchase AS first,
           e.net_base_cents AS net, e.fee_base_cents AS fee,
           r.refunds, r.chargebacks, round(r.refunded)::bigint AS refunded
      FROM events e
      LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE x.type = 'REFUND') AS refunds,
               count(*) FILTER (WHERE x.type = 'CHARGEBACK') AS chargebacks,
               -- In the sale's own currency where it is the same: a full refund at another day's
               -- exchange rate is still a full refund
               sum(CASE WHEN x.currency = e.currency AND x.amount_cents IS NOT NULL
                             AND e.amount_cents - e.tax_cents > 0
                        THEN e.net_base_cents::numeric * (x.amount_cents - x.tax_cents)
                             / (e.amount_cents - e.tax_cents)
                        ELSE x.net_base_cents END) AS refunded
          FROM events x
         WHERE x.brand_id = e.brand_id
           AND x.type IN ('REFUND', 'CHARGEBACK')
           AND x.status IN ('PROCESSED', 'UNATTRIBUTED')
           AND x.net_base_cents IS NOT NULL
           AND x.processed_at <= ${asOf}
           AND x.order_id IN (e.external_id, e.order_id)
           AND (x.source = e.source OR (x.source = 'manual' AND x.trader_id = e.trader_id))
      ) r ON true
     WHERE e.affiliate_id = ${w.affiliateId}
       AND e.type IN ('PURCHASE', 'RESET')
       AND e.status = 'PROCESSED'
       AND (e.review_status IS NULL OR e.review_status = 'APPROVED')
       AND e.occurred_at >= ${w.from} AND e.occurred_at < ${w.to}
       AND e.processed_at <= ${asOf}`;
  return rows.map((r) => {
    const netCents = r.net ?? 0;
    const refunded = Number(r.refunded ?? 0);
    const some = Number(r.refunds ?? 0) + Number(r.chargebacks ?? 0) > 0;
    return {
      type: r.type,
      occurredAt: r.at,
      isFirstPurchase: r.type === 'PURCHASE' && r.first === true,
      netCents,
      feeCents: r.fee ?? 0,
      refunds: Number(r.refunds ?? 0),
      chargebacks: Number(r.chargebacks ?? 0),
      leftCents: some && refunded >= netCents ? null : netCents - refunded,
    };
  });
}

async function salesAfterRefunds(
  db: Db,
  w: KpiWindow,
  asOf: Date,
  given?: SaleAfterRefunds[],
): Promise<Partial<BaseTotals>> {
  const sales = given ?? (await salesWithRefunds(db, w, asOf));
  const kept = sales.filter((s) => s.leftCents != null);
  const sum = (list: SaleAfterRefunds[], f: (s: SaleAfterRefunds) => number) =>
    list.reduce((n, s) => n + f(s), 0);
  return {
    purchases: kept.length,
    resets: kept.filter((s) => s.type === 'RESET').length,
    firstPurchases: kept.filter((s) => s.isFirstPurchase).length,
    revenueCents: sum(kept, (s) => s.leftCents as number),
    paymentFeeCents: sum(kept, (s) => s.feeCents),
    refundCents: 0,
    refunds: sum(sales, (s) => s.refunds),
    chargebacks: sum(sales, (s) => s.chargebacks),
  };
}

/** Every KPI (built-in and the brand's active formula KPIs) for one partner in [from, to). */
export async function partnerKpis(db: Db, w: KpiWindow): Promise<Record<string, number | null>> {
  const [totals, defs] = await Promise.all([
    partnerTotals(db, w),
    db.kpiDefinition.findMany({
      where: { brandId: w.brandId, status: 'ACTIVE' },
      select: { key: true, formula: true },
    }),
  ]);
  return computeKpis(withDerived(totals), checkFormulaKpis(defs));
}
