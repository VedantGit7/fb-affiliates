/**
 * The tracker (SPEC TRK-1..8, 11, 12): partners' tracking links (/r/<code>), smart links
 * (/r/<code>?sl=…), short links (/s/<code>), the pixel that counts banner views (/i/<code>),
 * traders' refer-a-friend links (/f/<code>, RAF-1),
 * direct-link clicks from the site script (POST /c), offer links of network mode (/o/<offer>/<code>,
 * NET-2), the site script (/t.js) and a health check. createApp() takes its dependencies so tests can call app.request().
 */

import { createHash, randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID, hitRateLimit, type PrismaClient } from '@fb/db';
import {
  connectorHandoff,
  decorateRegistrationUrl,
  findPlatform,
  type MacroValues,
  type RegistrationHandoff,
} from '@fb/platforms';
import { normaliseCountry } from '@fb/shared/countries';
import { FRIEND_COOKIE, FRIEND_PARAM, friendKeyContext, signFriendLink } from '@fb/shared/friend-tokens';
import { cleanFriendCode, friendSettings, isFriendCode } from '@fb/shared/friends';
import { UTM_PARAMS } from '@fb/shared/marketing';
import {
  capFull,
  countryAllowed,
  landingProblem,
  needsAccess,
  offerLink,
  pickLanding,
  readStatuses,
} from '@fb/shared/offers';
import { decryptSecret } from '@fb/shared/secret-box';
import { withSecurityHeaders } from '@fb/shared/security-headers';
import { preferredLanguage, routeVisitor } from '@fb/shared/smart-links';
import { dayStart, localDay, zonedNow } from '@fb/shared/time-zone';
import {
  CLICK_COOKIE,
  CLICK_ID_PARAM,
  isAllowedRedirect,
  isCampaignKey,
  isSmartLinkCode,
  LINK_PARAMS,
  REFERRAL_CODE_PARAM,
  REFERRAL_COOKIE,
  readSubIds,
} from '@fb/shared/tracking';
import { httpTelemetry, logger } from '@fb/telemetry';
import type { HttpBindings } from '@hono/node-server';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { routePath } from 'hono/route';
import { botReason, isPrefetch } from './bots';
import type { TrackerConfig } from './config';
import { devLandingPage } from './dev-landing';
import { ImpressionCounter, PIXEL, ViewLimiter } from './impressions';
import { clientIp, hashIp, ipPrefix, ipRateKey } from './ip';
import { siteScript } from './site-script';
import { parseUserAgent } from './ua';

const log = logger('tracker');

export interface TrackerDeps {
  prisma: PrismaClient;
  config: TrackerConfig;
  now?: () => Date;
  /** How long brand settings are cached (default 60 s). */
  brandTtlMs?: number;
  /** Adds up banner views; the server writes it every few seconds. */
  impressions?: ImpressionCounter;
}

interface BrandTracking {
  id: string;
  landingUrl: string;
  allowedHosts: string[];
  windowDays: number;
  firstClick: boolean;
  duplicateMinutes: number;
  /** The partner-code parameter on the landing page (BEY-2), and names used before */
  refParam: string;
  oldRefParams: string[];
  /** Banner views are counted per day in this zone (SET-1) */
  timeZone: string;
  /** Registration hand-offs of the brand's platform connectors (Track360's URL patterns). */
  handoffs: RegistrationHandoff[];
  /** Refer a friend (RAF-1); null while it is off */
  friends: { landingUrl: string | null; linkDays: number; key: string } | null;
}

/** Partners can create campaigns just by using a new `c=` key, up to this many each. */
export const MAX_CAMPAIGNS_PER_AFFILIATE = 500;

const OWN_PARAMS = new Set<string>([
  LINK_PARAMS.campaign,
  LINK_PARAMS.creative,
  LINK_PARAMS.deepLink,
  LINK_PARAMS.smartLink,
  LINK_PARAMS.banner,
  ...LINK_PARAMS.subIds,
  CLICK_ID_PARAM,
  REFERRAL_CODE_PARAM,
  FRIEND_PARAM,
]);

type Env = { Bindings: Partial<HttpBindings> };

export function createApp(deps: TrackerDeps) {
  const { prisma, config } = deps;
  const now = deps.now ?? (() => new Date());
  const ttl = deps.brandTtlMs ?? 60_000;
  const brands = new Map<string, { at: number; value: BrandTracking }>();

  let hosts: {
    at: number;
    list: { id: string; trackingDomain: string | null; domain: string | null }[];
  } | null = null;
  /**
   * The brand of the address the request came to (ROL-4): a brand's tracking domain or portal
   * address, else the first brand.
   */
  async function hostBrand(c: Context<Env>): Promise<string> {
    if (!hosts || Date.now() - hosts.at > ttl) {
      const list = await prisma.brand
        .findMany({ select: { id: true, trackingDomain: true, domain: true }, orderBy: { createdAt: 'asc' } })
        // The database is away: the last list read still says which brand a host is (step 5.3)
        .catch((err) => {
          if (!hosts) throw err;
          return hosts.list;
        });
      hosts = { at: Date.now(), list };
    }
    const h = (c.req.header('host') ?? '').toLowerCase().replace(/:.*$/, '');
    const bare = (d: string | null) =>
      (d ?? '')
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/[:/].*$/, '');
    return (
      hosts.list.find((b) => h && (bare(b.trackingDomain) === h || bare(b.domain) === h))?.id ??
      hosts.list[0]?.id ??
      DEFAULT_BRAND_ID
    );
  }

  async function brand(id: string): Promise<BrandTracking> {
    const hit = brands.get(id);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    try {
      return await readBrand(id);
    } catch (err) {
      // The database is away: the settings last read are better than none (step 5.3)
      if (hit) return hit.value;
      throw err;
    }
  }
  async function readBrand(id: string): Promise<BrandTracking> {
    const b = await prisma.brand.findUniqueOrThrow({ where: { id } });
    const landingUrl = b.landingUrl || config.defaultLandingUrl;
    const handoffs = await platformHandoffs(b.id);
    const value: BrandTracking = {
      id: b.id,
      landingUrl,
      // Registration pages are always allowed as deep links
      allowedHosts: [
        new URL(landingUrl).hostname,
        ...b.allowedRedirectHosts,
        ...handoffs.flatMap((h) => h.hosts),
      ],
      windowDays: b.attributionWindowDays,
      firstClick: b.attributionModel === 'FIRST_CLICK',
      duplicateMinutes: b.duplicateClickMinutes,
      refParam: b.referralParam,
      oldRefParams: b.oldReferralParams,
      timeZone: b.timeZone,
      handoffs,
      friends: await friendLinks(b.id),
    };
    brands.set(id, { at: Date.now(), value });
    return value;
  }

  /** What refer-a-friend links need. The key is made when staff switch the programme on. */
  async function friendLinks(brandId: string): Promise<BrandTracking['friends']> {
    const p = await prisma.friendProgram.findUnique({
      where: { brandId },
      select: { enabled: true, settings: true, linkKeyEnc: true },
    });
    if (!p?.enabled || !p.linkKeyEnc) return null;
    try {
      const { landingUrl, linkDays } = friendSettings(p.settings);
      return { landingUrl, linkDays, key: decryptSecret(p.linkKeyEnc, friendKeyContext(brandId, 'link')) };
    } catch (err) {
      log.error('the key of the refer-a-friend links cannot be read (DATA_ENCRYPTION_KEYS)', err);
      return null;
    }
  }

  /** Each connector's hand-off; a disabled connector, unknown platform or bad setting is skipped. */
  async function platformHandoffs(brandId: string): Promise<RegistrationHandoff[]> {
    const connectors = await prisma.connector.findMany({
      where: { brandId, status: { not: 'DISABLED' } },
      select: { id: true, platform: true, settings: true },
      orderBy: { createdAt: 'asc' },
    });
    const out: RegistrationHandoff[] = [];
    for (const conn of connectors) {
      const adapter = findPlatform(conn.platform);
      if (!adapter) {
        log.warn(`connector ${conn.id}: unknown platform "${conn.platform}"`);
        continue;
      }
      try {
        const h = connectorHandoff(adapter, conn.settings);
        if (h.hosts.length) out.push(h);
      } catch (err) {
        log.warn(`connector ${conn.id}: invalid registration settings`, err);
      }
    }
    return out;
  }

  /**
   * The click on the landing URL: a platform registration page gets that platform's parameters
   * (template macros); any other page gets our own fbp_cid and the brand's partner-code parameter
   * (fbp_ref unless staff chose another name).
   */
  function withClick(landing: URL, b: BrandTracking, values: MacroValues): string {
    for (const h of b.handoffs) {
      const decorated = decorateRegistrationUrl(landing, h, values);
      if (decorated) return decorated.toString();
    }
    if (values.click_id) landing.searchParams.set(CLICK_ID_PARAM, values.click_id);
    if (values.ref) landing.searchParams.set(b.refParam, values.ref);
    if (values.friend) landing.searchParams.set(FRIEND_PARAM, values.friend);
    return landing.toString();
  }

  async function campaignId(affiliateId: string, key: string): Promise<string | null> {
    const where = { affiliateId_key: { affiliateId, key } };
    const found = await prisma.campaign.findUnique({ where, select: { id: true } });
    if (found) return found.id;
    if ((await prisma.campaign.count({ where: { affiliateId } })) >= MAX_CAMPAIGNS_PER_AFFILIATE) return null;
    const made = await prisma.campaign.upsert({
      where,
      create: { affiliateId, key, name: key },
      update: {},
      select: { id: true },
    });
    return made.id;
  }

  /** Under first-click: the visitor's earlier click, if it still counts. */
  async function earlierClick(id: string | null | undefined, b: BrandTracking) {
    if (!id || id.length > 64) return null;
    const click = await prisma.click.findUnique({
      where: { id },
      select: {
        id: true,
        createdAt: true,
        isBot: true,
        brandId: true,
        affiliate: { select: { referralCode: true } },
      },
    });
    if (!click || click.isBot || click.brandId !== b.id) return null;
    if (now().getTime() - click.createdAt.getTime() > b.windowDays * 86_400_000) return null;
    return { id: click.id, referralCode: click.affiliate.referralCode };
  }

  function redirect(c: Context<Env>, to: string) {
    c.header('Cache-Control', 'no-store, private');
    c.header('X-Robots-Tag', 'noindex, nofollow');
    return c.redirect(to, 302);
  }

  /** SEC-6: true when this visitor's IP recorded too many clicks in the last minute. */
  async function overClickLimit(c: Context<Env>): Promise<boolean> {
    if (!config.clicksPerMinute) return false;
    const ip = clientIp(c.req.raw.headers, c.env?.incoming?.socket?.remoteAddress, config.clientIp);
    const r = await hitRateLimit(prisma, 'click', ipRateKey(ip), {
      max: config.clicksPerMinute,
      windowSeconds: 60,
    });
    return !r.allowed;
  }

  const app = new Hono<Env>();
  app.use(httpTelemetry<Context<Env>>((c) => routePath(c, -1)));
  // nosniff and no framing on every answer (step 5.2)
  app.use(async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });

  app.get('/health', async (c) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      // "tracker" tells the check of partners' own domains that a domain reaches us (@fb/ops)
      return c.json({ ok: true, service: 'tracker' });
    } catch {
      return c.json({ ok: false }, 503);
    }
  });

  app.get('/t.js', async (c) => {
    const b = await brand(await hostBrand(c));
    c.header('Content-Type', 'text/javascript; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=3600');
    return c.body(
      siteScript({
        windowDays: b.windowDays,
        rules: b.handoffs,
        refParams: [b.refParam, ...b.oldRefParams],
        friendDays: b.friends?.linkDays,
      }),
    );
  });

  /** What a request tells about the visitor. */
  function visitorOf(c: Context<Env>) {
    const userAgent = (c.req.header('user-agent') ?? '').slice(0, 512);
    const ip = clientIp(c.req.raw.headers, c.env?.incoming?.socket?.remoteAddress, config.clientIp);
    return {
      userAgent,
      ip,
      ipHash: ip ? hashIp(ip, config.ipHashSecret) : null,
      bot: botReason({ userAgent, ip, dataCentreRanges: config.dataCentreRanges }),
      ua: parseUserAgent(userAgent),
      // Known ISO codes only: CDNs send XX (unknown), T1 (Tor) and similar for no country
      country: normaliseCountry(c.req.header(config.countryHeader)),
      language: preferredLanguage(c.req.header('accept-language')),
    };
  }

  interface SmartRoute {
    smartLinkId: string;
    targetId: string | null;
    /** The page chosen; null when no rule gave one (the link's usual page is used) */
    url: string | null;
  }

  /**
   * The page a smart link chooses for this visitor (TRK-11). The link must be the programme's or
   * this partner's own, and on. The split is by a hash of the visitor and the rule, so the same
   * visitor sees the same page each time without a cookie.
   */
  async function smartRoute(
    c: Context<Env>,
    affiliateId: string,
    b: BrandTracking,
    query: URLSearchParams,
  ): Promise<SmartRoute | null> {
    const code = query.get(LINK_PARAMS.smartLink);
    if (!code || !isSmartLinkCode(code)) return null;
    const link = await prisma.smartLink.findFirst({
      where: { code, brandId: b.id, isActive: true, OR: [{ affiliateId: null }, { affiliateId }] },
      select: {
        id: true,
        rules: {
          orderBy: { position: 'asc' },
          include: {
            targets: {
              orderBy: { position: 'asc' },
              include: { landingPage: { select: { url: true, isActive: true } } },
            },
          },
        },
      },
    });
    if (!link) return null;
    const v = visitorOf(c);
    const visitor = v.ipHash ? `${v.ipHash}:${v.userAgent}` : randomUUID();
    type Target = (typeof link.rules)[number]['targets'][number];
    const page = (t: Target) => (t.landingPageId ? t.landingPage?.url : t.url) ?? b.landingUrl;
    const hit = routeVisitor(
      link.rules,
      { country: v.country, device: v.ua.device, language: v.language },
      (ruleId) => createHash('sha256').update(`${ruleId}:${visitor}`).digest().readUIntBE(0, 6) / 2 ** 48,
      (t) => (!t.landingPageId || !!t.landingPage?.isActive) && isAllowedRedirect(page(t), b.allowedHosts),
    );
    return { smartLinkId: link.id, targetId: hit?.target.id ?? null, url: hit ? page(hit.target) : null };
  }

  interface ClickInput {
    affiliate: { id: string; referralCode: string };
    b: BrandTracking;
    query: URLSearchParams;
    landing: URL;
    referrer: string | null;
    /** The visitor's existing click ID (tracker cookie, or the site's cookie for direct links) */
    earlierId: string | null | undefined;
    shortLinkId?: string | null;
    smart?: SmartRoute | null;
    /** A click on an offer link (network mode) */
    offerId?: string | null;
  }

  /**
   * Records one click and applies the attribution model (TRK-5). Returns the click ID to hand on
   * (null for a bot) and the macro values for the landing page.
   */
  async function recordClick(c: Context<Env>, input: ClickInput) {
    const { affiliate, b, query, landing } = input;
    const { userAgent, ip, ipHash, bot, ua, country, language } = visitorOf(c);

    const key = query.get(LINK_PARAMS.campaign)?.trim().toLowerCase();
    const campaign = key && isCampaignKey(key) && !bot ? await campaignId(affiliate.id, key) : null;
    const cr = query.get(LINK_PARAMS.creative);
    const creative =
      cr && /^[A-Za-z0-9_-]{1,64}$/.test(cr)
        ? await prisma.creative.findFirst({ where: { id: cr, brandId: b.id }, select: { id: true } })
        : null;

    // Repeat click from the same visitor on the same link within the window (TRK-8)
    const at = now();
    const repeat =
      ipHash && b.duplicateMinutes > 0
        ? await prisma.click.count({
            where: {
              affiliateId: affiliate.id,
              ipHash,
              campaignId: campaign,
              createdAt: { gte: new Date(at.getTime() - b.duplicateMinutes * 60_000) },
            },
          })
        : 0;

    const click = await prisma.click.create({
      data: {
        brandId: b.id,
        affiliateId: affiliate.id,
        campaignId: campaign,
        creativeId: creative?.id ?? null,
        shortLinkId: input.shortLinkId ?? null,
        offerId: input.offerId ?? null,
        smartLinkId: input.smart?.smartLinkId ?? null,
        smartTargetId: input.smart?.targetId ?? null,
        fromBanner: !!creative && query.get(LINK_PARAMS.banner) === '1',
        ...readSubIds(query),
        ipHash,
        ipPrefix: ip ? ipPrefix(ip) : null,
        country,
        language,
        device: bot ? 'bot' : ua.device,
        os: ua.os,
        browser: ua.browser,
        userAgent: userAgent || null,
        referrer: input.referrer?.slice(0, 2048) || null,
        landingUrl: landing.toString().slice(0, 2048),
        isUnique: repeat === 0,
        isBot: !!bot,
        botReason: bot,
        metadata: key && !campaign && !bot ? { campaignKey: key.slice(0, 64) } : {},
        createdAt: at,
      },
      select: { id: true },
    });

    // Bots: recorded, but no click ID and no cookies. The partner code still passes, so a
    // person wrongly flagged can be attributed by referral code.
    const values: MacroValues = {
      ref: affiliate.referralCode,
      campaign: key && isCampaignKey(key) ? key : null,
      creative: creative?.id,
      ...readSubIds(query),
    };
    if (bot) return { clickId: null, referralCode: affiliate.referralCode, macros: values };

    // Attribution model (TRK-5): last click takes over; first click keeps a still-valid earlier one
    const kept = b.firstClick ? await earlierClick(input.earlierId, b) : null;
    const clickId = kept?.id ?? click.id;
    const referralCode = kept?.referralCode ?? affiliate.referralCode;
    // A kept earlier click carries its own campaign and sub-IDs, so this click's are not passed on
    const macros: MacroValues = kept
      ? { click_id: clickId, ref: referralCode }
      : { ...values, click_id: clickId };
    return { clickId, referralCode, macros };
  }

  /** A partner by code, if their links track (active accounts only). */
  async function trackingAffiliate(code: string) {
    const a = await prisma.affiliate.findUnique({
      where: { referralCode: code },
      select: { id: true, brandId: true, referralCode: true, status: true },
    });
    return a;
  }

  /**
   * The landing page for a link: the smart link's choice, else the deep link if allowed, else the
   * website; plus pass-through parameters.
   */
  function landingFor(b: BrandTracking, query: URLSearchParams, smart?: SmartRoute | null): URL {
    // Deep link (TRK-2): only to the landing host or an allowed host, never an open redirect
    const deepLink = query.get(LINK_PARAMS.deepLink);
    const landing = new URL(
      smart?.url ?? (deepLink && isAllowedRedirect(deepLink, b.allowedHosts) ? deepLink : b.landingUrl),
    );
    // Other parameters (utm_* and the like) pass through to the landing page
    for (const [k, v] of query)
      if (
        !OWN_PARAMS.has(k) &&
        k !== b.refParam &&
        !b.oldRefParams.includes(k) &&
        !landing.searchParams.has(k)
      )
        landing.searchParams.set(k, v);
    return landing;
  }

  /** A tracking link: record the click, set the cookies and send the visitor on. */
  async function followLink(
    c: Context<Env>,
    code: string,
    query: URLSearchParams,
    shortLinkId: string | null,
    /** On a partner's own domain the cookies are for that host only */
    hostOnly = false,
  ) {
    const affiliate = await trackingAffiliate(code);
    const b = await brand(affiliate?.brandId ?? (await hostBrand(c)));
    if (!affiliate || affiliate.status !== 'ACTIVE') return redirect(c, landingFor(b, query).toString());
    const smart = await smartRoute(c, affiliate.id, b, query);
    const landing = landingFor(b, query, smart);

    // A browser prefetch is not a visit. Failing it makes the browser fetch for real on click.
    if (isPrefetch(c.req.method, c.req.raw.headers)) {
      if (c.req.method === 'HEAD') return redirect(c, landing.toString());
      c.header('Cache-Control', 'no-store');
      return c.body(null, 503);
    }

    // Over the click limit: the visitor still lands (with the partner code), nothing is recorded
    if (await overClickLimit(c)) return redirect(c, withClick(landing, b, { ref: affiliate.referralCode }));

    const r = await recordClick(c, {
      affiliate,
      b,
      query,
      landing,
      referrer: c.req.header('referer') ?? null,
      earlierId: getCookie(c, CLICK_COOKIE),
      shortLinkId,
      smart,
    });
    if (r.clickId) {
      const cookie = {
        path: '/',
        maxAge: b.windowDays * 86_400,
        sameSite: 'Lax' as const,
        secure: config.production,
        httpOnly: false, // the site script on the cookie domain reads them
        ...(config.cookieDomain && !hostOnly ? { domain: config.cookieDomain } : {}),
      };
      setCookie(c, CLICK_COOKIE, r.clickId, cookie);
      setCookie(c, REFERRAL_COOKIE, r.referralCode, cookie);
    }
    return redirect(c, withClick(landing, b, r.macros));
  }

  // ─── Partners' own tracking domains (BEY-9) ───────────────────────
  const domains = new Map<string, { at: number; value: { referralCode: string } | null }>();
  /** The active partner domain this request came in on, if any (cached like brand settings). */
  async function partnerDomain(c: Context<Env>) {
    const host = (c.req.header('host') ?? '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
    if (!host || !host.includes('.')) return null;
    const hit = domains.get(host);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const row = await prisma.partnerDomain.findUnique({
      where: { domain: host },
      select: { status: true, affiliate: { select: { referralCode: true } } },
    });
    const value = row?.status === 'ACTIVE' ? { referralCode: row.affiliate.referralCode } : null;
    if (domains.size > 10_000) domains.clear();
    domains.set(host, { at: Date.now(), value });
    return value;
  }

  /**
   * For the proxy that issues TLS certificates on demand (e.g. Caddy's on_demand_tls "ask"):
   * 200 for a brand's tracking domain or a partner's active domain, 404 for anything else, so
   * certificates are only ever requested for names we serve.
   */
  app.get('/_domains/check', async (c) => {
    const domain = (c.req.query('domain') ?? '').toLowerCase().replace(/\.$/, '');
    if (!domain || domain.length > 253) return c.text('no', 404);
    const [brandHit, partner] = await Promise.all([
      prisma.brand.findFirst({ where: { trackingDomain: domain }, select: { id: true } }),
      prisma.partnerDomain.findUnique({ where: { domain }, select: { status: true } }),
    ]);
    return brandHit || partner?.status === 'ACTIVE' ? c.text('ok') : c.text('no', 404);
  });

  /** A partner's own domain: the root is their tracking link (query parameters as on /r/). */
  app.get('/', async (c, next) => {
    const own = await partnerDomain(c);
    if (!own) return next();
    return followLink(c, own.referralCode, new URL(c.req.url).searchParams, null, true);
  });

  app.get('/r/:code', async (c) => {
    // On a partner's own domain every /r/ link is theirs
    const own = await partnerDomain(c);
    const code = own?.referralCode ?? c.req.param('code').slice(0, 64);
    return followLink(c, code, new URL(c.req.url).searchParams, null, !!own);
  });

  // ─── Offer links (network mode, NET-2) ───────────────────────────
  /** Results an offer or advertiser took today and this month, for its caps */
  async function capUse(where: { offerId: string } | { advertiserId: string }, zone: string) {
    const day = zonedNow(now(), zone).toISOString().slice(0, 10);
    const approved = { ...where, status: 'APPROVED' as const };
    const [today, month] = await Promise.all([
      prisma.networkConversion.count({ where: { ...approved, occurredAt: { gte: dayStart(day, zone) } } }),
      prisma.networkConversion.aggregate({
        where: { ...approved, occurredAt: { gte: dayStart(`${day.slice(0, 7)}-01`, zone) } },
        _count: { _all: true },
        _sum: { advertiserCents: true, advertiserReversedCents: true },
      }),
    ]);
    return {
      today,
      month: month._count._all,
      monthAdvertiserCents: (month._sum.advertiserCents ?? 0) - (month._sum.advertiserReversedCents ?? 0),
    };
  }

  /**
   * /o/<offer>/<partner code>: the visitor goes to the offer's landing page for their language,
   * through the offer's link pattern with the click ID and sub-IDs filled in, so the advertiser
   * can send the result back with the click. A paused or full offer, a country it does not take,
   * or a partner who may not promote it sends the visitor to the offer's fallback page instead
   * (or says the offer is not available); nothing is recorded then. No cookies are set: the
   * offer's site is the advertiser's, not the brand's.
   */
  app.get('/o/:offer/:code', async (c) => {
    const offerId = c.req.param('offer').slice(0, 40);
    const affiliate = await trackingAffiliate(c.req.param('code').slice(0, 64));
    const offer = await prisma.offer.findUnique({
      where: { id: offerId },
      include: {
        landingPages: true,
        advertiser: { select: { status: true, dailyCap: true, monthlyCap: true, monthlyBudgetCents: true } },
      },
    });
    if (!offer) return c.text('Not found', 404);
    const unavailable = () => {
      if (offer.fallbackUrl && !landingProblem(offer.fallbackUrl)) return redirect(c, offer.fallbackUrl);
      c.header('Cache-Control', 'no-store, private');
      return c.html(
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Offer not available</title><p style="font:16px system-ui;margin:3rem auto;max-width:32rem;padding:0 1rem">This offer is not available right now.<br>Esta oferta no está disponible en este momento.</p>',
        404,
      );
    };
    const b = await brand(offer.brandId);
    if (
      !affiliate ||
      affiliate.status !== 'ACTIVE' ||
      affiliate.brandId !== offer.brandId ||
      offer.status !== 'ACTIVE'
    )
      return unavailable();
    const settings = await prisma.networkSettings.findUnique({
      where: { brandId: offer.brandId },
      select: { advertiserStatuses: true },
    });
    if (!readStatuses(settings?.advertiserStatuses).find((s) => s.key === offer.advertiser.status)?.active)
      return unavailable();
    if (
      needsAccess(offer) &&
      !(await prisma.offerAccess.findUnique({
        where: { offerId_affiliateId: { offerId: offer.id, affiliateId: affiliate.id } },
        select: { id: true },
      }))
    )
      return unavailable();
    const visitor = visitorOf(c);
    if (!countryAllowed(offer.countries, visitor.country)) return unavailable();
    if (
      capFull(offer, await capUse({ offerId: offer.id }, b.timeZone)) ||
      capFull(offer.advertiser, await capUse({ advertiserId: offer.advertiserId }, b.timeZone))
    )
      return unavailable();
    const page = pickLanding(offer.landingPages, c.req.header('accept-language'));
    if (!page && offer.linkPattern.includes('{landing}')) return unavailable();
    const query = new URL(c.req.url).searchParams;
    const sub = readSubIds(query);
    const build = (clickId: string | null) =>
      offerLink(offer.linkPattern, page?.url ?? '', {
        click_id: clickId,
        partner_id: affiliate.referralCode,
        offer_id: offer.id,
        sub1: sub.s1,
        sub2: sub.s2,
        sub3: sub.s3,
        sub4: sub.s4,
        sub5: sub.s5,
        country: visitor.country,
        lang: page?.language === 'default' ? visitor.language : page?.language,
      });
    if (isPrefetch(c.req.method, c.req.raw.headers)) {
      if (c.req.method === 'HEAD') return redirect(c, build(null));
      c.header('Cache-Control', 'no-store');
      return c.body(null, 503);
    }
    if (await overClickLimit(c)) return redirect(c, build(null));
    const r = await recordClick(c, {
      affiliate,
      b,
      query,
      landing: new URL(page?.url || build(null)),
      referrer: c.req.header('referer') ?? null,
      earlierId: null,
      offerId: offer.id,
    });
    return redirect(c, build(r.clickId));
  });

  /**
   * Short links (PRT-4): /s/<code> is the partner's tracking link with the campaign, sub-IDs and
   * landing page stored on the short link. Parameters on the short link itself (utm_*) pass on.
   */
  app.get('/s/:code', async (c) => {
    const code = c.req.param('code').slice(0, 16);
    const link = /^[A-Za-z0-9]{4,16}$/.test(code)
      ? await prisma.shortLink.findUnique({
          where: { code },
          select: {
            id: true,
            isActive: true,
            params: true,
            campaign: { select: { key: true } },
            affiliate: { select: { referralCode: true } },
          },
        })
      : null;
    const own = await partnerDomain(c);
    // On a partner's own domain, only that partner's short links
    if (!link || !link.isActive || (own && own.referralCode !== link.affiliate.referralCode))
      return redirect(c, (await brand(await hostBrand(c))).landingUrl);
    const query = new URLSearchParams();
    if (link.campaign) query.set(LINK_PARAMS.campaign, link.campaign.key);
    const stored = (link.params ?? {}) as Record<string, unknown>;
    // UTM values saved on the link (BEY-8) pass on like any other parameter
    for (const k of [...LINK_PARAMS.subIds, LINK_PARAMS.deepLink, LINK_PARAMS.smartLink, ...UTM_PARAMS])
      if (typeof stored[k] === 'string' && stored[k]) query.set(k, stored[k] as string);
    // Sub-IDs added to the short URL fill those the link does not set; other params pass through
    for (const [k, v] of new URL(c.req.url).searchParams) {
      if ((LINK_PARAMS.subIds as readonly string[]).includes(k)) {
        if (!query.has(k)) query.set(k, v);
      } else if (!OWN_PARAMS.has(k)) query.set(k, v);
    }
    return followLink(c, link.affiliate.referralCode, query, link.id, !!own);
  });

  /**
   * A trader's refer-a-friend link (RAF-1): counts the opening and sends the friend to the website
   * with the signed fbp_friend value. It records no click and touches no partner cookie.
   */
  app.get('/f/:code', async (c) => {
    const b = await brand(await hostBrand(c));
    const query = new URL(c.req.url).searchParams;
    const code = cleanFriendCode(c.req.param('code').slice(0, 64));
    const own = b.friends?.landingUrl;
    const landing = landingFor(
      { ...b, landingUrl: own && isAllowedRedirect(own, b.allowedHosts) ? own : b.landingUrl },
      query,
    );
    const member =
      b.friends && isFriendCode(code)
        ? await prisma.friendMember.findUnique({
            where: { brandId_code: { brandId: b.id, code } },
            select: { id: true, code: true, status: true },
          })
        : null;
    if (!b.friends || member?.status !== 'ACTIVE') return redirect(c, landing.toString());
    if (isPrefetch(c.req.method, c.req.raw.headers)) {
      if (c.req.method === 'HEAD') return redirect(c, landing.toString());
      c.header('Cache-Control', 'no-store');
      return c.body(null, 503);
    }
    if (!visitorOf(c).bot && !(await overClickLimit(c))) {
      const day = localDay(now(), b.timeZone);
      await prisma.friendOpenDay
        .upsert({
          where: { memberId_day: { memberId: member.id, day } },
          create: { memberId: member.id, brandId: b.id, day, opens: 1 },
          update: { opens: { increment: 1 } },
        })
        .catch((err) => log.warn('an opened friend link was not counted', err));
    }
    const friend = signFriendLink(member.code, now(), b.friends.key);
    setCookie(c, FRIEND_COOKIE, friend, {
      path: '/',
      maxAge: b.friends.linkDays * 86_400,
      sameSite: 'Lax',
      secure: config.production,
      httpOnly: false,
      ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
    });
    return redirect(c, withClick(landing, b, { friend }));
  });

  /**
   * Direct links (PRT-4): a partner links straight to the website with fbp_ref=<code> (plus c,
   * s1..s5) and no redirect. The site script posts here to record the click and gets the click ID
   * back. Only pages on the brand's own hosts may call it (CORS). The body is JSON sent as
   * text/plain, so browsers do not send a preflight.
   */
  // Stops reading at 4 KB, also for a body without a length (step 5.2: it used to read it all)
  app.post(
    '/c',
    bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'too large' }, 413) }),
    async (c) => {
      const origin = c.req.header('origin');
      const b = await brand(await hostBrand(c));
      let originHost: string | null = null;
      try {
        originHost = origin ? new URL(origin).hostname : null;
      } catch {}
      if (!originHost || !isAllowedRedirect(`https://${originHost}/`, b.allowedHosts))
        return c.json({ error: 'origin not allowed' }, 403);
      c.header('Access-Control-Allow-Origin', origin as string);
      c.header('Vary', 'Origin');
      c.header('Cache-Control', 'no-store');

      const raw = await c.req.text();
      if (raw.length > 4096) return c.json({ error: 'too large' }, 413);
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw);
      } catch {
        return c.json({ error: 'invalid body' }, 400);
      }
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      const code = str(body.ref).slice(0, 64);
      let page: URL;
      try {
        page = new URL(str(body.page));
      } catch {
        return c.json({ error: 'invalid page' }, 400);
      }
      if (!isAllowedRedirect(page.toString(), b.allowedHosts) || page.hostname !== originHost)
        return c.json({ error: 'page not allowed' }, 400);
      const affiliate = code ? await trackingAffiliate(code) : null;
      if (!affiliate || affiliate.status !== 'ACTIVE' || affiliate.brandId !== b.id)
        return c.json({ clickId: null });

      if (await overClickLimit(c)) {
        c.header('Retry-After', '60');
        return c.json({ clickId: null, error: 'too many requests' }, 429);
      }
      const query = new URLSearchParams();
      for (const k of [LINK_PARAMS.campaign, LINK_PARAMS.creative, ...LINK_PARAMS.subIds])
        if (str(body[k])) query.set(k, str(body[k]).slice(0, 255));
      const r = await recordClick(c, {
        affiliate,
        b,
        query,
        landing: page,
        referrer: str(body.referrer) || null,
        earlierId: str(body.current) || null,
      });
      return c.json({ clickId: r.clickId, ref: r.referralCode, days: b.windowDays });
    },
  );

  // ─── Banner views (TRK-12) ────────────────────────────────────────
  const impressions = deps.impressions ?? new ImpressionCounter(prisma);
  const views = new ViewLimiter(config.viewsPerMinute ?? 300);
  const lookups = new Map<string, { at: number; value: string | null }>();
  /** An ID worth keeping for a minute: the same few banners ask again and again. */
  async function remembered(key: string, find: () => Promise<{ id: string } | null>) {
    const hit = lookups.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const value = (await find())?.id ?? null;
    if (lookups.size > 20_000) lookups.clear();
    lookups.set(key, { at: Date.now(), value });
    return value;
  }

  /** Counts a view if it is a person's, of one of our creatives, for a partner whose links track. */
  async function countView(c: Context<Env>) {
    if (isPrefetch(c.req.method, c.req.raw.headers)) return;
    const query = new URL(c.req.url).searchParams;
    const cr = query.get(LINK_PARAMS.creative);
    const own = await partnerDomain(c);
    const code = own?.referralCode ?? (c.req.param('code') ?? '').slice(0, 64);
    if (!code || !cr || !/^[A-Za-z0-9_-]{1,64}$/.test(cr)) return;
    const v = visitorOf(c);
    if (v.bot || !views.allow(ipRateKey(v.ip), Date.now())) return;

    // The partner's brand (ROL-4): referral codes are unique across brands
    const found = await remembered(`a:${code}`, async () => {
      const a = await prisma.affiliate.findFirst({
        where: { referralCode: code, status: 'ACTIVE' },
        select: { id: true, brandId: true },
      });
      return a && { id: `${a.id}|${a.brandId}` };
    });
    if (!found) return;
    const [affiliateId, brandId] = found.split('|') as [string, string];
    const creativeId = await remembered(`c:${brandId}:${cr}`, () =>
      prisma.creative.findFirst({ where: { id: cr, brandId }, select: { id: true } }),
    );
    if (!creativeId) return;
    // A view does not make a campaign; only a click on the link does
    const key = query.get(LINK_PARAMS.campaign)?.trim().toLowerCase();
    const campaign =
      key && isCampaignKey(key)
        ? await remembered(`k:${affiliateId}:${key}`, () =>
            prisma.campaign.findUnique({
              where: { affiliateId_key: { affiliateId, key } },
              select: { id: true },
            }),
          )
        : null;
    impressions.add({
      day: localDay(now(), (await brand(brandId)).timeZone),
      brandId,
      affiliateId,
      creativeId,
      campaignId: campaign ?? '',
      s1: readSubIds(query).s1 ?? '',
      country: v.country ?? '',
    });
  }

  /** The pixel in a banner's embed code. It always answers with the image and never sets a cookie. */
  app.get('/i/:code', async (c) => {
    await countView(c).catch((err) => log.error('a view was not counted', err));
    return c.body(PIXEL, 200, {
      'Content-Type': 'image/gif',
      'Cache-Control': 'no-store, private',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Robots-Tag': 'noindex, nofollow',
    });
  });

  if (config.devLanding) {
    app.get('/_dev/landing', (c) => c.html(devLandingPage()));
  }

  app.notFound((c) => c.text('Not found', 404));
  app.onError(async (err, c) => {
    log.error('request failed', err, { method: c.req.method, route: routePath(c, -1) });
    // A tracking link must always land somewhere, even if recording the click failed
    if (/^\/[rsf]\//.test(c.req.path)) {
      // (the host list may never have been read: then the brand whose settings are at hand)
      const id = await hostBrand(c).catch(() =>
        brands.has(DEFAULT_BRAND_ID) ? DEFAULT_BRAND_ID : (brands.keys().next().value ?? DEFAULT_BRAND_ID),
      );
      const b = await brand(id).catch(() => null);
      const target = new URL(b?.landingUrl ?? config.defaultLandingUrl);
      // A partner link keeps the partner's code (the site script stores it, the sign-up sends it),
      // so the sale is still theirs though the click itself could not be counted (step 5.3)
      const code = /^\/r\/([A-Za-z0-9_-]{1,64})$/.exec(c.req.path)?.[1];
      if (code) target.searchParams.set(b?.refParam ?? REFERRAL_CODE_PARAM, code);
      return redirect(c, target.toString());
    }
    return c.text('Server error', 500);
  });

  return app;
}
