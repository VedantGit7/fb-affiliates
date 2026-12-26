/**
 * Website analytics (API-5): the settings on the brand, and sending one page view to the chosen
 * provider from our own server. The adapters are in @fb/shared/analytics-tags.
 */
import { type SendResult, sendSafeRequest } from '@fb/ingest';
import {
  ANALYTICS_PROVIDERS,
  type AnalyticsProviderKey,
  type AnalyticsSettings,
  analyticsProblem,
  isAnalyticsProvider,
  type PageView,
  pageAddress,
  referrerOrigin,
} from '@fb/shared/analytics-tags';
import { hashToken, ipPrefix } from '@fb/shared/ip';
import { postbacksAllowPrivateNetworks } from '@fb/shared/postbacks';
import { decryptSecret, encryptSecret } from '@fb/shared/secret-box';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { requestIp } from '@/lib/client-ip';
import { prisma } from '@/lib/prisma';
import { appOrigin } from '@/lib/security-headers';

const SECRET = 'analytics_tag';

/** What the brand keeps. The secret is encrypted and never leaves the server. */
interface Stored {
  enabled: boolean;
  provider: AnalyticsProviderKey;
  siteId: string;
  host: string;
  secretEncrypted: string | null;
}

async function read(): Promise<Stored | null> {
  const brand = await prisma.brand.findUnique({
    where: { id: brandNow() },
    select: { analyticsTag: true },
  });
  const t = brand?.analyticsTag as Partial<Stored> | null | undefined;
  return t && isAnalyticsProvider(t.provider) ? (t as Stored) : null;
}

const settingsOf = (t: Stored): AnalyticsSettings => ({
  provider: t.provider,
  siteId: t.siteId,
  host: t.host,
  secret: t.secretEncrypted ? decryptSecret(t.secretEncrypted, SECRET) : undefined,
});

// Every page asks whether analytics is on, so the answer is kept for a while in each process. On
// globalThis: Next loads this file separately for pages and for routes, and saving must reach both.
const KEEP_MS = 30_000;
const cache = globalThis as { fbAnalyticsTag?: { at: number; tag: Stored | null } };
async function current(): Promise<Stored | null> {
  let kept = cache.fbAnalyticsTag;
  if (!kept || Date.now() - kept.at > KEEP_MS) {
    kept = { at: Date.now(), tag: await read() };
    cache.fbAnalyticsTag = kept;
  }
  return kept.tag?.enabled ? kept.tag : null;
}
/** Whether pages should report themselves. A database problem only means "no". */
export const analyticsOn = () =>
  current().then(
    (t) => !!t,
    () => false,
  );

// ─── Settings ────────────────────────────────────────────────────────

export const analyticsInput = z.object({
  enabled: z.boolean(),
  provider: z.enum(Object.keys(ANALYTICS_PROVIDERS) as [AnalyticsProviderKey, ...AnalyticsProviderKey[]]),
  siteId: z.string().trim().max(253),
  host: z.string().trim().max(300).optional(),
  /** Left out or empty: keep the saved one (if the provider stays the same) */
  secret: z.string().trim().max(500).optional(),
});

/** What staff see: which fields are filled in, never the secret. */
export async function analyticsView() {
  const t = await read();
  return {
    settings: t && {
      enabled: t.enabled,
      provider: t.provider,
      siteId: t.siteId,
      host: t.host,
      secretSet: !!t.secretEncrypted,
    },
    providers: Object.entries(ANALYTICS_PROVIDERS).map(([key, p]) => ({
      key,
      label: p.label,
      description: p.description,
      siteId: { label: p.siteId.label, placeholder: p.siteId.placeholder },
      host: { default: p.host.default, help: p.host.help },
      secret: p.secret,
    })),
  };
}

export async function saveAnalytics(
  input: z.infer<typeof analyticsInput>,
): Promise<{ error: string } | { before: Omit<Stored, 'secretEncrypted'> | null }> {
  const old = await read();
  const p = ANALYTICS_PROVIDERS[input.provider];
  const host = (input.host || p.host.default || '').replace(/\/+$/, '');
  const same = old?.provider === input.provider && old.host === host;
  const keep = same && old.secretEncrypted && !input.secret;
  const secret = p.secret ? input.secret || (keep ? 'kept' : undefined) : undefined;
  const problem = analyticsProblem(
    { provider: input.provider, siteId: input.siteId, host, secret },
    postbacksAllowPrivateNetworks(),
  );
  if (problem) return { error: problem };
  const next: Stored = {
    enabled: input.enabled,
    provider: input.provider,
    siteId: input.siteId,
    host,
    secretEncrypted: keep ? old.secretEncrypted : secret ? encryptSecret(secret, SECRET) : null,
  };
  await prisma.brand.update({ where: { id: brandNow() }, data: { analyticsTag: { ...next } } });
  cache.fbAnalyticsTag = undefined;
  if (!old) return { before: null };
  const { secretEncrypted: _, ...before } = old;
  return { before };
}

// ─── Page views ──────────────────────────────────────────────────────

/** Automatic visitors that say so */
const BOT = /bot|crawl|spider|slurp|preview|headless|monitor|curl|wget|python|axios|node/i;

/**
 * The same visitor on the same day gets the same value, and nothing is stored in their browser. A
 * keyed hash of the address and browser: neither the provider nor a copy of the database leads back.
 */
function visitorId(ip: string | null, userAgent: string, at: Date): string {
  const key = process.env.IP_HASH_SECRET;
  if (!key) throw new Error('IP_HASH_SECRET is not set (see .env.example)');
  return hashToken('page_view', `${at.toISOString().slice(0, 10)} ${ip ?? ''} ${userAgent}`, key);
}

const send = (view: PageView, t: Stored, test = false) => {
  const p = ANALYTICS_PROVIDERS[t.provider];
  const r = (test && p.test ? p.test : p.request)(view, settingsOf(t));
  return sendSafeRequest(r, { timeoutMs: 5000 });
};

/** Why this browser's page views are not counted, or null: it asks for that, or it is a program. */
export function notCounted(headers: Headers): boolean {
  return (
    headers.get('sec-gpc') === '1' ||
    headers.get('dnt') === '1' ||
    BOT.test(headers.get('user-agent') || 'bot')
  );
}

/** One page view as it would be sent, or null when the page does not count. */
export function pageView(
  headers: Headers,
  page: { path: string; query?: string; referrer?: string; title?: string },
  at = new Date(),
): PageView | null {
  const origin = appOrigin();
  const url = pageAddress(origin, page.path, page.query);
  if (!url) return null;
  const ip = requestIp(headers);
  const userAgent = (headers.get('user-agent') ?? '').slice(0, 400);
  return {
    url,
    referrer: referrerOrigin(page.referrer, origin),
    title: (page.title ?? '').slice(0, 200),
    visitor: visitorId(ip, userAgent, at),
    ip: ip ? (ipPrefix(ip)?.replace(/\/\d+$/, '') ?? null) : null,
    userAgent,
    at,
  };
}

/** Sends a page view if analytics is on. Losing one is fine: nothing waits for it or repeats it. */
export async function sendPageView(view: PageView): Promise<SendResult | null> {
  const t = await current();
  return t ? send(view, t) : null;
}

/** The Test button: one page view with the saved settings, also while they are switched off. */
export async function testAnalytics(headers: Headers): Promise<{ ok: boolean; message: string }> {
  const t = await read();
  if (!t) return { ok: false, message: 'Save the settings first' };
  const view = pageView(headers, {
    path: '/login',
    query: 'utm_source=test',
    title: 'Test from the back office',
  });
  if (!view) return { ok: false, message: 'No page to test with' };
  const p = ANALYTICS_PROVIDERS[t.provider];
  const r = await send(view, t, true);
  if (!r.ok) return { ok: false, message: `${p.label} did not accept it: ${r.error}` };
  const problem = p.testProblem?.(r.body);
  if (problem) return { ok: false, message: `${p.label}: ${problem}` };
  return {
    ok: true,
    message: p.test
      ? `${p.label} says the page view is well formed. It does not check the ID and secret here: switch it on and look at Realtime.`
      : `${p.label} took the page view. Look for it in ${p.label} to be sure the ID is right.`,
  };
}
