/**
 * What staff may do while signed in as a partner (ADM-6). The proxy asks for every request
 * made with a sign-in-as session.
 *
 * - Read-only: look at everything the partner sees; change nothing.
 * - Full: act for the partner (links, campaigns, postbacks, settings...), but never the
 *   partner's own security or money: password, two-step sign-in, passkeys, email, payout
 *   methods, payout requests, team members, and data export or erasure.
 */

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Always allowed: ending the sign-in-as, signing out, reading the session. */
const ALWAYS = [
  '/api/auth/impersonation/stop',
  '/api/auth/sign-out',
  '/api/auth/get-session',
  '/api/auth/me',
];

/** Never, in either mode (any method). */
const NEVER = ['/api/affiliate/privacy', '/account', '/api/notifications/push'];

/** Never changed in full mode either. */
const OWNER_ONLY_WRITES = [
  '/api/auth/',
  '/api/affiliate/payout-accounts',
  '/api/affiliate/payment-request',
  '/api/affiliate/team',
  '/api/affiliate/generate-code',
  // A key made now would keep working after the staff member has left the account
  '/api/affiliate/api-keys',
  // The partner's own notifications: read state, choices and language
  '/api/notifications',
];

const under = (path: string, prefix: string) =>
  path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);

/** Why the request is refused, or null when it may go ahead. */
export function impersonationBlocks(method: string, path: string, readOnly: boolean): string | null {
  if (ALWAYS.some((p) => path === p)) return null;
  if (NEVER.some((p) => under(path, p)))
    return 'Not available while signed in as a partner: this is the partner’s own account security or data.';
  if (READ.has(method.toUpperCase())) return null;
  if (readOnly) return 'Read-only: you are viewing as this partner and cannot change anything.';
  if (OWNER_ONLY_WRITES.some((p) => under(path, p)))
    return 'Only the partner can change this: sign-in, payout methods, payout requests, team members and API keys.';
  return null;
}
