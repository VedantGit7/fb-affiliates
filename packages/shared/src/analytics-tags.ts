/**
 * Website analytics behind adapters (API-5): each provider turns a page view into one request that
 * our own server sends. No provider's script runs on our pages, which show payout details, and the
 * visitor's browser never contacts the provider.
 *
 * Counted: the sign-up and sign-in pages and the partner portal. Never: the back office, pages with
 * a one-time code in the address, and staff signed in as a partner. An address is sent without its
 * query, except the utm_ values of a campaign, and without IDs.
 */

export interface PageView {
  /** A full address from `pageAddress` */
  url: string;
  /** Where the visitor came from, as origin only; '' when unknown or our own site */
  referrer: string;
  title: string;
  /** Changes every day, cannot be turned back into a person (see visitorId in the web app) */
  visitor: string;
  /** Shortened address, e.g. 203.0.113.0 */
  ip: string | null;
  userAgent: string;
  at: Date;
}

export interface AnalyticsSettings {
  provider: AnalyticsProviderKey;
  siteId: string;
  host: string;
  secret?: string;
}

export interface AnalyticsRequest {
  method: 'POST';
  url: string;
  headers: Record<string, string>;
  body: string;
}

interface AnalyticsProvider {
  label: string;
  description: string;
  siteId: { label: string; placeholder: string; pattern: RegExp; error: string };
  /** Where requests go unless staff enter their own server; null = they must */
  host: { default: string | null; allowed?: RegExp; help: string };
  secret: { label: string; required: boolean; help: string } | null;
  request: (v: PageView, s: AnalyticsSettings) => AnalyticsRequest;
  /** A request that tells more about mistakes, for the Test button */
  test?: (v: PageView, s: AnalyticsSettings) => AnalyticsRequest;
  /** What the test's answer means, when a 2xx alone does not say it */
  testProblem?: (body: string) => string | null;
}

/** 16 hex digits and a number out of the visitor hash, the forms Matomo and Google ask for. */
const hex = (visitor: string) =>
  [...visitor]
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16)
    .padEnd(16, '0');
const number = (visitor: string) => Number.parseInt(hex(visitor).slice(0, 12), 16);

const ga4 = (path: string) => (v: PageView, s: AnalyticsSettings) => ({
  method: 'POST' as const,
  url: `${s.host}${path}?measurement_id=${encodeURIComponent(s.siteId)}&api_secret=${encodeURIComponent(s.secret ?? '')}`,
  headers: { 'content-type': 'application/json', 'user-agent': v.userAgent },
  body: JSON.stringify({
    client_id: `${number(v.visitor)}.${Math.floor(v.at.getTime() / 86_400_000)}`,
    // Nothing for advertising
    consent: { ad_user_data: 'DENIED', ad_personalization: 'DENIED' },
    events: [
      {
        name: 'page_view',
        params: {
          page_location: v.url,
          page_title: v.title,
          ...(v.referrer && { page_referrer: v.referrer }),
          session_id: String(Math.floor(v.at.getTime() / 86_400_000)),
          engagement_time_msec: 1,
        },
      },
    ],
  }),
});

const PROVIDERS = {
  ga4: {
    label: 'Google Analytics 4',
    description: 'Through the Measurement Protocol, without Google’s script or cookies.',
    siteId: {
      label: 'Measurement ID',
      placeholder: 'G-XXXXXXXXXX',
      pattern: /^G-[A-Z0-9]{4,20}$/,
      error: 'A measurement ID looks like G-XXXXXXXXXX',
    },
    host: {
      default: 'https://www.google-analytics.com',
      allowed: /^https:\/\/(www|region1)\.google-analytics\.com$/,
      help: 'https://region1.google-analytics.com keeps the collection in the EU.',
    },
    secret: {
      label: 'API secret',
      required: true,
      help: 'Admin > Data streams > your stream > Measurement Protocol API secrets.',
    },
    request: ga4('/mp/collect'),
    test: ga4('/debug/mp/collect'),
    testProblem: (body) => {
      try {
        const messages = (JSON.parse(body) as { validationMessages?: { description?: string }[] })
          .validationMessages;
        return messages?.length ? (messages[0]?.description ?? 'Google refused the page view') : null;
      } catch {
        return null;
      }
    },
  },
  plausible: {
    label: 'Plausible',
    description: 'Plausible’s cloud, or your own Plausible server.',
    siteId: {
      label: 'Domain',
      placeholder: 'partners.example.com',
      pattern: /^[a-z0-9][a-z0-9.-]{1,252}$/,
      error: 'Enter the domain as it is in Plausible, e.g. partners.example.com',
    },
    host: { default: 'https://plausible.io', help: 'Or the address of your own Plausible server.' },
    secret: null,
    request: (v, s) => ({
      method: 'POST',
      url: `${s.host}/api/event`,
      headers: {
        'content-type': 'application/json',
        // Plausible tells visitors and countries apart by these two
        'user-agent': v.userAgent,
        ...(v.ip && { 'x-forwarded-for': v.ip }),
      },
      body: JSON.stringify({
        name: 'pageview',
        domain: s.siteId,
        url: v.url,
        referrer: v.referrer || undefined,
      }),
    }),
  },
  matomo: {
    label: 'Matomo',
    description: 'Matomo’s cloud, or your own Matomo server.',
    siteId: {
      label: 'Site ID',
      placeholder: '1',
      pattern: /^\d{1,9}$/,
      error: 'The site ID is a number',
    },
    host: { default: null, help: 'The address of your Matomo, e.g. https://example.matomo.cloud' },
    secret: {
      label: 'Auth token',
      required: false,
      help: 'Optional. With it, Matomo can tell the visitor’s country.',
    },
    request: (v, s) => ({
      method: 'POST',
      url: `${s.host}/matomo.php`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': v.userAgent },
      // In the body, so the token does not end up in the server's access log
      body: new URLSearchParams({
        idsite: s.siteId,
        rec: '1',
        apiv: '1',
        send_image: '0',
        url: v.url,
        action_name: v.title,
        _id: hex(v.visitor),
        ua: v.userAgent,
        ...(v.referrer && { urlref: v.referrer }),
        ...(s.secret && v.ip && { token_auth: s.secret, cip: v.ip }),
      }).toString(),
    }),
  },
} satisfies Record<string, AnalyticsProvider>;

export type AnalyticsProviderKey = keyof typeof PROVIDERS;
export const ANALYTICS_PROVIDERS: Readonly<Record<AnalyticsProviderKey, AnalyticsProvider>> = PROVIDERS;
export const isAnalyticsProvider = (k: unknown): k is AnalyticsProviderKey =>
  typeof k === 'string' && Object.hasOwn(PROVIDERS, k);

/** Why these settings cannot be saved, or null. `allowLocal`: development and tests only. */
export function analyticsProblem(s: AnalyticsSettings, allowLocal = false): string | null {
  const p = ANALYTICS_PROVIDERS[s.provider];
  if (!p.siteId.pattern.test(s.siteId)) return p.siteId.error;
  let url: URL;
  try {
    url = new URL(s.host);
  } catch {
    return 'Enter the server address, starting with https://';
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.endsWith('/') !== (url.pathname === '/')
  )
    return 'Enter only the server address, e.g. https://stats.example.com';
  if (p.secret?.required && !s.secret) return `Enter the ${p.secret.label}`;
  if (allowLocal) return null;
  if (url.protocol !== 'https:') return 'The server address must start with https://';
  if (p.host.allowed && !p.host.allowed.test(s.host)) return `${p.label} cannot use this server address`;
  return null;
}

/** Pages that count, by path. Reset, invite and account pages carry codes or personal settings. */
const PUBLIC_PAGES = new Set(['/', '/start', '/login', '/register', '/forgot-password']);
export const countsAsPage = (path: string) =>
  PUBLIC_PAGES.has(path) || path === '/affiliate' || path.startsWith('/affiliate/');

const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
/** Part of a path that stands for one record: long IDs, numbers, anything with an @ */
const RECORD = /^(?=.*\d)[\w-]{16,}$|^\d+$|@|%40/;

/** The address as it may be sent: no query but utm_, no fragment, no IDs. Null = not counted. */
export function pageAddress(origin: string, path: string, query = ''): string | null {
  if (!/^\/[\w\-./%@]*$/.test(path) || /\/\.|%2e/i.test(path) || path.length > 300) return null;
  const clean = path.replace(/\/+$/, '') || '/';
  if (!countsAsPage(clean)) return null;
  const url = new URL(origin);
  url.pathname = clean
    .split('/')
    .map((part) => (RECORD.test(part) ? 'id' : part))
    .join('/');
  const from = new URLSearchParams(query.slice(0, 2000));
  for (const k of UTM) {
    const v = from.get(k)?.trim().slice(0, 100);
    // An email address in a campaign link stays out
    if (v && !v.includes('@')) url.searchParams.set(k, v);
  }
  return url.toString();
}

/** Where a visitor came from: the other site's origin, nothing for our own pages. */
export function referrerOrigin(referrer: string | null | undefined, own: string): string {
  try {
    const { origin, protocol } = new URL(referrer ?? '');
    return /^https?:$/.test(protocol) && origin !== own ? `${origin}/` : '';
  } catch {
    return '';
  }
}
