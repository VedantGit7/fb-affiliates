/**
 * The source rows behind each daily total, as SQL. The refresh sums them into daily_stats, and
 * "drill down" (REP-1) lists them, so a total and its rows always follow the same rules.
 *
 * Every source yields the same columns: the key (day, brand_id, affiliate_id, campaign_id, s1,
 * country, product_id; "" for none), the row's ID and time (ref_id, at), and one column per base
 * measure (0 where the source has nothing to add).
 *
 * The rules:
 * - Days are calendar days in the brand's time zone (SET-1; `SourceRange.tz`), UTC by default.
 * - Impressions count on the day of the view, from the tracker's daily counts (impression_days).
 *   The tracker counts them in the brand's zone at the time; they stay on that day if it changes.
 * - Clicks count on the day of the click, for the partner of the link; bots only in bot_clicks.
 * - Sign-ups count on the day the trader registered, for the trader's partner now.
 * - Events count on the day they happened, for the partner the event was credited to; only
 *   processed events.
 * - Commissions count on the day of the event that earned them (a sale, a stage passed, a payout
 *   deduction on the day of the trader payout), reversals on the day of the refund
 *   or chargeback that took them back, so a day's sales and commission line up (a sale synced
 *   late still lands on the day it happened). Rejected and cancelled commissions (and their
 *   reversals) are left out, and so are Refferq's old commissions (no platform event).
 * - Campaign and sub-ID come from the trader's click, but only while the trader still belongs to
 *   the partner of that click (after a reassignment the new partner's rows have none).
 * - Country is the trader's, else the click's. Product is the event's; a refund without one takes
 *   the product of the order it refunds.
 * - Trading (trades, lots, volume) counts on the day the trades closed, for the trader's partner
 *   now (like sign-ups), with the product of the trading account.
 */
import { Prisma } from '@fb/db';
import { BASE_MEASURES, type BaseMeasureKey, type DrillSource } from '@fb/shared/reports';

/** Inclusive start day and exclusive end day, YYYY-MM-DD, in the brand's time zone. */
export interface DayRange {
  from: string;
  to: string;
}

/** The days to read from the sources, and the zone (IANA name) that makes them days. */
export interface SourceRange extends DayRange {
  tz: string;
  /** Only this brand's rows */
  brandId?: string;
}

export const MEASURE_COLUMNS = BASE_MEASURES.map((m) => m.column);
export const KEY_COLUMNS = [
  'day',
  'brand_id',
  'affiliate_id',
  'campaign_id',
  's1',
  'country',
  'product_id',
] as const;

const col = (name: string) => Prisma.raw(`"${name}"`);

/** One expression per base measure, in catalogue order; measures not given are 0. */
function measures(given: Partial<Record<BaseMeasureKey, Prisma.Sql>>): Prisma.Sql {
  return Prisma.join(
    BASE_MEASURES.map((m) => {
      const expr = given[m.key];
      return expr
        ? Prisma.sql`(${expr})::bigint AS ${col(m.column)}`
        : Prisma.sql`0::bigint AS ${col(m.column)}`;
    }),
    ', ',
  );
}

/** The calendar day of a UTC timestamp. */
const localDay = (at: Prisma.Sql, tz: string) =>
  tz === 'UTC'
    ? Prisma.sql`(${at})::date`
    : Prisma.sql`((${at}) AT TIME ZONE 'UTC' AT TIME ZONE ${tz}::text)::date`;

/** The moment a calendar day starts, as a UTC timestamp (the same for every row, so indexes work). */
const dayStart = (day: string, tz: string) =>
  tz === 'UTC'
    ? Prisma.sql`${day}::date`
    : Prisma.sql`(${day}::date::timestamp AT TIME ZONE ${tz}::text AT TIME ZONE 'UTC')`;

const inRange = (at: Prisma.Sql, r: SourceRange) =>
  Prisma.sql`${at} >= ${dayStart(r.from, r.tz)} AND ${at} < ${dayStart(r.to, r.tz)}`;

/** For rows that are counts per day already. */
const dayInRange = (day: Prisma.Sql, r: DayRange) =>
  Prisma.sql`${day} >= ${r.from}::date AND ${day} < ${r.to}::date`;

const onlyBrand = (column: Prisma.Sql, r: SourceRange) =>
  r.brandId ? Prisma.sql`AND ${column} = ${r.brandId}` : Prisma.empty;

const onlyAffiliate = (column: Prisma.Sql, affiliateId?: string) =>
  affiliateId ? Prisma.sql`AND ${column} = ${affiliateId}` : Prisma.empty;

/** Campaign, s1 and country from the trader's click while it belongs to the same partner. */
const clickKeys = Prisma.sql`COALESCE(k.campaign_id, '') AS campaign_id, COALESCE(k.s1, '') AS s1,
  COALESCE(t.country, k.country, '') AS country`;

export function impressionsSql(r: SourceRange, affiliateId?: string): Prisma.Sql {
  return Prisma.sql`
    SELECT i.day, i.brand_id, i.affiliate_id, i.campaign_id, i.s1, i.country, '' AS product_id,
      concat_ws('|', i.day, i.affiliate_id, i.creative_id, i.campaign_id, i.country, i.s1) AS ref_id,
      i.day::timestamp AS at,
      ${measures({ impressions: Prisma.sql`i.impressions` })}
    FROM impression_days i
    WHERE ${dayInRange(Prisma.sql`i.day`, r)} ${onlyBrand(Prisma.sql`i.brand_id`, r)} ${onlyAffiliate(Prisma.sql`i.affiliate_id`, affiliateId)}`;
}

export function clicksSql(r: SourceRange, affiliateId?: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${localDay(Prisma.sql`c.created_at`, r.tz)} AS day, c.brand_id, c.affiliate_id, COALESCE(c.campaign_id, '') AS campaign_id,
      COALESCE(c.s1, '') AS s1, COALESCE(c.country, '') AS country, '' AS product_id,
      c.id AS ref_id, c.created_at AS at,
      ${measures({
        clicks: Prisma.sql`(NOT c.is_bot)::int`,
        uniqueClicks: Prisma.sql`(NOT c.is_bot AND c.is_unique)::int`,
        botClicks: Prisma.sql`c.is_bot::int`,
        bannerClicks: Prisma.sql`(NOT c.is_bot AND c.from_banner)::int`,
      })}
    FROM clicks c
    WHERE ${inRange(Prisma.sql`c.created_at`, r)} ${onlyBrand(Prisma.sql`c.brand_id`, r)} ${onlyAffiliate(Prisma.sql`c.affiliate_id`, affiliateId)}`;
}

export function signupsSql(r: SourceRange, affiliateId?: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${localDay(Prisma.sql`t.signed_up_at`, r.tz)} AS day, t.brand_id, t.affiliate_id, ${clickKeys}, '' AS product_id,
      t.id AS ref_id, t.signed_up_at AS at,
      ${measures({ signups: Prisma.sql`1` })}
    FROM traders t
    LEFT JOIN clicks k ON k.id = t.click_id AND k.affiliate_id = t.affiliate_id
    WHERE t.affiliate_id IS NOT NULL AND ${inRange(Prisma.sql`t.signed_up_at`, r)} ${onlyBrand(Prisma.sql`t.brand_id`, r)}
      ${onlyAffiliate(Prisma.sql`t.affiliate_id`, affiliateId)}`;
}

const EVENT_TYPES = Prisma.sql`('PURCHASE', 'RESET', 'REFUND', 'CHARGEBACK', 'CHALLENGE_PASSED',
  'CHALLENGE_FAILED', 'FUNDED', 'ACCOUNT_CLOSED', 'TRADER_PAYOUT')`;
const net = Prisma.sql`COALESCE(e.net_base_cents, 0)`;

export function eventsSql(r: SourceRange, affiliateId?: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${localDay(Prisma.sql`e.occurred_at`, r.tz)} AS day, e.brand_id, e.affiliate_id, ${clickKeys},
      COALESCE(e.product_id, refunded.product_id, '') AS product_id, e.id AS ref_id, e.occurred_at AS at,
      ${measures({
        firstPurchases: Prisma.sql`(e.type = 'PURCHASE' AND e.is_first_purchase IS TRUE)::int`,
        purchases: Prisma.sql`(e.type IN ('PURCHASE', 'RESET'))::int`,
        resets: Prisma.sql`(e.type = 'RESET')::int`,
        revenueCents: Prisma.sql`CASE WHEN e.type IN ('PURCHASE', 'RESET') THEN ${net} ELSE 0 END`,
        refunds: Prisma.sql`(e.type = 'REFUND')::int`,
        chargebacks: Prisma.sql`(e.type = 'CHARGEBACK')::int`,
        refundCents: Prisma.sql`CASE WHEN e.type IN ('REFUND', 'CHARGEBACK') THEN ${net} ELSE 0 END`,
        paymentFeeCents: Prisma.sql`CASE WHEN e.type IN ('PURCHASE', 'RESET') THEN COALESCE(e.fee_base_cents, 0) ELSE 0 END`,
        passes: Prisma.sql`(e.type = 'CHALLENGE_PASSED')::int`,
        fails: Prisma.sql`(e.type = 'CHALLENGE_FAILED')::int`,
        funded: Prisma.sql`(e.type = 'FUNDED')::int`,
        closedAccounts: Prisma.sql`(e.type = 'ACCOUNT_CLOSED')::int`,
        traderPayouts: Prisma.sql`(e.type = 'TRADER_PAYOUT')::int`,
        traderPayoutCents: Prisma.sql`CASE WHEN e.type = 'TRADER_PAYOUT' THEN ${net} ELSE 0 END`,
      })}
    FROM events e
    LEFT JOIN traders t ON t.id = e.trader_id
    LEFT JOIN clicks k ON k.id = t.click_id AND k.affiliate_id = e.affiliate_id
    -- A refund or chargeback without a product takes the product of the order it refunds
    LEFT JOIN LATERAL (
      SELECT p.product_id FROM events p
      WHERE e.type IN ('REFUND', 'CHARGEBACK') AND e.product_id IS NULL AND e.order_id IS NOT NULL
        AND p.order_id = e.order_id AND p.trader_id = e.trader_id AND p.type IN ('PURCHASE', 'RESET')
      ORDER BY p.occurred_at LIMIT 1
    ) refunded ON true
    WHERE e.status = 'PROCESSED' AND e.affiliate_id IS NOT NULL AND e.type IN ${EVENT_TYPES}
      AND ${inRange(Prisma.sql`e.occurred_at`, r)} ${onlyBrand(Prisma.sql`e.brand_id`, r)}
      ${onlyAffiliate(Prisma.sql`e.affiliate_id`, affiliateId)}`;
}

// Engine commissions: on an event, or (tier adjustments, bounties) dated by earned_at
const COUNTED_COMMISSION = Prisma.sql`(m.event_id IS NOT NULL OR m.earned_at IS NOT NULL) AND m.status NOT IN ('REJECTED', 'CANCELLED')`;

export function commissionsSql(r: SourceRange, affiliateId?: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${localDay(Prisma.sql`COALESCE(e.occurred_at, m.earned_at)`, r.tz)} AS day, m.brand_id, m.affiliate_id, ${clickKeys},
      COALESCE(e.product_id, '') AS product_id, m.id AS ref_id, COALESCE(e.occurred_at, m.earned_at) AS at,
      ${measures({
        earnedCents: Prisma.sql`m.amount_cents`,
        // The kinds are the partner's own commissions; overrides on their subs are one column
        cpaCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'CPA' THEN m.amount_cents ELSE 0 END`,
        revshareCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'REVSHARE' THEN m.amount_cents ELSE 0 END`,
        milestoneCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'MILESTONE' THEN m.amount_cents ELSE 0 END`,
        deductionCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'PAYOUT_DEDUCTION' THEN m.amount_cents ELSE 0 END`,
        tierCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'TIER_ADJUSTMENT' THEN m.amount_cents ELSE 0 END`,
        promoCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind IN ('BOOST', 'BOUNTY') THEN m.amount_cents ELSE 0 END`,
        cplCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'CPL' THEN m.amount_cents ELSE 0 END`,
        cpcCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'CPC' THEN m.amount_cents ELSE 0 END`,
        formulaCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'FORMULA' THEN m.amount_cents ELSE 0 END`,
        hwmCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'HWM_ADJUSTMENT' THEN m.amount_cents ELSE 0 END`,
        ibCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'IB' THEN m.amount_cents ELSE 0 END`,
        // A split is the sub's share given (level 0, negative) and the master's share received (level 1)
        splitCents: Prisma.sql`CASE WHEN m.kind = 'SPLIT' THEN m.amount_cents ELSE 0 END`,
        binaryCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'BINARY' THEN m.amount_cents ELSE 0 END`,
        loyaltyCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind IN ('LOYALTY', 'LOYALTY_BONUS') THEN m.amount_cents ELSE 0 END`,
        prizeCents: Prisma.sql`CASE WHEN m.tier_level = 0 AND m.kind = 'PRIZE' THEN m.amount_cents ELSE 0 END`,
        overrideCents: Prisma.sql`CASE WHEN m.tier_level > 0 AND m.kind IS DISTINCT FROM 'SPLIT' THEN m.amount_cents ELSE 0 END`,
      })}
    FROM commissions m
    LEFT JOIN events e ON e.id = m.event_id
    LEFT JOIN traders t ON t.id = m.trader_id
    LEFT JOIN clicks k ON k.id = t.click_id AND k.affiliate_id = m.affiliate_id
    WHERE ${COUNTED_COMMISSION} AND ${inRange(Prisma.sql`COALESCE(e.occurred_at, m.earned_at)`, r)}
      ${onlyBrand(Prisma.sql`m.brand_id`, r)} ${onlyAffiliate(Prisma.sql`m.affiliate_id`, affiliateId)}`;
}

export function reversalsSql(r: SourceRange, affiliateId?: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${localDay(Prisma.sql`re.occurred_at`, r.tz)} AS day, m.brand_id, m.affiliate_id, ${clickKeys},
      COALESCE(e.product_id, '') AS product_id, x.id AS ref_id, re.occurred_at AS at,
      ${measures({ reversedCents: Prisma.sql`x.amount_cents` })}
    FROM commission_reversals x
    JOIN events re ON re.id = x.event_id
    JOIN commissions m ON m.id = x.commission_id
    -- A split commission (MT-4) has no event: it is reversed with the commission it splits
    LEFT JOIN commissions src ON src.id = m.source_commission_id AND m.event_id IS NULL
    JOIN events e ON e.id = COALESCE(m.event_id, src.event_id)
    LEFT JOIN traders t ON t.id = m.trader_id
    LEFT JOIN clicks k ON k.id = t.click_id AND k.affiliate_id = m.affiliate_id
    WHERE ${COUNTED_COMMISSION} AND ${inRange(Prisma.sql`re.occurred_at`, r)} ${onlyBrand(Prisma.sql`m.brand_id`, r)}
      ${onlyAffiliate(Prisma.sql`m.affiliate_id`, affiliateId)}`;
}

/**
 * A trading account's totals per calendar day. `trading_days` holds them for UTC days (IB
 * commission is worked out from those); for another zone they are added up from the trades.
 */
export function tradingDaysSql(r: SourceRange): Prisma.Sql {
  if (r.tz === 'UTC') return Prisma.sql`trading_days`;
  return Prisma.sql`(
    SELECT x.trading_account_id, x.trader_id, ${localDay(Prisma.sql`x.closed_at`, r.tz)} AS day,
      COUNT(*) AS trades, SUM(x.lots_hundredths) AS lots_hundredths,
      COALESCE(SUM(x.notional_base_cents), 0) AS volume_cents
    FROM trades x WHERE ${inRange(Prisma.sql`x.closed_at`, r)}
    GROUP BY 1, 2, 3)`;
}

export function tradingSql(r: SourceRange, affiliateId?: string): Prisma.Sql {
  return Prisma.sql`
    SELECT d.day, t.brand_id, t.affiliate_id, ${clickKeys}, COALESCE(a.product_id, '') AS product_id,
      d.trading_account_id || ':' || d.day::text AS ref_id, d.day::timestamp AS at,
      ${measures({
        trades: Prisma.sql`d.trades`,
        lotsHundredths: Prisma.sql`d.lots_hundredths`,
        volumeCents: Prisma.sql`d.volume_cents`,
      })}
    FROM ${tradingDaysSql(r)} d
    JOIN traders t ON t.id = d.trader_id
    JOIN trading_accounts a ON a.id = d.trading_account_id
    LEFT JOIN clicks k ON k.id = t.click_id AND k.affiliate_id = t.affiliate_id
    WHERE t.affiliate_id IS NOT NULL AND ${dayInRange(Prisma.sql`d.day`, r)} ${onlyBrand(Prisma.sql`t.brand_id`, r)}
      ${onlyAffiliate(Prisma.sql`t.affiliate_id`, affiliateId)}`;
}

export function sourceSql(source: DrillSource, r: SourceRange, affiliateId?: string): Prisma.Sql {
  switch (source) {
    case 'impressions':
      return impressionsSql(r, affiliateId);
    case 'clicks':
      return clicksSql(r, affiliateId);
    case 'signups':
      return signupsSql(r, affiliateId);
    case 'events':
      return eventsSql(r, affiliateId);
    case 'commissions':
      return commissionsSql(r, affiliateId);
    case 'reversals':
      return reversalsSql(r, affiliateId);
    case 'trading':
      return tradingSql(r, affiliateId);
  }
}

/** Every source for the range, as one row set. */
export function allSourcesSql(r: SourceRange, affiliateId?: string): Prisma.Sql {
  return Prisma.join(
    (['impressions', 'clicks', 'signups', 'events', 'commissions', 'reversals', 'trading'] as const).map(
      (s) => Prisma.sql`(${sourceSql(s, r, affiliateId)})`,
    ),
    ' UNION ALL ',
  );
}
