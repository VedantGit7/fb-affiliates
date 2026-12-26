/**
 * Marketing tools (P2 step 2.9) on the database: stats per creative (MKT-2), analytics for a link
 * (BEY-8), a campaign's current and coming plans (PRT-10), and partners' own tracking domains
 * (BEY-9). Used by the admin and portal APIs.
 */
import { randomBytes } from 'node:crypto';
import { Prisma, type PrismaClient } from '@fb/db';
import { resolvePlan } from '@fb/engine';
import { isSameOrSubdomain, parseDomain } from '@fb/shared/marketing';
import { addDays, dayStart } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { planHeadline } from '@/lib/commission-rate';

type Db = PrismaClient;

export interface Range {
  /** YYYY-MM-DD, both days included */
  from: string;
  to: string;
}
/** The moments a range of days starts and ends, in the zone the reports count days in (SET-1) */
const bounds = (r: Range, zone: string) => ({
  start: dayStart(r.from, zone),
  end: dayStart(addDays(r.to, 1), zone),
});
const n = (v: unknown) => Number(v ?? 0);

// ─── Creative stats (MKT-2) ──────────────────────────────────────

export interface CreativeStat {
  creativeId: string;
  clicks: number;
  uniqueClicks: number;
  signups: number;
  firstPurchases: number;
  revenueCents: number;
  commissionCents: number;
  /** Commission per click, in cents (EPC) */
  epcCents: number | null;
  /** Views of the banner where it is placed with the embed code (TRK-12) */
  impressions: number;
  /** Clicks on it there; clicks on a copied link are not among them */
  bannerClicks: number;
  /** Click-through rate, 0–1: banner clicks per view. Null without views */
  clickRate: number | null;
}

/**
 * Per creative over a period: views and clicks of the embedded banner; human clicks with `cr=<creative>`, sign-ups and first purchases of
 * the traders those clicks brought (counted on their own day), their purchases' net revenue and
 * the commission their partner earned on them. EPC is that commission over the clicks. With a
 * partner, only their clicks and traders.
 */
export async function creativeStats(
  db: Db,
  o: Range & { brandId: string; affiliateId?: string | null },
): Promise<Map<string, CreativeStat>> {
  const { start, end } = bounds(o, await reportTimeZone(db, o.brandId));
  const aff = o.affiliateId ?? null;
  const rows = await db.$queryRaw<
    {
      creative_id: string;
      clicks: bigint | null;
      unique_clicks: bigint | null;
      signups: bigint | null;
      first_purchases: bigint | null;
      revenue: bigint | null;
      commission: bigint | null;
      impressions: bigint | null;
      banner_clicks: bigint | null;
    }[]
  >`
    WITH k AS (
      SELECT creative_id,
             count(*) FILTER (WHERE NOT is_bot) AS clicks,
             count(*) FILTER (WHERE NOT is_bot AND is_unique) AS unique_clicks,
             count(*) FILTER (WHERE NOT is_bot AND from_banner) AS banner_clicks
      FROM clicks
      WHERE brand_id = ${o.brandId} AND creative_id IS NOT NULL
        AND created_at >= ${start} AND created_at < ${end}
        AND (${aff}::text IS NULL OR affiliate_id = ${aff})
      GROUP BY creative_id
    ), v AS (
      SELECT creative_id, sum(impressions) AS impressions
      FROM impression_days
      WHERE brand_id = ${o.brandId} AND day >= ${o.from}::date AND day <= ${o.to}::date
        AND (${aff}::text IS NULL OR affiliate_id = ${aff})
      GROUP BY creative_id
    ), tr AS (
      SELECT t.id, t.affiliate_id, c.creative_id, t.signed_up_at, t.first_purchase_at
      FROM traders t JOIN clicks c ON c.id = t.click_id
      WHERE c.creative_id IS NOT NULL AND c.brand_id = ${o.brandId}
        AND (${aff}::text IS NULL OR t.affiliate_id = ${aff})
    ), s AS (
      SELECT creative_id,
             count(*) FILTER (WHERE signed_up_at >= ${start} AND signed_up_at < ${end}) AS signups,
             count(*) FILTER (WHERE first_purchase_at >= ${start} AND first_purchase_at < ${end}) AS first_purchases
      FROM tr GROUP BY creative_id
    ), r AS (
      SELECT tr.creative_id, sum(e.net_base_cents) AS revenue
      FROM tr JOIN events e ON e.trader_id = tr.id
      WHERE e.type IN ('PURCHASE', 'RESET') AND e.status = 'PROCESSED'
        AND e.occurred_at >= ${start} AND e.occurred_at < ${end}
      GROUP BY tr.creative_id
    ), m AS (
      SELECT tr.creative_id, sum(cm.amount_cents - cm.reversed_cents) AS commission
      FROM tr JOIN commissions cm ON cm.trader_id = tr.id AND cm.affiliate_id = tr.affiliate_id
      WHERE cm.status NOT IN ('REJECTED', 'CANCELLED', 'REVERSED') AND cm.created_at >= ${start} AND cm.created_at < ${end}
      GROUP BY tr.creative_id
    )
    SELECT ids.creative_id, k.clicks, k.unique_clicks, s.signups, s.first_purchases, r.revenue, m.commission,
           v.impressions, k.banner_clicks
    FROM (SELECT creative_id FROM k UNION SELECT creative_id FROM s UNION SELECT creative_id FROM r
          UNION SELECT creative_id FROM m UNION SELECT creative_id FROM v) ids
    LEFT JOIN k USING (creative_id) LEFT JOIN s USING (creative_id)
    LEFT JOIN r USING (creative_id) LEFT JOIN m USING (creative_id)
    LEFT JOIN v USING (creative_id)`;
  const out = new Map<string, CreativeStat>();
  for (const r of rows) {
    const clicks = n(r.clicks);
    const commissionCents = n(r.commission);
    const impressions = n(r.impressions);
    const bannerClicks = n(r.banner_clicks);
    out.set(r.creative_id, {
      creativeId: r.creative_id,
      clicks,
      uniqueClicks: n(r.unique_clicks),
      signups: n(r.signups),
      firstPurchases: n(r.first_purchases),
      revenueCents: n(r.revenue),
      commissionCents,
      epcCents: clicks ? Math.round(commissionCents / clicks) : null,
      impressions,
      bannerClicks,
      clickRate: impressions ? bannerClicks / impressions : null,
    });
  }
  return out;
}

export const emptyCreativeStat = (creativeId: string): CreativeStat => ({
  creativeId,
  clicks: 0,
  uniqueClicks: 0,
  signups: 0,
  firstPurchases: 0,
  revenueCents: 0,
  commissionCents: 0,
  epcCents: null,
  impressions: 0,
  bannerClicks: 0,
  clickRate: null,
});

// ─── Link analytics (BEY-8) ──────────────────────────────────────

/** What a link's clicks can be broken down by. Each is a fixed SQL expression on `clicks k`. */
export const ANALYTICS_DIMENSIONS = {
  country: { label: 'Country', sql: "coalesce(k.country, '')" },
  device: { label: 'Device', sql: "coalesce(k.device, '')" },
  language: { label: 'Language', sql: "coalesce(k.language, '')" },
  browser: { label: 'Browser', sql: "coalesce(k.browser, '')" },
  os: { label: 'Operating system', sql: "coalesce(k.os, '')" },
  referrer: {
    label: 'Referrer',
    sql: "coalesce(lower(substring(k.referrer from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^@/]*@)?([^/:?#]+)')), '')",
  },
  landing: {
    label: 'Landing page',
    sql: "coalesce(split_part(split_part(k.landing_url, '?', 1), '#', 1), '')",
  },
  utm_source: {
    label: 'UTM source',
    sql: "coalesce(substring(k.landing_url from '[?&]utm_source=([^&#]*)'), '')",
  },
  utm_medium: {
    label: 'UTM medium',
    sql: "coalesce(substring(k.landing_url from '[?&]utm_medium=([^&#]*)'), '')",
  },
  utm_campaign: {
    label: 'UTM campaign',
    sql: "coalesce(substring(k.landing_url from '[?&]utm_campaign=([^&#]*)'), '')",
  },
  s1: { label: 'Sub-ID s1', sql: "coalesce(k.s1, '')" },
  s2: { label: 'Sub-ID s2', sql: "coalesce(k.s2, '')" },
  s3: { label: 'Sub-ID s3', sql: "coalesce(k.s3, '')" },
  s4: { label: 'Sub-ID s4', sql: "coalesce(k.s4, '')" },
  s5: { label: 'Sub-ID s5', sql: "coalesce(k.s5, '')" },
} as const;
export type AnalyticsDimension = keyof typeof ANALYTICS_DIMENSIONS;
export const isAnalyticsDimension = (v: string): v is AnalyticsDimension =>
  Object.hasOwn(ANALYTICS_DIMENSIONS, v);

export interface LinkScope {
  affiliateId: string;
  shortLinkId?: string | null;
  campaignId?: string | null;
  creativeId?: string | null;
  smartLinkId?: string | null;
}

/** URL-encoded UTM values come back decoded; a broken escape is shown as it is. */
function decode(v: string): string {
  try {
    return decodeURIComponent(v.replace(/\+/g, ' '));
  } catch {
    return v;
  }
}

/**
 * Clicks on one partner's link (a short link, a campaign, a creative, or all their links) over a
 * period: totals, a daily series, a breakdown with the sign-ups and buying traders each group
 * brought, and the latest clicks (for the live view). Bots are counted apart and left out of the
 * rest.
 */
export async function linkAnalytics(db: Db, scope: LinkScope, range: Range, dimension: AnalyticsDimension) {
  const zone = await reportTimeZone(db);
  const { start, end } = bounds(range, zone);
  const conds: Prisma.Sql[] = [
    Prisma.sql`k.affiliate_id = ${scope.affiliateId}`,
    Prisma.sql`k.created_at >= ${start}`,
    Prisma.sql`k.created_at < ${end}`,
  ];
  if (scope.shortLinkId) conds.push(Prisma.sql`k.short_link_id = ${scope.shortLinkId}`);
  if (scope.campaignId) conds.push(Prisma.sql`k.campaign_id = ${scope.campaignId}`);
  if (scope.creativeId) conds.push(Prisma.sql`k.creative_id = ${scope.creativeId}`);
  if (scope.smartLinkId) conds.push(Prisma.sql`k.smart_link_id = ${scope.smartLinkId}`);
  const where = Prisma.join(conds, ' AND ');
  const dim = Prisma.raw(ANALYTICS_DIMENSIONS[dimension].sql);

  // One pass over the clicks for the totals, the daily series and the breakdown: a busy partner's
  // month is a hundred thousand rows or more, read five times, then twice, before (step 5.3)
  const [rows, latest] = await Promise.all([
    db.$queryRaw<
      {
        by_day: number;
        day: Date | null;
        value: string | null;
        clicks: bigint;
        unique_clicks: bigint;
        bots: bigint;
        signups: bigint;
        buyers: bigint;
        human_signups: bigint;
        human_buyers: bigint;
      }[]
    >`
      WITH k AS MATERIALIZED (
        SELECT k.id, (k.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${zone}::text)::date AS day,
               k.is_bot, k.is_unique, ${dim} AS value
        FROM clicks k WHERE ${where}),
      tr AS (
        SELECT t.click_id, count(*) AS n, count(*) FILTER (WHERE t.first_purchase_at IS NOT NULL) AS b
        FROM traders t JOIN k ON k.id = t.click_id GROUP BY t.click_id)
      SELECT 1 - GROUPING(k.day) AS by_day, k.day, k.value,
             count(*) FILTER (WHERE NOT k.is_bot) AS clicks,
             count(*) FILTER (WHERE NOT k.is_bot AND k.is_unique) AS unique_clicks,
             count(*) FILTER (WHERE k.is_bot) AS bots,
             coalesce(sum(tr.n), 0) AS signups,
             coalesce(sum(tr.b), 0) AS buyers,
             -- the breakdown leaves bots out, signups from them too
             coalesce(sum(tr.n) FILTER (WHERE NOT k.is_bot), 0) AS human_signups,
             coalesce(sum(tr.b) FILTER (WHERE NOT k.is_bot), 0) AS human_buyers
      FROM k LEFT JOIN tr ON tr.click_id = k.id
      GROUP BY GROUPING SETS ((k.day), (k.value))`,
    db.click.findMany({
      where: {
        affiliateId: scope.affiliateId,
        ...(scope.shortLinkId && { shortLinkId: scope.shortLinkId }),
        ...(scope.campaignId && { campaignId: scope.campaignId }),
        ...(scope.creativeId && { creativeId: scope.creativeId }),
        ...(scope.smartLinkId && { smartLinkId: scope.smartLinkId }),
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        createdAt: true,
        country: true,
        device: true,
        browser: true,
        os: true,
        referrer: true,
        isBot: true,
        isUnique: true,
        s1: true,
      },
    }),
  ]);
  const series = rows
    .filter((r) => r.by_day === 1)
    .sort((a, b) => (a.day as Date).getTime() - (b.day as Date).getTime());
  const groups = rows
    .filter((r) => r.by_day === 0 && r.clicks > 0n)
    .map((r) => ({
      value: r.value ?? '',
      clicks: r.clicks,
      unique_clicks: r.unique_clicks,
      signups: r.human_signups,
      buyers: r.human_buyers,
    }))
    .sort((a, b) =>
      b.clicks === a.clicks
        ? a.value < b.value
          ? -1
          : a.value > b.value
            ? 1
            : 0
        : b.clicks > a.clicks
          ? 1
          : -1,
    )
    .slice(0, 50);
  const sum = (k: 'clicks' | 'unique_clicks' | 'bots' | 'signups' | 'buyers') =>
    series.reduce((acc, r) => acc + n(r[k]), 0);
  const isUtm = dimension.startsWith('utm_');
  return {
    totals: {
      clicks: sum('clicks'),
      uniqueClicks: sum('unique_clicks'),
      bots: sum('bots'),
      signups: sum('signups'),
      buyers: sum('buyers'),
    },
    series: series.map((r) => ({
      day: (r.day as Date).toISOString().slice(0, 10),
      clicks: n(r.clicks),
      uniqueClicks: n(r.unique_clicks),
    })),
    breakdown: {
      dimension,
      label: ANALYTICS_DIMENSIONS[dimension].label,
      rows: groups.map((g) => ({
        value: isUtm ? decode(g.value) : g.value,
        clicks: n(g.clicks),
        uniqueClicks: n(g.unique_clicks),
        signups: n(g.signups),
        buyers: n(g.buyers),
      })),
    },
    latest: latest.map(({ referrer, ...c }) => {
      let host: string | null = null;
      try {
        host = referrer ? new URL(referrer).hostname : null;
      } catch {}
      return { ...c, createdAt: c.createdAt.toISOString(), referrer: host };
    }),
  };
}

// ─── A campaign's plans (PRT-10) ─────────────────────────────────

export interface PlanAt {
  from: string | null;
  name: string;
  headline: string;
  /** Where the plan comes from: this campaign, the partner, their group, country or the default */
  level: string;
  /** False when the change only applies to traders who join from then on */
  forExisting: boolean;
}

/**
 * The plan a campaign earns under now and the changes already scheduled (up to five), as the
 * engine would pick them for a new trader on each date (COM-5, COM-6). Null when no plan applies.
 */
export async function campaignPlans(
  db: Db,
  a: { id: string; brandId: string; partnerGroupId: string | null; country: string | null },
  campaignId: string | null,
  now = new Date(),
): Promise<{ current: PlanAt | null; upcoming: PlanAt[] }> {
  const targets: Prisma.PlanAssignmentWhereInput[] = [
    { affiliateId: a.id },
    { affiliateId: null, partnerGroupId: null, campaignId: null, country: null },
  ];
  if (campaignId) targets.push({ campaignId });
  if (a.partnerGroupId) targets.push({ partnerGroupId: a.partnerGroupId });
  if (a.country) targets.push({ country: a.country.toUpperCase() });
  const assignments = await db.planAssignment.findMany({
    where: { OR: targets, plan: { brandId: a.brandId, status: 'ACTIVE' } },
    select: { effectiveFrom: true, effectiveTo: true, appliesToExisting: true },
  });
  const changes = [
    ...new Set(
      assignments
        .flatMap((x) => [x.effectiveFrom, x.effectiveTo])
        .filter((d): d is Date => !!d && d > now)
        .map((d) => d.getTime()),
    ),
  ]
    .sort((x, y) => x - y)
    .slice(0, 5)
    .map((t) => new Date(t));

  const at = async (when: Date): Promise<PlanAt | null> => {
    const r = await resolvePlan(db, a.brandId, {
      campaignId,
      affiliateId: a.id,
      partnerGroupId: a.partnerGroupId,
      country: a.country,
      at: when,
      acquiredAt: when,
    });
    if (!r) return null;
    const existing = await db.planAssignment.findUnique({
      where: { id: r.assignmentId },
      select: { appliesToExisting: true },
    });
    return {
      from: null,
      name: r.plan.name,
      headline: planHeadline(r.plan),
      level: r.level,
      forExisting: existing?.appliesToExisting ?? false,
    };
  };
  const current = await at(now);
  const upcoming: PlanAt[] = [];
  let last = current ? `${current.name}|${current.headline}` : '';
  for (const d of changes) {
    const p = await at(d);
    const key = p ? `${p.name}|${p.headline}` : '';
    if (p && key !== last) upcoming.push({ ...p, from: d.toISOString() });
    last = key;
  }
  return { current, upcoming };
}

// ─── Partners' own tracking domains (BEY-9) ──────────────────────

/** Hosts a partner may not claim: the brand's own sites and this app. */
export async function reservedHosts(db: Db, brandId: string): Promise<string[]> {
  const b = await db.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { domain: true, trackingDomain: true, landingUrl: true, allowedRedirectHosts: true },
  });
  const hosts = [b.domain, b.trackingDomain, ...b.allowedRedirectHosts];
  for (const u of [b.landingUrl, process.env.BETTER_AUTH_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    try {
      if (u) hosts.push(new URL(u).hostname);
    } catch {}
  }
  return hosts.filter((h): h is string => !!h).map((h) => h.toLowerCase().replace(/^\*\./, ''));
}

export const PARTNER_DOMAIN_LIMIT = 1;

export async function addPartnerDomain(
  db: Db,
  a: { id: string; brandId: string },
  input: string,
): Promise<{ id: string } | { error: string; status: number }> {
  const brand = await db.brand.findUniqueOrThrow({
    where: { id: a.brandId },
    select: { partnerDomainsEnabled: true },
  });
  if (!brand.partnerDomainsEnabled) return { error: 'Own domains are not available', status: 403 };
  const parsed = parseDomain(input);
  if ('error' in parsed) return { error: parsed.error, status: 400 };
  const { domain } = parsed;
  // Neither one of our sites (or a name under it) nor a parent of one
  if (
    (await reservedHosts(db, a.brandId)).some(
      (h) => isSameOrSubdomain(domain, h) || isSameOrSubdomain(h, domain),
    )
  )
    return { error: 'That domain belongs to the programme', status: 400 };
  if ((await db.partnerDomain.count({ where: { affiliateId: a.id } })) >= PARTNER_DOMAIN_LIMIT)
    return { error: 'Remove your current domain first', status: 409 };
  if (await db.partnerDomain.findUnique({ where: { domain }, select: { id: true } }))
    return { error: 'That domain is already in use', status: 409 };
  const row = await db.partnerDomain.create({
    data: { brandId: a.brandId, affiliateId: a.id, domain, verifyToken: randomBytes(16).toString('hex') },
    select: { id: true },
  });
  return row;
}

/** The address a partner's links use: their own active domain, else the brand's tracker. */
export async function partnerTrackerUrl(db: Db, affiliateId: string, brandTrackerUrl: string) {
  const own = await db.partnerDomain.findFirst({
    where: { affiliateId, status: 'ACTIVE' },
    select: { domain: true },
  });
  return own ? `https://${own.domain}` : brandTrackerUrl;
}
