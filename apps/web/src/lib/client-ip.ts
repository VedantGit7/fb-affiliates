/**
 * How the app finds the real client IP (used by sign-in rate limits and session records).
 *
 * Better Auth's default reads `x-forwarded-for`, and trusts it only when it holds one
 * address. If the app is reachable without a proxy in front, a client can put any address
 * there and dodge per-IP limits. In production, set one of:
 *
 *   TRUSTED_PROXIES=10.0.0.0/8,172.16.0.0/12   IP ranges of your own proxies / load balancers.
 *                                              The x-forwarded-for chain is read from the right,
 *                                              skipping those proxies, so it cannot be forged.
 *   TRUSTED_IP_HEADERS=cf-connecting-ip        A header that your edge sets and always overwrites
 *                                              (e.g. Cloudflare). Never list a header clients can send.
 */
import { inAnyCidr, ipToBytes, parseCidrList } from '@fb/shared/ip';

export interface ClientIpOptions {
  ipAddressHeaders?: string[];
  trustedProxies?: string[];
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

export function clientIpOptions(env: NodeJS.ProcessEnv = process.env): ClientIpOptions {
  const headers = list(env.TRUSTED_IP_HEADERS).map((h) => h.toLowerCase());
  const proxies = list(env.TRUSTED_PROXIES);
  return {
    ...(headers.length ? { ipAddressHeaders: headers } : {}),
    ...(proxies.length ? { trustedProxies: proxies } : {}),
  };
}

/** A warning to log at startup when production runs without a trusted client-IP setting. */
export function clientIpWarning(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.NODE_ENV !== 'production') return null;
  const o = clientIpOptions(env);
  if (o.ipAddressHeaders || o.trustedProxies) return null;
  return 'Neither TRUSTED_PROXIES nor TRUSTED_IP_HEADERS is set. Sign-in rate limits trust a single-value x-forwarded-for header, which clients can forge if the app is reachable without your proxy. Set one of them (see apps/web/src/lib/client-ip.ts).';
}

/**
 * The client IP of a request, with the same rules Better Auth uses: a trusted header first;
 * behind trusted proxies, x-forwarded-for read from the right skipping them; otherwise
 * x-forwarded-for only when it holds a single address. Null when none can be trusted.
 */
export function requestIp(headers: Headers, env: NodeJS.ProcessEnv = process.env): string | null {
  const o = clientIpOptions(env);
  for (const h of o.ipAddressHeaders ?? []) {
    const v = headers.get(h)?.split(',')[0]?.trim();
    if (v && ipToBytes(v)) return v;
  }
  const chain = (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (o.trustedProxies?.length) {
    const proxies = parseCidrList(o.trustedProxies.join(','));
    for (let i = chain.length - 1; i >= 0; i--) {
      if (!ipToBytes(chain[i])) return null;
      if (!inAnyCidr(chain[i], proxies)) return chain[i];
    }
    return null;
  }
  if (o.ipAddressHeaders?.length) return null;
  return chain.length === 1 && ipToBytes(chain[0]) ? chain[0] : null;
}
