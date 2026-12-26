/**
 * Partner links (SPEC PRT-4): the default link, the link builder's checks, short links, direct
 * links, and per-campaign and per-sub-ID results. Used by the portal's Links page and the
 * admin partner page.
 */
import { randomInt } from 'node:crypto';
import { Prisma, type PrismaClient } from '@fb/db';
import { connectorHandoff, findPlatform } from '@fb/platforms';
import { UTM_PARAMS } from '@fb/shared/marketing';
import { localDay } from '@fb/shared/time-zone';
import { isAllowedRedirect, isCampaignKey, isSmartLinkCode, LINK_PARAMS } from '@fb/shared/tracking';
import { reportTimeZone } from '@fb/stats';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';

type Db = PrismaClient;
export const MAX_SHORT_LINKS = 200;
const SUB_IDS = LINK_PARAMS.subIds;
type SubIdKey = (typeof SUB_IDS)[number];

/** Where links point: the tracker's public address and the pages a link may land on. */
export async function linkSettings(db: Db, brandId = brandNow()) {
  const brand = await db.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { landingUrl: true, allowedRedirectHosts: true, trackingDomain: true, referralParam: true },
  });
  const trackerUrl = (
    brand.trackingDomain
      ? `https://${brand.trackingDomain}`
      : process.env.TRACKER_URL || process.env.NEXT_PUBLIC_TRACKER_URL || 'http://localhost:3200'
  ).replace(/\/$/, '');
  const landingUrl =
    brand.landingUrl || process.env.TRACKER_DEFAULT_LANDING_URL || `${trackerUrl}/_dev/landing`;
  const connectors = await db.connector.findMany({
    where: { brandId, status: { not: 'DISABLED' } },
    select: { platform: true, settings: true },
  });
  const registrationHosts = connectors.flatMap((c) => {
    const adapter = findPlatform(c.platform);
    if (!adapter) return [];
    try {
      return connectorHandoff(adapter, c.settings).hosts;
    } catch {
      return [];
    }
  });
  let landingHost = '';
  try {
    landingHost = new URL(landingUrl).hostname;
  } catch {}
  return {
    trackerUrl,
    landingUrl,
    /** The parameter that carries the partner code in direct links (BEY-2) */
    refParam: brand.referralParam,
    /** Hosts a link's landing page (`url=`) may be on; the same list the tracker uses */
    allowedHosts: [
      ...new Set([landingHost, ...brand.allowedRedirectHosts, ...registrationHosts].filter(Boolean)),
    ],
  };
}

export const linkParams = z.object({
  campaign: z
    .string()
    .trim()
    .toLowerCase()
    .max(64)
    .refine((v) => !v || isCampaignKey(v), 'Campaign: use letters, digits, - and _ (up to 64)')
    .optional(),
  s1: z.string().trim().max(255).optional(),
  s2: z.string().trim().max(255).optional(),
  s3: z.string().trim().max(255).optional(),
  s4: z.string().trim().max(255).optional(),
  s5: z.string().trim().max(255).optional(),
  /** Landing page; must be on an allowed host */
  url: z.string().trim().max(2048).optional(),
  /** A smart link's code (TRK-11): it chooses the landing page */
  sl: z
    .string()
    .trim()
    .refine((v) => !v || isSmartLinkCode(v), 'Choose a smart link from the list')
    .optional(),
  /** UTM values (BEY-8): passed on to the landing page as they are */
  utm_source: z.string().trim().max(255).optional(),
  utm_medium: z.string().trim().max(255).optional(),
  utm_campaign: z.string().trim().max(255).optional(),
  utm_term: z.string().trim().max(255).optional(),
  utm_content: z.string().trim().max(255).optional(),
});
export type LinkParams = z.infer<typeof linkParams>;

/** Problems with a landing page, or null. */
export function landingError(url: string | undefined, allowedHosts: string[]): string | null {
  if (!url) return null;
  if (!isAllowedRedirect(url, allowedHosts))
    return `The landing page must be on ${allowedHosts.join(', ') || 'the brand’s website'}`;
  return null;
}

function setParams(u: URL, p: LinkParams) {
  if (p.campaign) u.searchParams.set(LINK_PARAMS.campaign, p.campaign);
  for (const k of SUB_IDS) if (p[k]) u.searchParams.set(k, p[k] as string);
  for (const k of UTM_PARAMS) if (p[k]) u.searchParams.set(k, p[k] as string);
}

/** A tracking link: <tracker>/r/<code>?c=…&s1=…&url=… */
export function trackingLink(trackerUrl: string, code: string, p: LinkParams = {}): string {
  const u = new URL(`${trackerUrl}/r/${encodeURIComponent(code)}`);
  setParams(u, p);
  if (p.url) u.searchParams.set(LINK_PARAMS.deepLink, p.url);
  if (p.sl) u.searchParams.set(LINK_PARAMS.smartLink, p.sl);
  return u.toString();
}

/**
 * A direct link: straight to the website with the partner code, no redirect. It tracks only on
 * pages that load the site script (which then records the click).
 */
export function directLink(
  site: { landingUrl: string; refParam: string },
  code: string,
  p: LinkParams = {},
): string {
  const u = new URL(p.url || site.landingUrl);
  u.searchParams.set(site.refParam, code);
  setParams(u, p);
  return u.toString();
}

export function shortLinkUrl(trackerUrl: string, code: string) {
  return `${trackerUrl}/s/${code}`;
}

const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newShortCode(length = 7): string {
  let s = '';
  for (let i = 0; i < length; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

/**
 * Creates a short link for a partner. The campaign is created if it is new (as the tracker does
 * for a new `c=` key). Returns an error message for bad input.
 */
export async function createShortLink(
  db: Db,
  affiliateId: string,
  input: LinkParams & { name?: string },
): Promise<{ error: string } | { id: string; code: string }> {
  const settings = await linkSettings(db);
  const bad = landingError(input.url, settings.allowedHosts);
  if (bad) return { error: bad };
  if (
    input.sl &&
    !(await db.smartLink.findFirst({
      where: { code: input.sl, isActive: true, OR: [{ affiliateId: null }, { affiliateId }] },
      select: { id: true },
    }))
  )
    return { error: 'That smart link was not found' };
  if ((await db.shortLink.count({ where: { affiliateId } })) >= MAX_SHORT_LINKS)
    return { error: `At most ${MAX_SHORT_LINKS} short links` };
  const campaign = input.campaign
    ? await db.campaign.upsert({
        where: { affiliateId_key: { affiliateId, key: input.campaign } },
        create: { affiliateId, key: input.campaign, name: input.campaign },
        update: {},
        select: { id: true },
      })
    : null;
  const params: Record<string, string> = {};
  for (const k of [...SUB_IDS, 'url', 'sl', ...UTM_PARAMS] as const)
    if (input[k]) params[k] = input[k] as string;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newShortCode();
    try {
      const link = await db.shortLink.create({
        data: {
          affiliateId,
          code,
          name: input.name?.trim() || null,
          campaignId: campaign?.id ?? null,
          params,
        },
        select: { id: true, code: true },
      });
      return link;
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
    }
  }
  return { error: 'Could not make a unique short link; try again' };
}

// ─── Results per campaign, short link and sub-ID ─────────────────────

/**
 * Clicks, sign-ups (attributed traders), customers (bought at least once) and commission per
 * campaign and per short link, and the top values of one sub-ID, for one partner and period.
 * Traders count where their click was; commissions follow their trader.
 *
 * On a full database (step 5.3) the clicks per campaign and per s1 come from the daily report
 * totals, by calendar day in the reports' time zone, as the dashboard's figures do; short links
 * from an index of their clicks only; s2–s5 still from the clicks themselves. Traders and their
 * commission are added up in the database, not loaded one by one.
 */
export async function linkResults(
  db: Db,
  affiliateId: string,
  opts: { from?: Date; to?: Date; subId?: SubIdKey } = {},
) {
  const zone = opts.from || opts.to ? await reportTimeZone(db) : 'UTC';
  const sub = opts.subId ?? 's1';
  const subCol = Prisma.raw(`k.${sub}`);
  const dayFrom = opts.from ? localDay(opts.from, zone) : null;
  const dayTo = opts.to ? localDay(opts.to, zone) : null;
  const days = Prisma.sql`${dayFrom ? Prisma.sql`AND d.day >= ${dayFrom}::date` : Prisma.empty}
    ${dayTo ? Prisma.sql`AND d.day < ${dayTo}::date` : Prisma.empty}`;
  const clickTime = Prisma.sql`${opts.from ? Prisma.sql`AND k.created_at >= ${opts.from}` : Prisma.empty}
    ${opts.to ? Prisma.sql`AND k.created_at < ${opts.to}` : Prisma.empty}`;

  const [campaigns, shortLinks] = await Promise.all([
    db.campaign.findMany({
      where: { affiliateId },
      select: { id: true, key: true, name: true, status: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    }),
    db.shortLink.findMany({
      where: { affiliateId },
      select: {
        id: true,
        code: true,
        name: true,
        params: true,
        isActive: true,
        createdAt: true,
        campaign: { select: { id: true, key: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  const shortIds = shortLinks.map((l) => l.id);
  type Count = { key: string | null; n: bigint };
  type Joined = { kind: string; key: string | null; signups: bigint; customers: bigint; cents: bigint };
  const [clicksByCampaign, clicksByShort, clicksBySub, joined] = await Promise.all([
    db.$queryRaw<Count[]>`
      SELECT d.campaign_id AS key, SUM(d.clicks)::bigint AS n FROM daily_stats d
      WHERE d.affiliate_id = ${affiliateId} ${days} GROUP BY 1`,
    shortIds.length
      ? db.$queryRaw<Count[]>`
          SELECT k.short_link_id AS key, COUNT(*)::bigint AS n FROM clicks k
          WHERE k.short_link_id = ANY(${shortIds}::text[]) AND NOT k.is_bot ${clickTime} GROUP BY 1`
      : Promise.resolve([] as Count[]),
    sub === 's1'
      ? db.$queryRaw<Count[]>`
          SELECT d.s1 AS key, SUM(d.clicks)::bigint AS n FROM daily_stats d
          WHERE d.affiliate_id = ${affiliateId} AND d.s1 <> '' ${days}
          GROUP BY 1 HAVING SUM(d.clicks) > 0 ORDER BY 2 DESC LIMIT 50`
      : db.$queryRaw<Count[]>`
          SELECT ${subCol} AS key, COUNT(*)::bigint AS n FROM clicks k
          WHERE k.affiliate_id = ${affiliateId} AND NOT k.is_bot AND ${subCol} IS NOT NULL ${clickTime}
          GROUP BY 1 ORDER BY 2 DESC LIMIT 50`,
    // Each trader once, with their click's campaign, short link and sub-ID, and their commission
    db.$queryRaw<Joined[]>`
      WITH t AS (
        SELECT t.id, t.first_purchase_at, k.campaign_id, k.short_link_id, ${subCol} AS sub,
               (SELECT COALESCE(SUM(c.amount_cents - c.reversed_cents), 0) FROM commissions c
                 WHERE c.trader_id = t.id AND c.affiliate_id = ${affiliateId}
                   AND c.status NOT IN ('REJECTED', 'CANCELLED', 'REVERSED')) AS cents
        FROM traders t JOIN clicks k ON k.id = t.click_id
        WHERE t.affiliate_id = ${affiliateId}
          ${opts.from ? Prisma.sql`AND t.signed_up_at >= ${opts.from}` : Prisma.empty}
          ${opts.to ? Prisma.sql`AND t.signed_up_at < ${opts.to}` : Prisma.empty})
      SELECT CASE WHEN GROUPING(campaign_id) = 0 THEN 'campaign'
                  WHEN GROUPING(short_link_id) = 0 THEN 'short' ELSE 'sub' END AS kind,
             COALESCE(campaign_id, short_link_id, sub) AS key,
             COUNT(*)::bigint AS signups,
             COUNT(*) FILTER (WHERE first_purchase_at IS NOT NULL)::bigint AS customers,
             SUM(cents)::bigint AS cents
      FROM t GROUP BY GROUPING SETS ((campaign_id), (short_link_id), (sub))`,
  ]);
  type Totals = { clicks: number; signups: number; customers: number; commissionCents: number };
  const empty = (): Totals => ({ clicks: 0, signups: 0, customers: 0, commissionCents: 0 });
  const byCampaign = new Map<string, Totals>();
  const byShort = new Map<string, Totals>();
  const bySub = new Map<string, Totals>();
  for (const r of clicksByCampaign) {
    const k = r.key ?? '';
    const n = Number(r.n);
    if (n) byCampaign.set(k, { ...(byCampaign.get(k) ?? empty()), clicks: n });
  }
  for (const r of clicksByShort) if (r.key) byShort.set(r.key, { ...empty(), clicks: Number(r.n) });
  for (const r of clicksBySub) if (r.key) bySub.set(r.key, { ...empty(), clicks: Number(r.n) });
  const into = { campaign: byCampaign, short: byShort, sub: bySub } as const;
  for (const r of joined) {
    const m = into[r.kind as keyof typeof into];
    // A trader whose click had no campaign counts under "No campaign"; no short link or sub-ID: nowhere
    const key = r.key ?? (r.kind === 'campaign' ? '' : null);
    if (!m || key === null) continue;
    m.set(key, {
      ...(m.get(key) ?? empty()),
      signups: Number(r.signups),
      customers: Number(r.customers),
      commissionCents: Number(r.cents ?? 0),
    });
  }

  return {
    campaigns: [
      ...campaigns.map((c) => ({ ...c, ...(byCampaign.get(c.id) ?? empty()) })),
      ...(byCampaign.has('')
        ? [
            {
              id: null,
              key: null,
              name: 'No campaign',
              status: null,
              createdAt: null,
              ...(byCampaign.get('') ?? empty()),
            },
          ]
        : []),
    ],
    shortLinks: shortLinks.map((s) => ({ ...s, ...(byShort.get(s.id) ?? empty()) })),
    subIds: {
      key: sub,
      rows: [...bySub.entries()]
        .map(([value, t]) => ({ value, ...t }))
        .sort((a, b) => b.clicks - a.clicks || b.signups - a.signups)
        .slice(0, 50),
    },
  };
}

export const SUB_ID_KEYS = SUB_IDS;
