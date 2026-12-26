/**
 * Tracking names and attribution rules (SPEC TRK-1..8, TRK-5..7), shared by the tracker,
 * the site script, the Events API and the portal. Pure code: no database, no Node APIs.
 */

/** Query parameters the tracker adds to the landing URL. */
export const CLICK_ID_PARAM = 'fbp_cid';
export const REFERRAL_CODE_PARAM = 'fbp_ref';

/**
 * The brand's own name for the partner-code parameter (BEY-2, SET-1), e.g. "ref" or "fb": used in
 * direct links and on the landing page. Older names, and `fbp_ref` itself, keep working. The names
 * handed to the trading platforms and form fields (`fbp_cid`, `fbp_ref`) never change.
 */
const TAKEN_PARAMS = new Set([
  ...['c', 'cr', 'url', 'sl', 'bn', 's1', 's2', 's3', 's4', 's5', CLICK_ID_PARAM],
  ...['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid', 'twclid', 'li_fat_id', 'igshid', 'dclid'],
  ...['id', 'q', 'page', 'lang', 'token', 'code', 'state', 'next', 'email', 'password'],
]);
export function referralParamError(name: string): string | null {
  if (!/^[a-z][a-z0-9_-]{1,19}$/.test(name))
    return 'Use 2 to 20 lower-case letters, digits, - or _, starting with a letter';
  if (TAKEN_PARAMS.has(name) || name.startsWith('utm_'))
    return `“${name}” is already used for something else`;
  return null;
}

/** First-party cookies, on the tracker domain and on the Funded Beyond site (site script). */
export const CLICK_COOKIE = 'fbp_cid';
export const REFERRAL_COOKIE = 'fbp_ref';

/**
 * Tracking-link query parameters (TRK-2): /r/<code>?c=<campaign>&cr=<creative>&s1=…&url=<deep link>.
 * `sl` is a smart link (TRK-11), which chooses the landing page; `bn=1` marks a banner's embed code
 * (TRK-12), so clicks can be compared with the banner's views.
 */
export const LINK_PARAMS = {
  campaign: 'c',
  creative: 'cr',
  deepLink: 'url',
  smartLink: 'sl',
  banner: 'bn',
  subIds: ['s1', 's2', 's3', 's4', 's5'],
} as const;

export type SubIds = Partial<Record<'s1' | 's2' | 's3' | 's4' | 's5', string>>;

const MAX_SUB_ID = 255;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

/** Sub-IDs from a query string: trimmed, control characters removed, at most 255 characters. */
export function readSubIds(params: URLSearchParams): SubIds {
  const out: SubIds = {};
  for (const key of LINK_PARAMS.subIds) {
    const value = params.get(key);
    if (value == null) continue;
    const clean = value.replace(CONTROL_CHARS, '').trim().slice(0, MAX_SUB_ID);
    if (clean) out[key] = clean;
  }
  return out;
}

/** Campaign keys are URL-safe: lower-case letters, digits, "-" and "_", up to 64 characters. */
export function isCampaignKey(value: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
}

/** Turns a campaign name into a key, e.g. "YouTube Review #2" → "youtube-review-2". */
export function campaignKeyFrom(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'campaign'
  );
}

/** The partner's tracking link (TRK-1, TRK-2). */
export function buildTrackingLink(
  trackerBaseUrl: string,
  referralCode: string,
  opts: { campaign?: string; creative?: string; subIds?: SubIds; deepLink?: string; smartLink?: string } = {},
): string {
  const url = new URL(`/r/${encodeURIComponent(referralCode)}`, trackerBaseUrl);
  if (opts.campaign) url.searchParams.set(LINK_PARAMS.campaign, opts.campaign);
  if (opts.creative) url.searchParams.set(LINK_PARAMS.creative, opts.creative);
  for (const [k, v] of Object.entries(opts.subIds ?? {})) if (v) url.searchParams.set(k, v);
  if (opts.deepLink) url.searchParams.set(LINK_PARAMS.deepLink, opts.deepLink);
  if (opts.smartLink) url.searchParams.set(LINK_PARAMS.smartLink, opts.smartLink);
  return url.toString();
}

/** Smart link codes, as made by the portal: letters and digits. */
export const isSmartLinkCode = (value: string) => /^[A-Za-z0-9]{4,16}$/.test(value);

/** The link in a banner's embed code: the tracking link, marked as a banner's. */
export function bannerLink(trackingLink: string): string {
  const u = new URL(trackingLink);
  u.searchParams.set(LINK_PARAMS.banner, '1');
  return u.toString();
}

/**
 * The address that counts a view of a banner (TRK-12), from the partner's link with the creative
 * in it: /r/<code>?cr=… → /i/<code>?cr=…, with the campaign and s1. Null when the link has no
 * creative or is not a /r/ link.
 */
export function impressionPixelUrl(trackingLink: string): string | null {
  const u = new URL(trackingLink);
  const creative = u.searchParams.get(LINK_PARAMS.creative);
  if (!creative || !u.pathname.startsWith('/r/')) return null;
  const pixel = new URL(`/i/${u.pathname.slice(3)}`, u);
  pixel.searchParams.set(LINK_PARAMS.creative, creative);
  for (const k of [LINK_PARAMS.campaign, 's1']) {
    const v = u.searchParams.get(k);
    if (v) pixel.searchParams.set(k, v);
  }
  return pixel.toString();
}

/**
 * Is `target` a URL the tracker may redirect to? Only http(s), only the landing host or an
 * allowed host (or their subdomains). Prevents the tracker being used as an open redirect.
 */
export function isAllowedRedirect(target: string, allowedHosts: readonly string[]): boolean {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return allowedHosts.some((h) => {
    const allowed = h.toLowerCase().replace(/^\*\./, '');
    return host === allowed || host.endsWith(`.${allowed}`);
  });
}

// ─── Attribution (TRK-5, TRK-6, TRK-7) ───────────────────────────────

export type AttributionMethodKey = 'COOKIE' | 'REFERRAL_CODE' | 'PROMO_CODE' | 'MANUAL';

export interface AttributionSettings {
  /** How long a click counts, in days (default 60). */
  attributionWindowDays: number;
  /** A purchase with one affiliate's promo code and another's click goes to the code's affiliate. */
  promoCodeBeatsClick: boolean;
}

export interface AttributionInput {
  now: Date;
  /** The affiliate the trader is already bound to, if any (lifetime binding, TRK-6). */
  boundAffiliateId?: string | null;
  /** The click the trader arrived with (from the click ID), if it was found. */
  click?: { affiliateId: string; at: Date; isBot?: boolean } | null;
  /** The affiliate whose referral code was passed into registration. */
  referralCodeAffiliateId?: string | null;
  /** The affiliate who owns the promo code used. */
  promoCodeAffiliateId?: string | null;
}

export type AttributionResult =
  // EXISTING: the trader was already bound; nothing to change
  | { affiliateId: string; method: AttributionMethodKey | 'EXISTING'; reason: string }
  | { affiliateId: null; method: null; reason: string };

/**
 * Who a trader belongs to. Order:
 * 1. Already bound → stays (lifetime binding; only staff can reassign).
 * 2. A promo code and a valid click from different affiliates → the setting decides.
 * 3. Otherwise: a valid click, then a promo code, then a referral code.
 * A click is valid if it is not a bot and is inside the attribution window.
 */
export function attribute(input: AttributionInput, settings: AttributionSettings): AttributionResult {
  if (input.boundAffiliateId) {
    return {
      affiliateId: input.boundAffiliateId,
      method: 'EXISTING',
      reason: 'already bound (lifetime binding)',
    };
  }

  const windowMs = settings.attributionWindowDays * 24 * 60 * 60 * 1000;
  const click = input.click;
  let clickReason = 'no click';
  let validClick: string | null = null;
  if (click) {
    const age = input.now.getTime() - click.at.getTime();
    if (click.isBot) clickReason = 'click was from a bot';
    else if (age > windowMs) clickReason = 'click is outside the attribution window';
    else if (age < -5 * 60 * 1000) clickReason = 'click is in the future';
    else validClick = click.affiliateId;
  }

  const promo = input.promoCodeAffiliateId ?? null;
  if (validClick && promo && validClick !== promo) {
    return settings.promoCodeBeatsClick
      ? { affiliateId: promo, method: 'PROMO_CODE', reason: 'promo code beats click (setting)' }
      : { affiliateId: validClick, method: 'COOKIE', reason: 'click beats promo code (setting)' };
  }
  if (validClick) return { affiliateId: validClick, method: 'COOKIE', reason: 'click' };
  if (promo) return { affiliateId: promo, method: 'PROMO_CODE', reason: `promo code (${clickReason})` };
  if (input.referralCodeAffiliateId) {
    return {
      affiliateId: input.referralCodeAffiliateId,
      method: 'REFERRAL_CODE',
      reason: `referral code (${clickReason})`,
    };
  }
  return { affiliateId: null, method: null, reason: clickReason };
}
