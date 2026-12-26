/**
 * Postbacks to affiliates (SPEC API-2, API-3): the parts with no database.
 *
 * - The macro list is ours. A partner's URL template may use only these, and only in the path or
 *   query: the scheme, host and port are fixed when the postback is saved.
 * - Sale amounts ({amount}) are empty unless staff allow them for the partner.
 * - Every request is signed: `X-FB-Signature: t=<unix seconds>,v1=<hex>` where v1 is
 *   HMAC-SHA256(secret, `<t>.<METHOD> <url>\n<body>`), the body being empty for GET.
 * - Requests never go to private, loopback, link-local or reserved addresses (SSRF), checked on
 *   the address actually connected to, so a DNS answer cannot point the call inside our network.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

export const POSTBACK_TRIGGERS = ['SIGNUP', 'FIRST_PURCHASE', 'PURCHASE', 'REFUND'] as const;
export type PostbackTriggerKey = (typeof POSTBACK_TRIGGERS)[number];

export const POSTBACK_TRIGGER_LABELS: Record<PostbackTriggerKey, { label: string; description: string }> = {
  SIGNUP: { label: 'Sign-up', description: 'One of your traders signs up' },
  FIRST_PURCHASE: { label: 'First purchase', description: "A trader's first challenge purchase" },
  PURCHASE: { label: 'Every purchase', description: 'Every challenge purchase or reset, the first included' },
  REFUND: { label: 'Refund', description: 'A purchase is refunded or charged back' },
};

export const POSTBACK_MACROS = {
  click_id: 'Our click ID (fbp_cid), when the trader came through one of your links',
  s1: 'Your sub-ID s1 from the link',
  s2: 'Your sub-ID s2 from the link',
  s3: 'Your sub-ID s3 from the link',
  s4: 'Your sub-ID s4 from the link',
  s5: 'Your sub-ID s5 from the link',
  campaign: 'The campaign key from the link (c=)',
  event: 'signup, first_purchase, purchase or refund',
  event_id: 'A unique ID for this event: use it to ignore repeats',
  order_ref: 'A reference for the order; a refund carries its purchase’s reference',
  trader_ref: 'An anonymous reference for the trader, the same on every event',
  product: 'The challenge bought, e.g. "100K Two-Step"',
  commission: 'Your commission for this event, e.g. 15.00 (negative for a refund)',
  currency: 'The commission currency, e.g. USD',
  amount: 'The sale amount, without tax (empty unless sale amounts are shared with you)',
  timestamp: 'When the event happened, in Unix seconds',
} as const;
export type PostbackMacro = keyof typeof POSTBACK_MACROS;
export type PostbackValues = Partial<Record<PostbackMacro, string>>;

const MACRO = /\{([a-z0-9_]+)\}/g;
const MAX_URL = 2048;
/** Ports a postback may use: the web defaults and their common alternatives. */
export const POSTBACK_PORTS = [80, 443, 8080, 8443] as const;

export type TemplateCheck = { ok: true } | { ok: false; error: string };

/**
 * Development and tests only: POSTBACKS_ALLOW_PRIVATE_NETWORKS=true lets postbacks reach local
 * servers (e.g. the simulator's receiver) on any port. Never set it in production.
 */
export function postbacksAllowPrivateNetworks(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.POSTBACKS_ALLOW_PRIVATE_NETWORKS === 'true';
}

/** Checks a URL template before it is saved. */
export function checkPostbackTemplate(
  template: string,
  opts: { allowPrivateNetworks?: boolean } = {},
): TemplateCheck {
  const t = template.trim();
  if (!t) return { ok: false, error: 'Enter the URL' };
  if (t.length > MAX_URL) return { ok: false, error: `The URL is longer than ${MAX_URL} characters` };
  if (/\s/.test(t)) return { ok: false, error: 'The URL cannot contain spaces' };
  const unknown = [...t.matchAll(MACRO)].map((m) => m[1]).filter((m) => !Object.hasOwn(POSTBACK_MACROS, m));
  if (unknown.length) return { ok: false, error: `Unknown macro: {${unknown[0]}}` };
  if (/[{}]/.test(t.replace(MACRO, ''))) return { ok: false, error: 'A { or } is not part of a macro' };
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(t);
  if (!m) return { ok: false, error: 'Use a full URL starting with https:// or http://' };
  if (/[{}]/.test(m[2] as string))
    return { ok: false, error: 'Macros can only be used in the path or query, not in the host' };
  let url: URL;
  try {
    url = new URL(renderPostbackUrl(t, {}));
  } catch {
    return { ok: false, error: 'This is not a valid URL' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return { ok: false, error: 'Use a URL starting with https:// or http://' };
  if (url.username || url.password)
    return { ok: false, error: 'The URL cannot contain a user name or password' };
  if (opts.allowPrivateNetworks) return { ok: true };
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!(POSTBACK_PORTS as readonly number[]).includes(port))
    return { ok: false, error: `Use port ${POSTBACK_PORTS.join(', ')}` };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) ? isBlockedAddress(host) : isInternalHostname(host))
    return { ok: false, error: 'The URL must point to a public server' };
  return { ok: true };
}

/** Fills the macros in, each value URL-encoded. Missing values become empty. */
export function renderPostbackUrl(template: string, values: PostbackValues): string {
  return template
    .trim()
    .replace(MACRO, (_, name: string) =>
      Object.hasOwn(POSTBACK_MACROS, name) ? encodeURIComponent(values[name as PostbackMacro] ?? '') : '',
    );
}

/** The JSON body of a POST postback: every macro, by name. */
export function postbackBody(values: PostbackValues): string {
  const out: Record<string, string> = {};
  for (const name of Object.keys(POSTBACK_MACROS) as PostbackMacro[]) out[name] = values[name] ?? '';
  return JSON.stringify(out);
}

/** Cents as a decimal string: 1500 → "15.00", -250 → "-2.50". */
export function centsToDecimal(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Sample values for a test call. */
export function samplePostbackValues(
  trigger: PostbackTriggerKey,
  opts: { currency: string; amounts: boolean; now?: Date },
): PostbackValues {
  const refund = trigger === 'REFUND';
  return {
    click_id: 'test-click-id',
    s1: 'test-s1',
    s2: 'test-s2',
    s3: 'test-s3',
    s4: 'test-s4',
    s5: 'test-s5',
    campaign: 'test-campaign',
    event: trigger.toLowerCase(),
    event_id: `test-${randomBytes(6).toString('hex')}`,
    order_ref: trigger === 'SIGNUP' ? '' : 'test-order',
    trader_ref: 'test-trader',
    product: trigger === 'SIGNUP' ? '' : '100K Two-Step',
    commission: trigger === 'SIGNUP' ? '0.00' : refund ? '-15.00' : '15.00',
    currency: opts.currency,
    amount: opts.amounts && trigger !== 'SIGNUP' ? (refund ? '-100.00' : '100.00') : '',
    timestamp: String(Math.floor((opts.now ?? new Date()).getTime() / 1000)),
  };
}

// ─── Signing ─────────────────────────────────────────────────────────

/** A new signing secret: 32 random bytes, shown to the partner once. */
export function newPostbackSecret(): string {
  return `pbs_${randomBytes(32).toString('base64url')}`;
}

export function signPostback(
  secret: string,
  req: { method: string; url: string; body?: string | null },
  timestamp: number,
): string {
  const v1 = createHmac('sha256', secret)
    .update(`${timestamp}.${req.method.toUpperCase()} ${req.url}\n${req.body ?? ''}`)
    .digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

/** What a partner's server does with the header (also used by our tests). */
export function verifyPostbackSignature(
  secret: string,
  header: string,
  req: { method: string; url: string; body?: string | null },
  opts: { now?: Date; toleranceSeconds?: number } = {},
): boolean {
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=', 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isSafeInteger(t) || !parts.v1) return false;
  const now = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSeconds ?? 300)) return false;
  const expected = Buffer.from(signPostback(secret, req, t).split('v1=')[1] as string, 'hex');
  const got = Buffer.from(parts.v1, 'hex');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

// ─── Where a postback may go ─────────────────────────────────────────

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const)
  blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const)
  blocked.addSubnet(net, prefix, 'ipv6');

/** True for an address a postback must not reach (private, loopback, link-local, reserved). */
export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').split('%')[0] as string;
  const version = isIP(ip);
  if (version === 4) return blocked.check(ip, 'ipv4');
  if (version !== 6) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1] as string, 'ipv4');
  if (/^::ffff:/i.test(ip) || /^::(\d+\.){3}\d+$/.test(ip)) return true; // other IPv4-in-IPv6 forms
  return blocked.check(ip, 'ipv6');
}

/** Host names that are never public. The address check at send time covers the rest. */
export function isInternalHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.home.arpa') ||
    !h.includes('.')
  );
}
