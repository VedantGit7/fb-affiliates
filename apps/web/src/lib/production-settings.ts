/**
 * Settings a production web server must not run without (step 5.2). Each was a way to run an
 * install that looks fine and is not safe; the server now refuses to start and names the setting.
 *
 * - The app's public address (BETTER_AUTH_URL): cookies, the cross-site check and links in emails
 *   follow it. Over HTTPS, except on this machine (tests of the production images).
 * - How to find the visitor's address (TRUSTED_PROXIES or TRUSTED_IP_HEADERS): without it every
 *   visitor shares one sign-in limit, so anyone can lock everybody out (OPEN-ITEMS 3.2).
 * - Whether uploads are checked for viruses (UPLOAD_SCAN=clamav, or off on purpose): unset, partners'
 *   documents would be kept unchecked without anyone having decided so.
 * - The sign-in secret (BETTER_AUTH_SECRET): at least 32 characters (`openssl rand -hex 32`).
 * - On a real (not local) address: cookies marked Secure (COOKIE_SECURE not false) and staff
 *   signing in with a second step (STAFF_2FA_REQUIRED not false).
 */
import { clientIpOptions } from './client-ip';

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

export function productionSettingProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const problems: string[] = [];
  const url = env.BETTER_AUTH_URL || env.NEXT_PUBLIC_APP_URL;
  let parsed: URL | null = null;
  try {
    parsed = url ? new URL(url) : null;
  } catch {
    parsed = null;
  }
  if (!parsed)
    problems.push('BETTER_AUTH_URL: set it to the app’s public address, e.g. https://partners.example.com');
  else if (parsed.protocol !== 'https:' && !LOCAL.has(parsed.hostname))
    problems.push(`BETTER_AUTH_URL: ${parsed.origin} must use https`);
  if ((env.BETTER_AUTH_SECRET ?? '').length < 32)
    problems.push('BETTER_AUTH_SECRET: at least 32 random characters, e.g. from openssl rand -hex 32');
  const real = !!parsed && !LOCAL.has(parsed.hostname);
  if (real && parsed?.protocol === 'https:' && env.COOKIE_SECURE === 'false')
    problems.push(
      'COOKIE_SECURE: leave it unset (or true) on an https address, so cookies never travel unencrypted',
    );
  if (real && env.STAFF_2FA_REQUIRED === 'false')
    problems.push(
      'STAFF_2FA_REQUIRED: staff must sign in with a second step on a real address; leave it unset',
    );
  const ip = clientIpOptions(env);
  if (!ip.ipAddressHeaders && !ip.trustedProxies)
    problems.push(
      'TRUSTED_PROXIES or TRUSTED_IP_HEADERS: say how to find the visitor’s address (your proxies’ ranges, or the header your edge sets, e.g. cf-connecting-ip); without it everyone shares one sign-in limit',
    );
  const scan = (env.UPLOAD_SCAN ?? '').toLowerCase();
  if (scan !== 'clamav' && scan !== 'off')
    problems.push(
      'UPLOAD_SCAN: clamav to check uploads for viruses (CLAMAV_HOST, CLAMAV_PORT), or off on purpose',
    );
  return problems;
}
