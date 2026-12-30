/**
 * Browser security for the portal (SPEC SEC-4):
 *
 * - a Content Security Policy with a fresh nonce per page: only the app's own scripts run (the
 *   proxy sets it; Next adds the nonce to its scripts), no plugins, no framing by other sites;
 * - fixed headers on every response (next.config.ts): no MIME sniffing, no framing, a strict
 *   referrer, no camera/microphone/location, and HSTS when the app is served over HTTPS;
 * - a cross-site request check for API calls that change data (CSRF): a browser request from
 *   another site is refused. Session cookies are also httpOnly, SameSite=Lax and Secure on HTTPS.
 */

/** The app's public origin (BETTER_AUTH_URL / NEXT_PUBLIC_APP_URL), e.g. https://partners.example.com */
export function appOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.BETTER_AUTH_URL || env.NEXT_PUBLIC_APP_URL || 'http://localhost:3100';
  try {
    return new URL(url).origin;
  } catch {
    return 'http://localhost:3100';
  }
}

export const isHttps = (env: NodeJS.ProcessEnv = process.env) => appOrigin(env).startsWith('https:');

/**
 * The policy of a page. `extra` adds addresses per directive for the third-party apps that are on
 * for that page (APP-1); with every app off it is empty and nothing outside may load.
 */
export function contentSecurityPolicy(
  nonce: string,
  opts: { dev: boolean; https: boolean; extra?: Partial<Record<string, string[]>> },
): string {
  const more = (directive: string) => {
    const v = opts.extra?.[directive];
    return v?.length ? ` ${v.join(' ')}` : '';
  };
  return [
    "default-src 'self'",
    // 'strict-dynamic': scripts loaded by the app's own (nonced) scripts may run; nothing else
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${opts.dev ? " 'unsafe-eval'" : ''}${more('script-src')}`,
    // Component libraries set inline styles; styles cannot run code
    `style-src 'self' 'unsafe-inline'${more('style-src')}`,
    // Programs can show their logo from another host
    `img-src 'self' data: blob: https:${more('img-src')}`,
    `font-src 'self' data:${more('font-src')}`,
    `connect-src 'self'${opts.dev ? ' ws:' : ''}${more('connect-src')}`,
    ...(opts.extra?.['media-src']?.length ? [`media-src 'self'${more('media-src')}`] : []),
    // The service worker (public/sw.js: web push, BEY-16) and the app manifest
    "worker-src 'self'",
    "manifest-src 'self'",
    `frame-src 'self'${more('frame-src')}`,
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(opts.https ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

/**
 * Whether search engines may index this copy of the system: production and local development do;
 * staging (any other `DEPLOYMENT_ENVIRONMENT`) asks them to keep out, so test data is never found.
 */
export function searchEnginesAllowed(env: Record<string, string | undefined> = process.env): boolean {
  const name = env.DEPLOYMENT_ENVIRONMENT?.trim();
  return !name || name === 'production';
}

/**
 * HSTS: browsers keep to HTTPS for two years. Sent by src/proxy.ts when the app's address is HTTPS
 * as it runs (6.58): next.config's headers are fixed when the image is built, and one image serves
 * staging and production with the address given only at run time, so it was never sent.
 */
export const HSTS = 'max-age=63072000; includeSubDomains';

/** Headers for every response, pages, APIs and files alike (HSTS: see HSTS above). */
export function staticSecurityHeaders(https: boolean): { key: string; value: string }[] {
  return [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    },
    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
    ...(https ? [{ key: 'Strict-Transport-Security', value: HSTS }] : []),
  ];
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/**
 * Called by other servers, not by a signed-in browser: no cross-site check. The public API
 * (/api/v1) reads only the key in the Authorization header, never the session cookie.
 */
const SERVER_TO_SERVER = ['/api/webhook/', '/api/track/', '/api/v1/'];

/**
 * True when a browser request from another site tries to change data (CSRF). Requests without
 * Origin and Sec-Fetch-Site headers come from servers and scripts, not browsers, and carry no
 * session cookie by accident; they pass (each route still checks the session or its key).
 * Better Auth checks its own routes (/api/auth/...) against the same origin.
 */
export function isCrossSiteWrite(
  method: string,
  pathname: string,
  headers: { get(name: string): string | null },
  allowedOrigins: readonly string[],
): boolean {
  if (!UNSAFE_METHODS.has(method.toUpperCase()) || !pathname.startsWith('/api/')) return false;
  if (SERVER_TO_SERVER.some((p) => pathname.startsWith(p))) return false;
  const origin = headers.get('origin');
  if (origin && origin !== 'null') return !allowedOrigins.includes(origin);
  if (origin === 'null') return true;
  const site = headers.get('sec-fetch-site');
  return site === 'cross-site' || site === 'same-site';
}
