/**
 * The report catalogue (SPEC REP-1, REP-3, PRT-6): the measures, the ways to group them and the
 * named reports. One catalogue for the back office and the partner portal; the server builds its
 * queries from it and the screens their pickers, so both always agree.
 *
 * Base measures are stored per day in `daily_stats` (column names below). Derived measures are
 * worked out from the totals of a row, never summed.
 *
 * Column permissions (REP-5): staff can hide measures from partners and from each staff role on
 * top of the catalogue's own rule (measures not marked `partner` are never shown to partners).
 * Hiding a measure also hides what is worked out from it (`hiddenClosure`).
 */

import type { AffiliatePermission, StaffPermission } from './permissions';

/** "number": a decimal (lots) */
export type MeasureKind = 'count' | 'money' | 'rate' | 'number';

export interface BaseMeasure {
  key: BaseMeasureKey;
  /** Column in daily_stats */
  column: string;
  label: string;
  kind: 'count' | 'money';
  help: string;
  /** Shown to partners in their own reports */
  partner: boolean;
  /** Stored only to work out another measure; not offered in pickers */
  hidden?: boolean;
}

export const BASE_MEASURES = [
  {
    key: 'impressions',
    column: 'impressions',
    label: 'Impressions',
    kind: 'count',
    help: 'Views of banners placed with the embed code, known bots left out',
    partner: true,
  },
  {
    key: 'bannerClicks',
    column: 'banner_clicks',
    label: 'Banner clicks',
    kind: 'count',
    help: 'Clicks on banners placed with the embed code (also in Clicks)',
    partner: true,
  },
  {
    key: 'clicks',
    column: 'clicks',
    label: 'Clicks',
    kind: 'count',
    help: 'Clicks on tracking links, bots left out',
    partner: true,
  },
  {
    key: 'uniqueClicks',
    column: 'unique_clicks',
    label: 'Unique clicks',
    kind: 'count',
    help: 'First click from a visitor in the duplicate window',
    partner: true,
  },
  {
    key: 'botClicks',
    column: 'bot_clicks',
    label: 'Bot clicks',
    kind: 'count',
    help: 'Clicks from known bots and data centres (not counted as clicks)',
    partner: false,
  },
  {
    key: 'signups',
    column: 'signups',
    label: 'Sign-ups',
    kind: 'count',
    help: 'Traders who registered, on the day they registered',
    partner: true,
  },
  {
    key: 'firstPurchases',
    column: 'first_purchases',
    label: 'First purchases',
    kind: 'count',
    help: "A trader's first challenge purchase",
    partner: true,
  },
  {
    key: 'purchases',
    column: 'purchases',
    label: 'Purchases',
    kind: 'count',
    help: 'Challenge purchases and resets',
    partner: true,
  },
  { key: 'resets', column: 'resets', label: 'Resets', kind: 'count', help: 'Paid resets', partner: true },
  {
    key: 'revenueCents',
    column: 'revenue_cents',
    label: 'Sales',
    kind: 'money',
    help: 'Purchases and resets after discounts and tax, in the base currency',
    partner: true,
  },
  { key: 'refunds', column: 'refunds', label: 'Refunds', kind: 'count', help: 'Refunds', partner: true },
  {
    key: 'chargebacks',
    column: 'chargebacks',
    label: 'Chargebacks',
    kind: 'count',
    help: 'Chargebacks',
    partner: true,
  },
  {
    key: 'refundCents',
    column: 'refund_cents',
    label: 'Refunded',
    kind: 'money',
    help: 'Amount of refunds and chargebacks',
    partner: true,
  },
  {
    key: 'paymentFeeCents',
    column: 'payment_fee_cents',
    label: 'Payment fees',
    kind: 'money',
    help: 'Processing fees on purchases, where the platform reports them',
    partner: false,
  },
  {
    key: 'passes',
    column: 'passes',
    label: 'Challenges passed',
    kind: 'count',
    help: 'Challenge phases passed',
    partner: false,
  },
  {
    key: 'fails',
    column: 'fails',
    label: 'Challenges failed',
    kind: 'count',
    help: 'Challenge phases failed',
    partner: false,
  },
  {
    key: 'funded',
    column: 'funded',
    label: 'Funded',
    kind: 'count',
    help: 'Traders who reached a funded account',
    partner: false,
  },
  {
    key: 'closedAccounts',
    column: 'closed_accounts',
    label: 'Accounts closed',
    kind: 'count',
    help: 'Trading accounts closed by the platform',
    partner: false,
  },
  {
    key: 'traderPayouts',
    column: 'trader_payouts',
    label: 'Trader payouts',
    kind: 'count',
    help: 'Profit withdrawals paid to funded traders',
    partner: false,
  },
  {
    key: 'traderPayoutCents',
    column: 'trader_payout_cents',
    label: 'Paid to traders',
    kind: 'money',
    help: 'Amount of trader payouts',
    partner: false,
  },
  {
    key: 'earnedCents',
    column: 'commission_cents',
    label: 'Commission earned',
    kind: 'money',
    help: 'Commissions made (CPA, RevShare, CPL, CPC, formula plans, milestones), with tier and high-water-mark adjustments, boosts, bounties and sub-affiliate overrides, less payout deductions; before reversals',
    partner: true,
  },
  {
    key: 'cpaCents',
    column: 'cpa_cents',
    label: 'CPA',
    kind: 'money',
    help: 'Commissions paid per first purchase',
    partner: true,
  },
  {
    key: 'revshareCents',
    column: 'revshare_cents',
    label: 'RevShare',
    kind: 'money',
    help: 'Commissions paid as a share of sales',
    partner: true,
  },
  {
    key: 'milestoneCents',
    column: 'milestone_cents',
    label: 'Milestone bonuses',
    kind: 'money',
    help: 'Bonuses for referred traders passing a stage or getting funded',
    partner: true,
  },
  {
    key: 'deductionCents',
    column: 'deduction_cents',
    label: 'Payout deductions',
    kind: 'money',
    help: 'RevShare taken back for profit paid to funded traders (a negative amount)',
    partner: true,
  },
  {
    key: 'tierCents',
    column: 'tier_cents',
    label: 'Tier adjustments',
    kind: 'money',
    help: 'Extra (or less) commission for the tier reached in a month or quarter, on its last day',
    partner: true,
  },
  {
    key: 'promoCents',
    column: 'promo_cents',
    label: 'Boosts and bounties',
    kind: 'money',
    help: 'Time-limited boosts on purchases, and bounties for reaching a goal',
    partner: true,
  },
  {
    key: 'cplCents',
    column: 'cpl_cents',
    label: 'CPL',
    kind: 'money',
    help: 'Commissions paid per qualified sign-up (CPL plans)',
    partner: true,
  },
  {
    key: 'cpcCents',
    column: 'cpc_cents',
    label: 'CPC',
    kind: 'money',
    help: 'Commissions paid per unique click (CPC plans), on the day of the clicks',
    partner: true,
  },
  {
    key: 'formulaCents',
    column: 'formula_cents',
    label: 'Formula plans',
    kind: 'money',
    help: 'Commissions worked out by a formula plan for a month or quarter, on its last day',
    partner: true,
  },
  {
    key: 'hwmCents',
    column: 'hwm_cents',
    label: 'High-water mark',
    kind: 'money',
    help: 'RevShare held back until net revenue passes its previous peak (negative), or released once it does, on the month’s last day',
    partner: true,
  },
  {
    key: 'ibCents',
    column: 'ib_cents',
    label: 'IB commissions',
    kind: 'money',
    help: 'Commissions on the traders’ closed trades under an IB plan (lots, volume, trades, spread, fees), per day',
    partner: true,
  },
  {
    key: 'splitCents',
    column: 'split_cents',
    label: 'Splits',
    kind: 'money',
    help: 'Split commission (MT-4): the share of the partner’s own commissions given to their master (negative), and what a master receives from subs who split with them',
    partner: true,
  },
  {
    key: 'binaryCents',
    column: 'binary_cents',
    label: 'Binary bonus',
    kind: 'money',
    help: 'A share of the weaker binary leg’s volume per week or month, on the period’s last day',
    partner: true,
  },
  {
    key: 'loyaltyCents',
    column: 'loyalty_cents',
    label: 'Loyalty',
    kind: 'money',
    help: 'The loyalty level’s extra commission on sales, and the bonuses for reaching a level',
    partner: true,
  },
  {
    key: 'prizeCents',
    column: 'prize_cents',
    label: 'Prizes',
    kind: 'money',
    help: 'Money prizes won in competitions, on the day the prizes were approved',
    partner: true,
  },
  {
    key: 'overrideCents',
    column: 'override_cents',
    label: 'Sub-affiliate overrides',
    kind: 'money',
    help: 'Earned on the commissions of the partner’s sub-affiliates, at any level (the other commission columns are the partner’s own)',
    partner: true,
  },
  {
    key: 'reversedCents',
    column: 'reversed_cents',
    label: 'Reversed',
    kind: 'money',
    help: 'Commissions taken back for refunds and chargebacks',
    partner: true,
  },
  // Trading data (MTR-4): the traders' closed trades, on the day they closed
  {
    key: 'trades',
    column: 'trades',
    label: 'Trades',
    kind: 'count',
    help: 'Trades the partner’s traders closed',
    partner: true,
  },
  {
    key: 'lotsHundredths',
    column: 'lots_hundredths',
    label: 'Lots × 100',
    kind: 'count',
    help: 'Lots traded, in hundredths as stored (shown as Lots)',
    partner: true,
    hidden: true,
  },
  {
    key: 'volumeCents',
    column: 'volume_cents',
    label: 'Volume',
    kind: 'money',
    help: 'Notional value of the closed trades',
    partner: true,
  },
] as const satisfies readonly (Omit<BaseMeasure, 'key'> & { key: string })[];

export type BaseMeasureKey = (typeof BASE_MEASURES)[number]['key'];
export type BaseTotals = Record<BaseMeasureKey, number>;

export const DERIVED_MEASURES = [
  {
    key: 'clickRate',
    label: 'Click-through rate',
    kind: 'rate',
    help: 'Banner clicks per impression',
    partner: true,
  },
  {
    key: 'netRevenueCents',
    label: 'Net sales',
    kind: 'money',
    help: 'Sales less refunds and chargebacks',
    partner: true,
  },
  {
    key: 'commissionCents',
    label: 'Commission',
    kind: 'money',
    help: 'Commission earned less reversals',
    partner: true,
  },
  {
    key: 'conversionRate',
    label: 'Conversion',
    kind: 'rate',
    help: 'Sign-ups per unique click',
    partner: true,
  },
  {
    key: 'firstPurchaseRate',
    label: 'Buy rate',
    kind: 'rate',
    help: 'First purchases per sign-up',
    partner: true,
  },
  { key: 'epcCents', label: 'EPC', kind: 'money', help: 'Commission per click', partner: true },
  {
    key: 'averageOrderCents',
    label: 'Average order',
    kind: 'money',
    help: 'Sales per purchase',
    partner: true,
  },
  {
    key: 'refundRate',
    label: 'Refund rate',
    kind: 'rate',
    help: 'Refunds and chargebacks per purchase',
    partner: true,
  },
  {
    key: 'passRate',
    label: 'Pass rate',
    kind: 'rate',
    help: 'Challenge phases passed out of those passed or failed',
    partner: false,
  },
  {
    key: 'fundedRate',
    label: 'Funded rate',
    kind: 'rate',
    help: 'Traders funded per first purchase',
    partner: false,
  },
  {
    key: 'netAfterCostsCents',
    label: 'Net after payouts and fees',
    kind: 'money',
    help: 'Net sales less trader payouts and payment fees',
    partner: false,
  },
  { key: 'lots', label: 'Lots', kind: 'number', help: 'Lots traded in the closed trades', partner: true },
] as const;

export type DerivedMeasureKey = (typeof DERIVED_MEASURES)[number]['key'];
export type MeasureKey = BaseMeasureKey | DerivedMeasureKey;
export type Totals = BaseTotals & Record<DerivedMeasureKey, number>;

export interface Measure {
  key: MeasureKey;
  label: string;
  kind: MeasureKind;
  help: string;
  partner: boolean;
}

export const MEASURES: readonly Measure[] = [...BASE_MEASURES, ...DERIVED_MEASURES];
/** The measures offered in pickers and the KPI dictionary (hidden stored columns left out) */
export const VISIBLE_MEASURES: readonly Measure[] = MEASURES.filter((m) => !('hidden' in m && m.hidden));
export const MEASURE_KEYS = MEASURES.map((m) => m.key) as MeasureKey[];
export const BASE_MEASURE_KEYS = BASE_MEASURES.map((m) => m.key) as BaseMeasureKey[];
export const PARTNER_MEASURE_KEYS = MEASURES.filter((m) => m.partner).map((m) => m.key);

export function measure(key: string): Measure | undefined {
  return MEASURES.find((m) => m.key === key);
}

export function emptyTotals(): BaseTotals {
  return Object.fromEntries(BASE_MEASURES.map((m) => [m.key, 0])) as BaseTotals;
}

/** Adds the derived measures to a row's base totals. Rates are 0–1; money is in cents. */
export function withDerived(t: BaseTotals): Totals {
  const div = (a: number, b: number) => (b ? a / b : 0);
  const commission = t.earnedCents - t.reversedCents;
  return {
    ...t,
    netRevenueCents: t.revenueCents - t.refundCents,
    commissionCents: commission,
    clickRate: div(t.bannerClicks, t.impressions),
    conversionRate: div(t.signups, t.uniqueClicks),
    firstPurchaseRate: div(t.firstPurchases, t.signups),
    epcCents: Math.round(div(commission, t.clicks)),
    averageOrderCents: Math.round(div(t.revenueCents, t.purchases)),
    refundRate: div(t.refunds + t.chargebacks, t.purchases),
    passRate: div(t.passes, t.passes + t.fails),
    fundedRate: div(t.funded, t.firstPurchases),
    netAfterCostsCents: t.revenueCents - t.refundCents - t.traderPayoutCents - t.paymentFeeCents,
    lots: t.lotsHundredths / 100,
  };
}

// ── Grouping ──

export const DIMENSIONS = [
  { key: 'day', label: 'Day', partner: true, time: true },
  { key: 'week', label: 'Week', partner: true, time: true },
  { key: 'month', label: 'Month', partner: true, time: true },
  { key: 'affiliate', label: 'Partner', partner: false, time: false },
  { key: 'campaign', label: 'Campaign', partner: true, time: false },
  { key: 's1', label: 'Sub-ID (s1)', partner: true, time: false },
  { key: 'country', label: 'Country', partner: true, time: false },
  { key: 'product', label: 'Product', partner: true, time: false },
  { key: 'manager', label: 'Manager', partner: false, time: false },
] as const;

export type DimensionKey = (typeof DIMENSIONS)[number]['key'];
export const DIMENSION_KEYS = DIMENSIONS.map((d) => d.key) as DimensionKey[];
export const PARTNER_DIMENSION_KEYS = DIMENSIONS.filter((d) => d.partner).map((d) => d.key) as DimensionKey[];

/** Rows a measure can be traced back to ("drill down", REP-1). */
export type DrillSource =
  | 'impressions'
  | 'clicks'
  | 'signups'
  | 'events'
  | 'commissions'
  | 'reversals'
  | 'trading';

export function drillSource(key: MeasureKey): DrillSource | null {
  switch (key) {
    case 'impressions':
      return 'impressions';
    case 'bannerClicks':
    case 'clicks':
    case 'uniqueClicks':
    case 'botClicks':
      return 'clicks';
    case 'signups':
      return 'signups';
    case 'firstPurchases':
    case 'purchases':
    case 'resets':
    case 'revenueCents':
    case 'refunds':
    case 'chargebacks':
    case 'refundCents':
    case 'passes':
    case 'fails':
    case 'funded':
    case 'closedAccounts':
    case 'paymentFeeCents':
    case 'netAfterCostsCents':
    case 'traderPayouts':
    case 'traderPayoutCents':
    case 'netRevenueCents':
    case 'averageOrderCents':
      return 'events';
    case 'earnedCents':
    case 'cpaCents':
    case 'revshareCents':
    case 'milestoneCents':
    case 'deductionCents':
    case 'tierCents':
    case 'promoCents':
    case 'cplCents':
    case 'cpcCents':
    case 'formulaCents':
    case 'hwmCents':
    case 'ibCents':
    case 'splitCents':
    case 'binaryCents':
    case 'loyaltyCents':
    case 'prizeCents':
    case 'overrideCents':
    case 'commissionCents':
      return 'commissions';
    case 'reversedCents':
      return 'reversals';
    case 'trades':
    case 'lotsHundredths':
    case 'lots':
    case 'volumeCents':
      return 'trading';
    default:
      return null;
  }
}

// ── Named reports (REP-3) ──

/** Lists of rows: from the daily totals' sources, or (postbacks, payments) straight from their tables. */
export type ReportList = 'clicks' | 'signups' | 'transactions' | 'commissions' | 'postbacks' | 'payments';
export const REPORT_LISTS: readonly ReportList[] = [
  'clicks',
  'signups',
  'transactions',
  'commissions',
  'postbacks',
  'payments',
];

export interface NamedReport {
  key: string;
  label: string;
  description: string;
  /**
   * "grouped": totals by the grouping; "list": the rows themselves; "cohort": traders by sign-up
   * month (REP-4); "subs": sub-affiliates and the overrides on them; "statement": a partner's
   * ledger with the running balance
   */
  kind: 'grouped' | 'list' | 'cohort' | 'subs' | 'statement';
  groupBy: DimensionKey[];
  measures: MeasureKey[];
  sort: { by: string; dir: 'asc' | 'desc' };
  list?: ReportList;
  partner: boolean;
  /** What a staff member needs besides reports.view */
  staffPermission?: StaffPermission;
  /** What a partner's team member needs (owners have everything) */
  partnerPermission?: AffiliatePermission;
  /** Covers the whole partner account, so not for team members limited to some campaigns */
  wholeAccount?: boolean;
  /** Hidden together with this measure (REP-5) */
  needs?: MeasureKey;
  /** Staff choose one partner first */
  onePartner?: boolean;
}

const PERFORMANCE: MeasureKey[] = [
  'clicks',
  'uniqueClicks',
  'signups',
  'firstPurchases',
  'purchases',
  'netRevenueCents',
  'commissionCents',
  'conversionRate',
  'epcCents',
];

export const NAMED_REPORTS: readonly NamedReport[] = [
  {
    key: 'daily',
    label: 'Daily performance',
    description: 'Clicks to commission, day by day',
    kind: 'grouped',
    groupBy: ['day'],
    measures: PERFORMANCE,
    sort: { by: 'day', dir: 'desc' },
    partner: true,
  },
  {
    key: 'affiliates',
    label: 'Partner performance',
    description: 'Each partner’s results in the period',
    kind: 'grouped',
    groupBy: ['affiliate'],
    measures: [...PERFORMANCE, 'refundCents'],
    sort: { by: 'netRevenueCents', dir: 'desc' },
    partner: false,
  },
  {
    key: 'campaigns',
    label: 'Campaigns',
    description: 'Results per campaign',
    kind: 'grouped',
    groupBy: ['campaign'],
    measures: PERFORMANCE,
    sort: { by: 'clicks', dir: 'desc' },
    partner: true,
  },
  {
    key: 'subids',
    label: 'Sub-IDs',
    description: 'Results per sub-ID s1',
    kind: 'grouped',
    groupBy: ['s1'],
    measures: PERFORMANCE,
    sort: { by: 'clicks', dir: 'desc' },
    partner: true,
  },
  {
    key: 'countries',
    label: 'Countries',
    description: 'Results per country of the trader (or of the click)',
    kind: 'grouped',
    groupBy: ['country'],
    measures: PERFORMANCE,
    sort: { by: 'netRevenueCents', dir: 'desc' },
    partner: true,
  },
  {
    key: 'products',
    label: 'Products',
    description: 'Sales, refunds and commission per challenge product',
    kind: 'grouped',
    groupBy: ['product'],
    measures: [
      'purchases',
      'firstPurchases',
      'revenueCents',
      'refunds',
      'refundCents',
      'netRevenueCents',
      'averageOrderCents',
      'commissionCents',
    ],
    sort: { by: 'revenueCents', dir: 'desc' },
    partner: true,
  },
  {
    key: 'clicks',
    label: 'Clicks',
    description: 'Each click, with its campaign, sub-IDs, country and device',
    kind: 'list',
    list: 'clicks',
    groupBy: [],
    measures: [],
    sort: { by: 'at', dir: 'desc' },
    partner: true,
  },
  {
    key: 'traders',
    label: 'Traders',
    description: 'Each trader who signed up, with their purchases and commission',
    kind: 'list',
    list: 'signups',
    groupBy: [],
    measures: [],
    sort: { by: 'at', dir: 'desc' },
    partner: true,
    partnerPermission: 'portal.traders.view',
  },
  {
    key: 'transactions',
    label: 'Transactions',
    description: 'Each purchase, reset, refund and chargeback',
    kind: 'list',
    list: 'transactions',
    groupBy: [],
    measures: [],
    sort: { by: 'at', dir: 'desc' },
    partner: true,
    staffPermission: 'transactions.view',
    partnerPermission: 'portal.traders.view',
  },
  {
    key: 'commissions',
    label: 'Commissions',
    description: 'Each commission, on the day of the sale or event that earned it',
    kind: 'list',
    list: 'commissions',
    groupBy: [],
    measures: [],
    sort: { by: 'at', dir: 'desc' },
    partner: true,
    staffPermission: 'commissions.view',
    partnerPermission: 'portal.commissions.view',
    needs: 'earnedCents',
  },
  {
    key: 'cohorts',
    label: 'Cohorts',
    description: 'Traders by sign-up month, and what they bought in the months after',
    kind: 'cohort',
    groupBy: [],
    measures: [],
    sort: { by: 'cohort', dir: 'desc' },
    partner: true,
    partnerPermission: 'portal.traders.view',
    wholeAccount: true,
  },
  {
    key: 'subs',
    label: 'Sub-affiliates',
    description: 'Each sub-affiliate’s results and the overrides earned on them',
    kind: 'subs',
    groupBy: [],
    measures: [],
    sort: { by: 'overrideCents', dir: 'desc' },
    partner: true,
    partnerPermission: 'portal.subs.manage',
    wholeAccount: true,
  },
  {
    key: 'postbacks',
    label: 'Postback log',
    description: 'Each postback sent to a partner’s tracker, with the answer',
    kind: 'list',
    list: 'postbacks',
    groupBy: [],
    measures: [],
    sort: { by: 'at', dir: 'desc' },
    partner: true,
    partnerPermission: 'portal.postbacks.manage',
    wholeAccount: true,
  },
  {
    key: 'payments',
    label: 'Payments',
    description: 'Each payment to partners: status, amount, method and reference',
    kind: 'list',
    list: 'payments',
    groupBy: [],
    measures: [],
    sort: { by: 'at', dir: 'desc' },
    partner: true,
    staffPermission: 'payouts.view',
    partnerPermission: 'portal.payouts.view',
    wholeAccount: true,
    needs: 'commissionCents',
  },
  {
    key: 'statement',
    label: 'Statement',
    description: 'A partner’s balance: what was added and paid, with the running balance',
    kind: 'statement',
    groupBy: [],
    measures: [],
    sort: { by: 'at', dir: 'asc' },
    partner: true,
    staffPermission: 'payouts.view',
    partnerPermission: 'portal.payouts.view',
    wholeAccount: true,
    needs: 'commissionCents',
    onePartner: true,
  },
];

/** The list behind a named list report, by its key. */
export function listOf(key: string | null | undefined): ReportList | undefined {
  return NAMED_REPORTS.find((r) => r.key === key)?.list;
}

// ── Column permissions (REP-5) ──

/** The base measures each derived measure is worked out from. */
export const DERIVED_FROM: Record<DerivedMeasureKey, BaseMeasureKey[]> = {
  netRevenueCents: ['revenueCents', 'refundCents'],
  commissionCents: ['earnedCents', 'reversedCents'],
  clickRate: ['bannerClicks', 'impressions'],
  conversionRate: ['signups', 'uniqueClicks'],
  firstPurchaseRate: ['firstPurchases', 'signups'],
  epcCents: ['earnedCents', 'reversedCents', 'clicks'],
  averageOrderCents: ['revenueCents', 'purchases'],
  refundRate: ['refunds', 'chargebacks', 'purchases'],
  passRate: ['passes', 'fails'],
  fundedRate: ['funded', 'firstPurchases'],
  netAfterCostsCents: ['revenueCents', 'refundCents', 'traderPayoutCents', 'paymentFeeCents'],
  lots: ['lotsHundredths'],
};

/** Measures never shown to partners, whatever the settings say. */
export const PARTNER_NEVER: readonly MeasureKey[] = MEASURES.filter((m) => !m.partner).map((m) => m.key);

/** The hidden measures plus every derived measure worked out from one of them. */
export function hiddenClosure(hidden: Iterable<string>): Set<string> {
  const out = new Set(hidden);
  for (const [k, from] of Object.entries(DERIVED_FROM)) if (from.some((b) => out.has(b))) out.add(k);
  // lotsHundredths is stored only for lots
  if (out.has('lots')) out.add('lotsHundredths');
  return out;
}

// ── Cohorts (REP-4) ──

export const COHORT_METRICS = [
  {
    key: 'buyers',
    label: 'Buyers',
    kind: 'count',
    needs: 'purchases',
    help: 'Traders who bought in the month',
  },
  {
    key: 'firstPurchases',
    label: 'First purchases',
    kind: 'count',
    needs: 'firstPurchases',
    help: 'Traders’ first challenge purchases',
  },
  {
    key: 'repeatPurchases',
    label: 'Repeat purchases',
    kind: 'count',
    needs: 'purchases',
    help: 'Purchases and resets after the first',
  },
  {
    key: 'netRevenueCents',
    label: 'Net sales',
    kind: 'money',
    needs: 'netRevenueCents',
    help: 'Purchases and resets less refunds and chargebacks',
  },
  {
    key: 'commissionCents',
    label: 'Commission',
    kind: 'money',
    needs: 'commissionCents',
    help: 'The partner’s own commission on these traders, less reversals',
  },
] as const satisfies readonly {
  key: string;
  label: string;
  kind: MeasureKind;
  needs: MeasureKey;
  help: string;
}[];
export type CohortMetricKey = (typeof COHORT_METRICS)[number]['key'];
export const COHORT_METRIC_KEYS = COHORT_METRICS.map((m) => m.key) as CohortMetricKey[];
/** Months after sign-up shown in a cohort report (month 0 is the sign-up month) */
export const COHORT_MONTHS = 12;

export function namedReport(key: string | null | undefined): NamedReport | undefined {
  return NAMED_REPORTS.find((r) => r.key === key);
}

/** Monday of the ISO week of a YYYY-MM-DD day, as YYYY-MM-DD (Postgres date_trunc('week')). */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Days as YYYY-MM-DD into the fewest [from, to) ranges (to is the day after the last), for
 * rebuilding only the days that changed.
 */
export function dayRanges(days: Iterable<string>): { from: string; to: string }[] {
  const sorted = [...new Set(days)].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const next = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const out: { from: string; to: string }[] = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && last.to === d) last.to = next(d);
    else out.push({ from: d, to: next(d) });
  }
  return out;
}

/** A commission's type as lists show it (staff and partners; partners read the Spanish too) */
export const COMMISSION_KIND_LABELS: Record<string, string> = {
  CPA: 'CPA',
  REVSHARE: 'RevShare',
  MILESTONE: 'Milestone bonus',
  PAYOUT_DEDUCTION: 'Payout deduction',
  TIER_ADJUSTMENT: 'Tier adjustment',
  BOOST: 'Boost',
  BOUNTY: 'Bounty',
  CPL: 'CPL',
  CPC: 'CPC',
  FORMULA: 'Formula plan',
  HWM_ADJUSTMENT: 'High-water mark',
  IB: 'IB (trading)',
  SPLIT: 'Split with master',
  BINARY: 'Binary bonus',
  LOYALTY: 'Loyalty: extra rate',
  LOYALTY_BONUS: 'Loyalty: level bonus',
  PRIZE: 'Competition prize',
  NETWORK: 'Offer goal (network)',
};
