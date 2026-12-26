/**
 * Programme and partner KPIs for a period (SPEC PRT-1, ADM-9): clicks, sign-ups, first purchases,
 * purchases, net revenue, commission, conversion rate and EPC, with a daily series for charts.
 * Money is in base-currency cents. They are read from the daily report totals (@fb/stats), so
 * dashboards and reports always show the same numbers, as of the same time.
 *
 * Scope: one partner (`affiliateId`), or the whole programme (every partner; traders and events
 * without a partner are left out).
 */
import { Prisma, type PrismaClient } from '@fb/db';
import { emptyTotals, type Totals, withDerived } from '@fb/shared/reports';
import { dayBounds } from '@fb/shared/time-zone';
import { aggregateTotals } from '@fb/stats';
import { brandNow } from '@/lib/brand-context';

type Db = PrismaClient;

export interface Kpis {
  clicks: number;
  uniqueClicks: number;
  signups: number;
  firstPurchases: number;
  purchases: number;
  revenueCents: number;
  refundsCents: number;
  netRevenueCents: number;
  commissionCents: number;
  /** Sign-ups per unique click, 0–1 */
  conversionRate: number;
  /** Commission per click, cents */
  epcCents: number;
}

/**
 * Calendar days in the reports' time zone (SET-1), each written as 00:00 UTC of that day. They name
 * days of the totals; for the moments a period starts and ends use `periodMoments`.
 */
export interface Period {
  from: Date;
  /** Exclusive */
  to: Date;
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** The moments a period starts and ends, for rows read by their time. */
export const periodMoments = (p: Period, zone: string) => dayBounds(dayOf(p.from), dayOf(p.to), zone);

export async function periodKpis(
  db: Db,
  p: Period,
  affiliateId?: string,
  affiliateIds?: string[] | null,
): Promise<Kpis> {
  const t = withDerived(
    await aggregateTotals(db, {
      from: dayOf(p.from),
      to: dayOf(p.to),
      affiliateId,
      affiliateIds,
      brandId: brandNow(),
    }),
  );
  return kpisOf(t);
}

/** The dashboard KPIs from totals already added up */
export function kpisOf(t: Totals): Kpis {
  return {
    clicks: t.clicks,
    uniqueClicks: t.uniqueClicks,
    signups: t.signups,
    firstPurchases: t.firstPurchases,
    purchases: t.purchases,
    revenueCents: t.revenueCents,
    refundsCents: t.refundCents,
    netRevenueCents: t.netRevenueCents,
    commissionCents: t.commissionCents,
    conversionRate: t.conversionRate,
    epcCents: t.epcCents,
  };
}

/** What the dashboard reads of each day's (or country's, or partner's) totals */
export interface DashboardSums {
  clicks: number;
  uniqueClicks: number;
  signups: number;
  firstPurchases: number;
  purchases: number;
  revenueCents: number;
  refundCents: number;
  earnedCents: number;
  reversedCents: number;
}
/** The dashboard KPIs of the sum of many rows of `DashboardSums` */
export function kpisOfSums(rows: readonly DashboardSums[]): Kpis {
  const t = emptyTotals();
  for (const r of rows) for (const k of Object.keys(r) as (keyof DashboardSums)[]) t[k] += r[k];
  return kpisOf(withDerived(t));
}

export interface DayPoint {
  day: string;
  clicks: number;
  signups: number;
  netRevenueCents: number;
  commissionCents: number;
}

/** One point per calendar day in the period (days without activity are zero). */
export async function dailySeries(
  db: Db,
  p: Period,
  affiliateId?: string,
  affiliateIds?: string[] | null,
): Promise<DayPoint[]> {
  const rows = await db.$queryRaw<
    { d: Date; clicks: bigint; signups: bigint; net: bigint; commission: bigint }[]
  >`
    SELECT day AS d, SUM(clicks)::bigint AS clicks, SUM(signups)::bigint AS signups,
      SUM(revenue_cents - refund_cents)::bigint AS net, SUM(commission_cents - reversed_cents)::bigint AS commission
    FROM daily_stats
    WHERE day >= ${dayOf(p.from)}::date AND day < ${dayOf(p.to)}::date AND brand_id = ${brandNow()}
      ${affiliateId ? Prisma.sql`AND affiliate_id = ${affiliateId}` : Prisma.empty}
      ${affiliateIds ? Prisma.sql`AND affiliate_id = ANY(${affiliateIds}::text[])` : Prisma.empty}
    GROUP BY day`;
  return seriesOf(p, rows);
}

/** One point per day of the period from per-day sums (days without a row are zero). */
export function seriesOf(
  p: Period,
  rows: readonly { d: Date; clicks: bigint; signups: bigint; net: bigint; commission: bigint }[],
): DayPoint[] {
  const days = new Map<string, DayPoint>();
  for (
    let t = Date.UTC(p.from.getUTCFullYear(), p.from.getUTCMonth(), p.from.getUTCDate());
    t < p.to.getTime();
    t += 86_400_000
  ) {
    const day = new Date(t).toISOString().slice(0, 10);
    days.set(day, { day, clicks: 0, signups: 0, netRevenueCents: 0, commissionCents: 0 });
  }
  for (const r of rows) {
    const point = days.get(dayOf(r.d));
    if (!point) continue;
    point.clicks = Number(r.clicks);
    point.signups = Number(r.signups);
    point.netRevenueCents = Number(r.net);
    point.commissionCents = Number(r.commission);
  }
  return [...days.values()];
}

/**
 * Resolves ?period=yesterday|7d|30d|90d|lastWeek|mtd|lastMonth|12m|ytd|custom&from&to into a period and
 * the one before it. Relative periods (all but custom) suit scheduled reports. `now` is the time
 * on the clocks of the reports' zone: `zonedNow(new Date(), zone)`.
 */
export function resolvePeriod(
  sp: URLSearchParams,
  now = new Date(),
): { period: Period; previous: Period; label: string; key: string } {
  const key = sp.get('period') ?? '30d';
  const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const tomorrow = new Date(startOfDay(now).getTime() + 86_400_000);
  let from: Date;
  let to = tomorrow;
  let label: string;
  switch (key) {
    case 'yesterday':
      from = new Date(tomorrow.getTime() - 2 * 86_400_000);
      to = new Date(tomorrow.getTime() - 86_400_000);
      label = 'Yesterday';
      break;
    case 'lastWeek': {
      // Monday to Sunday of the week before this one
      const today = startOfDay(now);
      const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * 86_400_000);
      from = new Date(monday.getTime() - 7 * 86_400_000);
      to = monday;
      label = 'Last week';
      break;
    }
    case '12m':
      // This month and the 11 before it, whole months
      from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
      label = 'Last 12 months';
      break;
    case '7d':
      from = new Date(tomorrow.getTime() - 7 * 86_400_000);
      label = 'Last 7 days';
      break;
    case '90d':
      from = new Date(tomorrow.getTime() - 90 * 86_400_000);
      label = 'Last 90 days';
      break;
    case 'mtd':
      from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      label = 'This month';
      break;
    case 'lastMonth':
      from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      label = 'Last month';
      break;
    case 'ytd':
      from = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
      label = 'This year';
      break;
    case 'custom': {
      const f = new Date(sp.get('from') ?? '');
      const t = new Date(sp.get('to') ?? '');
      if (
        !Number.isNaN(f.getTime()) &&
        !Number.isNaN(t.getTime()) &&
        f <= t &&
        t.getTime() - f.getTime() <= 400 * 86_400_000
      ) {
        from = startOfDay(f);
        to = new Date(startOfDay(t).getTime() + 86_400_000);
        label = `${from.toISOString().slice(0, 10)} – ${t.toISOString().slice(0, 10)}`;
        break;
      }
      from = new Date(tomorrow.getTime() - 30 * 86_400_000);
      label = 'Last 30 days';
      break;
    }
    default:
      from = new Date(tomorrow.getTime() - 30 * 86_400_000);
      label = 'Last 30 days';
  }
  const length = to.getTime() - from.getTime();
  // This month compares with the same days of last month, this year with the same days of last
  // year, last month with the month before; other periods with the same length just before
  let previous: Period;
  if (key === 'mtd') {
    const prevStart = Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - 1, 1);
    previous = { from: new Date(prevStart), to: new Date(Math.min(prevStart + length, from.getTime())) };
  } else if (key === 'ytd') {
    // The same days of last year
    const prevStart = Date.UTC(from.getUTCFullYear() - 1, 0, 1);
    previous = { from: new Date(prevStart), to: new Date(prevStart + length) };
  } else if (key === 'lastMonth') {
    previous = { from: new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - 1, 1)), to: from };
  } else {
    previous = { from: new Date(from.getTime() - length), to: from };
  }
  return { period: { from, to }, previous, label, key };
}
