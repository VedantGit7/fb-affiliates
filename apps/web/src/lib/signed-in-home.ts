/**
 * Where someone who is still signed in goes when they open the site's address or the sign-in
 * page: their home (or the page they asked for), instead of the sign-in form. Without this the
 * form showed after every browser restart although the 7-day sign-in was still valid.
 *
 * Null (show the form) when there is no session, the account is not active, or staff are away
 * from the approved addresses (ROL-6): the proxy sends those to the sign-in page, so sending them
 * on again would loop.
 */
import { headers as nextHeaders } from 'next/headers';
import { auth } from '@/lib/auth';
import { landingFor } from '@/lib/safe-next';
import { staffMayUse } from '@/lib/staff-access';

export async function signedInHome(next?: string | null): Promise<string | null> {
  const headers = await nextHeaders();
  const session = await auth.api.getSession({ headers }).catch(() => null);
  if (!session) return null;
  const user = session.user as { role?: string; status?: string };
  if (user.status !== 'ACTIVE') return null;
  const isStaff =
    user.role === 'ADMIN' || !!(session.session as { impersonatedBy?: string | null }).impersonatedBy;
  if (isStaff && !(await staffMayUse(new Headers(headers)))) return null;
  return landingFor(user.role, next);
}
