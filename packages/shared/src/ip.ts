/**
 * Client IP handling. The tracker never stores a raw IP (SPEC §9 privacy): only an HMAC of it
 * (to spot repeat clicks) and a truncated prefix (IPv4 /24, IPv6 /48) for fraud reports.
 */
import { createHash, createHmac } from 'node:crypto';
import { isIP } from 'node:net';

/** 4 bytes for IPv4, 16 for IPv6; IPv4-mapped IPv6 (::ffff:1.2.3.4) becomes IPv4. */
export function ipToBytes(input: string): Uint8Array | null {
  const ip = input
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  const kind = isIP(ip);
  if (kind === 4) return Uint8Array.from(ip.split('.').map(Number));
  if (kind !== 6) return null;

  // A trailing dotted quad (::ffff:1.2.3.4) becomes two hex words (::ffff:102:304)
  const hex = ip.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    [((+a << 8) | +b).toString(16), ((+c << 8) | +d).toString(16)].join(':'),
  );
  const words = (s: string) => (s ? s.split(':').map((w) => Number.parseInt(w, 16)) : []);
  const [left, right] = hex.split('::');
  const l = words(left);
  const r = right === undefined ? [] : words(right);
  const all = right === undefined ? l : [...l, ...new Array(8 - l.length - r.length).fill(0), ...r];
  if (all.length !== 8) return null;
  const bytes = new Uint8Array(16);
  all.forEach((w, i) => {
    bytes[i * 2] = w >> 8;
    bytes[i * 2 + 1] = w & 0xff;
  });
  const mapped = bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  return mapped ? bytes.slice(12) : bytes;
}

/** "203.0.113.0/24" or "2001:db8:1::/48". */
export function ipPrefix(ip: string): string | null {
  const b = ipToBytes(ip);
  if (!b) return null;
  if (b.length === 4) return `${b[0]}.${b[1]}.${b[2]}.0/24`;
  const hex = (i: number) => ((b[i] << 8) | b[i + 1]).toString(16);
  return `${hex(0)}:${hex(2)}:${hex(4)}::/48`;
}

/** HMAC-SHA256 of the normalised IP with a server secret. Stable per IP, not reversible. */
export function hashIp(ip: string, secret: string): string | null {
  const b = ipToBytes(ip);
  if (!b) return null;
  return createHmac('sha256', secret).update(b).digest('base64url');
}

/**
 * HMAC-SHA256 of any identifying value (a device ID, a payment detail, an email) with a server
 * secret, under a purpose label so values of different kinds never match. Not reversible.
 */
export function hashToken(purpose: string, value: string, secret: string): string {
  return createHmac('sha256', secret).update(`${purpose}:${value}`).digest('base64url');
}

/**
 * A rate-limit key for an IP (SEC-6, SEC-7): a SHA-256 of the normalised address, never the
 * address itself. IPv6 is cut to its /64 first, so one host cannot rotate addresses to dodge limits.
 */
export function ipRateKey(ip: string | null | undefined): string {
  const b = ip ? ipToBytes(ip) : null;
  if (!b) return 'unknown';
  return createHash('sha256')
    .update(b.length === 16 ? b.slice(0, 8) : b)
    .digest('base64url')
    .slice(0, 32);
}

export interface Cidr {
  bytes: Uint8Array;
  bits: number;
}

export function parseCidr(spec: string): Cidr | null {
  const [addr, len] = spec.trim().split('/');
  const bytes = ipToBytes(addr ?? '');
  if (!bytes) return null;
  const max = bytes.length * 8;
  const bits = len === undefined ? max : Number(len);
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null;
  return { bytes, bits };
}

export function parseCidrList(value: string | undefined): Cidr[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const c = parseCidr(s);
      if (!c) throw new Error(`Not an IP range: "${s}"`);
      return c;
    });
}

export function inCidr(ip: string | Uint8Array, cidr: Cidr): boolean {
  const b = typeof ip === 'string' ? ipToBytes(ip) : ip;
  if (!b || b.length !== cidr.bytes.length) return false;
  let bits = cidr.bits;
  for (let i = 0; i < b.length && bits > 0; i++, bits -= 8) {
    const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
    if ((b[i] & mask) !== (cidr.bytes[i] & mask)) return false;
  }
  return true;
}

export const inAnyCidr = (ip: string, list: readonly Cidr[]) => list.some((c) => inCidr(ip, c));

export interface ClientIpSettings {
  /** Headers set (and always overwritten) by your edge, e.g. cf-connecting-ip. */
  trustedHeaders: string[];
  /** Your own proxies / load balancers. x-forwarded-for is read right to left, skipping them. */
  trustedProxies: Cidr[];
}

/**
 * The visitor's IP. Same settings as the portal (TRUSTED_IP_HEADERS, TRUSTED_PROXIES). With
 * neither set, the socket address is used and x-forwarded-for is ignored (it can be forged).
 */
export function clientIp(
  headers: { get(name: string): string | null | undefined },
  socketAddress: string | undefined,
  settings: ClientIpSettings,
): string | null {
  for (const h of settings.trustedHeaders) {
    const v = headers.get(h)?.split(',')[0]?.trim();
    if (v && ipToBytes(v)) return v;
  }
  const socket = socketAddress && ipToBytes(socketAddress) ? socketAddress : null;
  if (socket && settings.trustedProxies.length && inAnyCidr(socket, settings.trustedProxies)) {
    const chain = (headers.get('x-forwarded-for') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (let i = chain.length - 1; i >= 0; i--) {
      if (!ipToBytes(chain[i])) break;
      if (!inAnyCidr(chain[i], settings.trustedProxies)) return chain[i];
    }
  }
  return socket;
}
