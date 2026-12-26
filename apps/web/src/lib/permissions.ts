/**
 * Server-side permission checks for route handlers (SPEC SEC-8).
 *
 * The proxy (src/proxy.ts) verifies the session, strips any client-sent identity headers, and
 * passes the verified user id, staff role and the role's resolved permissions (built-in or
 * custom role, ROL-1) on as request headers. Every handler under /api/admin calls
 * `requirePermission` first; a test fails if one does not.
 */
import type { StaffPermission } from '@fb/shared/permissions';
import { NextResponse } from 'next/server';
import { workInBrand } from './current-brand';

export const USER_ID_HEADER = 'x-user-id';
export const USER_ROLE_HEADER = 'x-user-role';
export const STAFF_ROLE_HEADER = 'x-user-staff-role';
/** Comma-separated staff permissions of the caller, resolved by the proxy */
export const PERMISSIONS_HEADER = 'x-user-permissions';
/** The staff member signed in as this partner (ADM-6), for the audit log */
export const IMPERSONATOR_HEADER = 'x-impersonator-id';
/** `read` or `full` while staff are signed in as a partner */
export const IMPERSONATION_MODE_HEADER = 'x-impersonation-mode';
/** Set on calls the public API passes on (API-1): the key used, and what its scopes allow */
export const API_KEY_ID_HEADER = 'x-api-key-id';
export const API_PERMISSIONS_HEADER = 'x-api-permissions';

export interface StaffContext {
  userId: string;
  staffRole: string;
}

/** The signed-in staff member, as verified by the proxy, or null. */
export function staffContext(request: Request): StaffContext | null {
  const userId = request.headers.get(USER_ID_HEADER);
  const staffRole = request.headers.get(STAFF_ROLE_HEADER);
  if (!userId || !staffRole) return null;
  return { userId, staffRole };
}

/** The caller's staff permissions (empty for partners and anonymous callers). */
export function callerPermissions(request: Request): Set<string> {
  const raw = request.headers.get(PERMISSIONS_HEADER);
  return new Set(raw ? raw.split(',') : []);
}

/** Whether the caller has a staff permission. */
export function can(request: Request, permission: StaffPermission): boolean {
  return callerPermissions(request).has(permission);
}

/**
 * Returns a 401/403 response when the caller lacks `permission`, or null when allowed:
 *
 *   const denied = requirePermission(request, 'payouts.approve');
 *   if (denied) return denied;
 */
export function requirePermission(request: Request, permission: StaffPermission): NextResponse | null {
  // The rest of the request works in the brand chosen in the back office (ROL-4)
  workInBrand(request);
  if (!request.headers.get(USER_ID_HEADER)) {
    return NextResponse.json({ error: 'Authentication required', code: 'UNAUTHENTICATED' }, { status: 401 });
  }
  if (!can(request, permission)) {
    return NextResponse.json(
      { error: 'You do not have permission to do this', code: 'FORBIDDEN', permission },
      { status: 403 },
    );
  }
  return null;
}
