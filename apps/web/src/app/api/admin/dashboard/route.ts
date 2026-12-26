/**
 * The admin dashboard (SPEC ADM-9), from the platform data: programme KPIs for a period against
 * the period before (month on month for calendar months), a daily series, sign-ups and revenue by
 * country, the top partners (all from the daily report totals, with their "as of" time), and what
 * is waiting for staff (approvals, payments, events, postbacks, sales held for fraud review).
 */
import { Prisma } from '@fb/db';
import { QUALITY_WINDOW } from '@fb/engine';
import { addDays, dayStart, localDay, zonedNow } from '@fb/shared/time-zone';
import { reportTimeZone, statsFreshness } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { scopedTo, visibleAffiliateIds } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import {
  type DashboardSums,
  kpisOfSums,
  periodKpis,
  periodMoments,
  resolvePeriod,
  seriesOf,
} from '@/lib/kpis';
import { requirePermission, STAFF_ROLE_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { hiddenFor, hideFields } from '@/lib/report-columns';

interface GroupedRow {
  /** 0 on a day's row */
  g_day: number;
  /** 0 on a country's row; both 1 on a partner's */
  g_country: number;
  day: Date | null;
  country: string | null;
  id: string | null;
  clicks: bigint;
  unique_clicks: bigint;
  signups: bigint;
  first_purchases: bigint;
  purchases: bigint;
  revenue_cents: bigint;
  refund_cents: bigint;
  earned_cents: bigint;
  reversed_cents: bigint;
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'dashboard.view');
  if (denied) return denied;
  const zone = await reportTimeZone(prisma);
  const { period, previous, label, key } = resolvePeriod(
    request.nextUrl.searchParams,
    zonedNow(new Date(), zone),
  );
  const dayAgo = new Date(Date.now() - 86_400_000);
  const joined = periodMoments(period, zone);
  const from = period.from.toISOString().slice(0, 10);
  const to = period.to.toISOString().slice(0, 10);
  // Staff data scope (ROL-3): everything below counts only the partners the caller sees
  const ids = await visibleAffiliateIds(request);
  const inIds = ids ? Prisma.sql`AND affiliate_id = ANY(${ids}::text[])` : Prisma.empty;
  const mine = scopedTo(ids);
  const me = request.headers.get('x-user-id') ?? '';
  const mineAff = ids ? { id: { in: ids } } : {};

  const [
    grouped,
    before,
    pendingApprovals,
    payments,
    events,
    postbacks,
    partners,
    freshness,
    fraudReviews,
    documentsToReview,
    tasksDue,
    hidden,
  ] = await Promise.all([
    // The period's days, countries and partners in one read of the totals (step 5.3: four reads
    // of a month of a busy programme took 11 seconds)
    prisma.$queryRaw<GroupedRow[]>`
        SELECT GROUPING(day) AS g_day, GROUPING(country) AS g_country, day, country, affiliate_id AS id,
          SUM(clicks)::bigint AS clicks, SUM(unique_clicks)::bigint AS unique_clicks,
          SUM(signups)::bigint AS signups, SUM(first_purchases)::bigint AS first_purchases,
          SUM(purchases)::bigint AS purchases, SUM(revenue_cents)::bigint AS revenue_cents,
          SUM(refund_cents)::bigint AS refund_cents, SUM(commission_cents)::bigint AS earned_cents,
          SUM(reversed_cents)::bigint AS reversed_cents
        FROM daily_stats
        WHERE day >= ${from}::date AND day < ${to}::date AND brand_id = ${brandNow()} ${inIds}
        GROUP BY GROUPING SETS ((day), (country), (affiliate_id))`,
    periodKpis(prisma, previous, undefined, ids),
    prisma.affiliate.count({ where: { ...mineAff, status: 'PENDING' } }),
    prisma.payment.aggregate({
      where: { ...mine, status: 'IN_APPROVAL' },
      _count: { _all: true },
      _sum: { commissionCents: true, adjustmentCents: true },
    }),
    prisma.platformEvent.groupBy({
      by: ['status'],
      // Events not yet tied to a partner are counted for staff who see every partner only
      where: { ...mine, status: { in: ['FAILED', 'RECEIVED', 'UNATTRIBUTED'] } },
      _count: { _all: true },
    }),
    prisma.postbackDelivery.count({
      where: {
        status: 'FAILED',
        isTest: false,
        createdAt: { gte: dayAgo },
        ...mine,
      },
    }),
    prisma.affiliate.count({ where: { ...mineAff, approvedAt: { gte: joined.from, lt: joined.to } } }),
    statsFreshness(prisma),
    prisma.fraudReview.count({ where: { ...mine, status: 'PENDING', NOT: { heldFor: QUALITY_WINDOW } } }),
    prisma.complianceDocument.count({ where: { ...mine, status: 'PENDING' } }),
    // The caller's own open tasks due by the end of today (ADM-8)
    prisma.partnerTask.count({
      where: {
        ...mine,
        status: 'OPEN',
        dueAt: { lt: dayStart(addDays(localDay(new Date(), zone), 1), zone) },
        OR: [{ assigneeId: me }, { assigneeId: null, createdById: me }],
      },
    }),
    // Measures hidden from the caller's role (REP-5)
    hiddenFor(prisma, request.headers.get(STAFF_ROLE_HEADER) ?? ''),
  ]);
  const hide = <T extends object>(v: T) => hideFields(v, hidden);

  const sums = (r: GroupedRow): DashboardSums => ({
    clicks: Number(r.clicks),
    uniqueClicks: Number(r.unique_clicks),
    signups: Number(r.signups),
    firstPurchases: Number(r.first_purchases),
    purchases: Number(r.purchases),
    revenueCents: Number(r.revenue_cents),
    refundCents: Number(r.refund_cents),
    earnedCents: Number(r.earned_cents),
    reversedCents: Number(r.reversed_cents),
  });
  const byDay = grouped.filter((r) => r.g_day === 0);
  const kpis = kpisOfSums(byDay.map(sums));
  const series = seriesOf(
    period,
    byDay.map((r) => ({
      d: r.day as Date,
      clicks: r.clicks,
      signups: r.signups,
      net: r.revenue_cents - r.refund_cents,
      commission: r.earned_cents - r.reversed_cents,
    })),
  );
  const countries = grouped
    .filter(
      (r) =>
        r.g_country === 0 && (r.signups > 0n || r.first_purchases > 0n || r.revenue_cents !== r.refund_cents),
    )
    .map((r) => ({
      country: r.country as string,
      signups: r.signups,
      customers: r.first_purchases,
      net: r.revenue_cents - r.refund_cents,
    }))
    .sort((a, b) => Number(b.signups - a.signups));
  const top = grouped
    .filter((r) => r.g_day === 1 && r.g_country === 1)
    .map((r) => ({
      id: r.id as string,
      net: r.revenue_cents - r.refund_cents,
      signups: r.signups,
      commission: r.earned_cents - r.reversed_cents,
    }))
    .sort((a, b) => (b.net === a.net ? Number(b.signups - a.signups) : b.net > a.net ? 1 : -1))
    .slice(0, 10);

  const names = await prisma.affiliate.findMany({
    where: { id: { in: top.map((t) => t.id) } },
    select: { id: true, referralCode: true, user: { select: { name: true } } },
  });
  const nameOf = new Map(names.map((n) => [n.id, n]));
  const n = (v: bigint | null) => Number(v ?? 0);
  const eventCount = (s: string) => events.find((e) => e.status === s)?._count._all ?? 0;

  return NextResponse.json({
    period: {
      key,
      label,
      from: period.from,
      to: period.to,
      previousFrom: previous.from,
      previousTo: previous.to,
      timeZone: zone,
    },
    kpis: hide(kpis),
    previous: hide(before),
    newPartners: partners,
    activePartners: await prisma.affiliate.count({ where: { ...mineAff, status: 'ACTIVE' } }),
    series: series.map(hide),
    freshness,
    countries: countries.map((c) =>
      hide({
        country: c.country || null,
        signups: n(c.signups),
        customers: n(c.customers),
        netRevenueCents: n(c.net),
      }),
    ),
    topPartners: top
      .filter((t) => n(t.net) !== 0 || n(t.signups) > 0)
      .map((t) => ({
        id: t.id,
        name: nameOf.get(t.id)?.user.name ?? '—',
        code: nameOf.get(t.id)?.referralCode ?? '',
        netRevenueCents: n(t.net),
        signups: n(t.signups),
        commissionCents: n(t.commission),
      }))
      .map(hide),
    queues: {
      pendingApprovals,
      paymentsInApproval: payments._count._all,
      paymentsInApprovalCents: (payments._sum.commissionCents ?? 0) + (payments._sum.adjustmentCents ?? 0),
      eventsFailed: eventCount('FAILED'),
      eventsWaiting: eventCount('RECEIVED'),
      eventsUnattributed: eventCount('UNATTRIBUTED'),
      postbacksFailed24h: postbacks,
      fraudReviews,
      documentsToReview,
      tasksDue,
    },
  });
}

export const dynamic = 'force-dynamic';
