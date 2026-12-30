import { ipPrefix } from '@fb/shared/ip';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { staffPermissions } from '@/lib/access';
import { adminPagePermission } from '@/lib/admin-access';
import { appsCspFor } from '@/lib/apps-settings';
import { logAuditAction } from '@/lib/audit';
import { auth, staff2faRequired } from '@/lib/auth';
import { BRAND_COOKIE, brandList, resolveBrand } from '@/lib/brands';
import { requestIp } from '@/lib/client-ip';
import { BRAND_HEADER } from '@/lib/current-brand';
import { impersonationBlocks } from '@/lib/impersonation';
import {
  API_KEY_ID_HEADER,
  API_PERMISSIONS_HEADER,
  IMPERSONATION_MODE_HEADER,
  IMPERSONATOR_HEADER,
  PERMISSIONS_HEADER,
  STAFF_ROLE_HEADER,
  USER_ID_HEADER,
  USER_ROLE_HEADER,
} from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import {
  appOrigin,
  contentSecurityPolicy,
  HSTS,
  isCrossSiteWrite,
  isHttps,
  searchEnginesAllowed,
} from '@/lib/security-headers';
import { STAFF_ACCESS_CODE, STAFF_ACCESS_MESSAGE, staffMayUse } from '@/lib/staff-access';

/** Identity headers set by this proxy. Never trust a client-supplied copy. */
const IDENTITY_HEADERS = [
  USER_ID_HEADER,
  USER_ROLE_HEADER,
  STAFF_ROLE_HEADER,
  PERMISSIONS_HEADER,
  IMPERSONATOR_HEADER,
  IMPERSONATION_MODE_HEADER,
  API_KEY_ID_HEADER,
  API_PERMISSIONS_HEADER,
  BRAND_HEADER,
] as const;

export type Area = 'admin' | 'affiliate' | 'advertiser' | 'session' | null;

export function areaOf(pathname: string): Area {
  if (
    pathname.startsWith('/api/admin') ||
    pathname.startsWith('/admin') ||
    pathname.startsWith('/api/test')
  ) {
    return 'admin';
  }
  if (pathname.startsWith('/api/affiliate') || pathname.startsWith('/affiliate')) return 'affiliate';
  // An advertiser's own portal (NET-1)
  if (
    pathname === '/advertiser' ||
    pathname.startsWith('/advertiser/') ||
    pathname === '/api/advertiser' ||
    pathname.startsWith('/api/advertiser/')
  )
    return 'advertiser';
  if (
    pathname === '/api/auth/me' ||
    pathname.startsWith('/account') ||
    pathname === '/api/notifications' ||
    pathname.startsWith('/api/notifications/') ||
    // A partner's brands (ROL-4): open to anyone signed in, a partner of this brand or not
    pathname === '/api/brands' ||
    pathname.startsWith('/api/brands/')
  )
    return 'session';
  return null;
}

/**
 * All an advertiser account may open outside its own portal: who is signed in, and its own
 * password, two-step sign-in and passkeys. Every staff and partner route refuses it (NET-1).
 */
export function advertiserMayUse(pathname: string): boolean {
  return (
    pathname === '/api/auth/me' ||
    pathname === '/account/security' ||
    pathname.startsWith('/account/security/')
  );
}

/** Where a signed-in staff member without 2FA may still go (to set it up). */
export const TWO_FACTOR_SETUP_PATH = '/account/security';

function deny(request: NextRequest, status: 401 | 403, message: string, code?: string) {
  if (request.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json({ error: message, code }, { status });
  }
  const url = new URL('/login', request.url);
  url.searchParams.set('next', request.nextUrl.pathname);
  return NextResponse.redirect(url);
}

/** Creatives and content-kit banners, which are files, not pages */
const SERVED_FILE = /^\/(?:cr|ck)\/|^\/api\/(?:affiliate|admin)\/content-kit\/(?:items\/)?[^/]+\/banner$/;
const FILE_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";

/** Lets the request through with the identity headers set (or removed) and the page's CSP. */
function pass(headers: Headers, csp: string) {
  headers.set('content-security-policy', csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export async function proxy(request: NextRequest) {
  const res = await route(request);
  // Staging is not for search engines: every answer says so, pages, APIs and files alike
  if (!searchEnginesAllowed()) res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  // HTTPS only from now on, decided as the app runs (the build does not know the address)
  if (isHttps()) res.headers.set('Strict-Transport-Security', HSTS);
  return res;
}

async function route(request: NextRequest) {
  // 1. Always strip identity headers sent by the client (prevents spoofing on any route).
  const headers = new Headers(request.headers);
  for (const h of IDENTITY_HEADERS) headers.delete(h);
  headers.delete('x-nonce');

  const { pathname } = request.nextUrl;
  // The brand of the request (ROL-4), for everything after: the portal address or the partner's
  // choice; in the back office the staff member's brand switch, checked below against the brands
  // they may work in
  const brands = await brandList(prisma);
  const cookieBrand = request.cookies.get(BRAND_COOKIE)?.value;
  let brandId = resolveBrand(brands, {
    area: 'other',
    host: request.headers.get('host'),
    cookie: cookieBrand,
  });
  headers.set(BRAND_HEADER, brandId);

  // 2. A browser on another site may not change data here (CSRF, SEC-4).
  if (isCrossSiteWrite(request.method, pathname, request.headers, [appOrigin(), request.nextUrl.origin])) {
    return NextResponse.json({ error: 'Cross-site request refused', code: 'CROSS_SITE' }, { status: 403 });
  }

  // A fresh nonce per request for the Content Security Policy; Next puts it on its own scripts
  const nonce = btoa(crypto.randomUUID());
  headers.set('x-nonce', nonce);
  // Files we serve (creatives, content-kit banners) get the strictest policy: they run nothing
  // Third-party apps (APP-1) widen the policy only on pages where one of them may load
  const extra =
    SERVED_FILE.test(pathname) || pathname.startsWith('/api/')
      ? undefined
      : await appsCspFor(prisma, brandId, pathname);
  const csp = SERVED_FILE.test(pathname)
    ? FILE_CSP
    : contentSecurityPolicy(nonce, { dev: process.env.NODE_ENV !== 'production', https: isHttps(), extra });

  const area = areaOf(pathname);
  // Sign-in-as checks every write, also to Better Auth's own routes (password, 2FA, passkeys)
  const authApi = pathname.startsWith('/api/auth/');
  if (!area && !authApi) return pass(headers, csp);

  // 3. Verify the Better Auth session (database-backed, httpOnly cookie).
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
  if (!session && authApi && !area) return pass(headers, csp);
  if (!session) return deny(request, 401, 'Authentication required');

  // Staff, also while signed in as a partner, only from approved addresses (ROL-6). They can
  // still sign out, and see who is signed in.
  const isStaff =
    (session.user as { role?: string }).role === 'ADMIN' ||
    !!(session.session as { impersonatedBy?: string | null }).impersonatedBy;
  if (
    isStaff &&
    !['/api/auth/sign-out', '/api/auth/get-session'].includes(pathname) &&
    !(await staffMayUse(request.headers))
  ) {
    if (pathname.startsWith('/api/'))
      return NextResponse.json({ error: STAFF_ACCESS_MESSAGE, code: STAFF_ACCESS_CODE }, { status: 403 });
    return NextResponse.redirect(new URL('/login?refused=address', request.url));
  }

  // Staff signed in as a partner (ADM-6): read-only blocks every change; full mode still blocks
  // the partner's password, two-step sign-in, passkeys, payout methods, team and data erasure
  const s = session.session as typeof session.session & {
    impersonatedBy?: string | null;
    impersonationReadOnly?: boolean | null;
  };
  if (s.impersonatedBy) {
    const blocked = impersonationBlocks(request.method, pathname, !!s.impersonationReadOnly);
    if (blocked) {
      if (pathname.startsWith('/api/'))
        return NextResponse.json({ error: blocked, code: 'IMPERSONATION' }, { status: 403 });
      const home = (session.user as { role?: string }).role === 'ADVERTISER' ? '/advertiser' : '/affiliate';
      return NextResponse.redirect(new URL(home, request.url));
    }
    headers.set(IMPERSONATOR_HEADER, s.impersonatedBy);
    headers.set(IMPERSONATION_MODE_HEADER, s.impersonationReadOnly ? 'read' : 'full');
    // Every change made while signed in as the partner is in the audit log, under the staff member
    if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const ip = requestIp(request.headers);
      await logAuditAction({
        actorId: s.impersonatedBy,
        action: 'partner.login_as_change',
        objectType: 'USER',
        objectId: session.user.id,
        payload: { method: request.method, path: pathname, onBehalfOfUserId: session.user.id },
        ipPrefix: ip ? ipPrefix(ip) : null,
        userAgent: request.headers.get('user-agent')?.slice(0, 512) ?? null,
      });
    }
  }
  if (!area) return pass(headers, csp);

  const user = session.user as typeof session.user & {
    role?: string;
    status?: string;
    staffRole?: string | null;
  };
  const role = String(user.role ?? '');
  const staffRole = role === 'ADMIN' && user.staffRole ? user.staffRole : null;
  const permissions = staffRole ? await staffPermissions(staffRole) : new Set<string>();
  if (user.status !== 'ACTIVE') return deny(request, 403, 'Account is not active');

  // 4. Staff must have two-step sign-in (an authenticator app or a passkey, BEY-20) before
  //    using anything else.
  if (
    role === 'ADMIN' &&
    !user.twoFactorEnabled &&
    staff2faRequired() &&
    pathname !== '/api/auth/me' &&
    !(await prisma.passkey.count({ where: { userId: user.id } }))
  ) {
    if (!pathname.startsWith(TWO_FACTOR_SETUP_PATH)) {
      if (pathname.startsWith('/api/')) {
        return NextResponse.json(
          {
            error: 'Two-factor authentication must be enabled for staff accounts',
            code: 'TWO_FACTOR_REQUIRED',
          },
          { status: 403 },
        );
      }
      const url = new URL(TWO_FACTOR_SETUP_PATH, request.url);
      url.searchParams.set('required', '1');
      return NextResponse.redirect(url);
    }
  }

  // 5. Role checks. An advertiser only ever reaches its own portal and its own sign-in settings.
  if (role === 'ADVERTISER' && area !== 'advertiser' && !advertiserMayUse(pathname)) {
    if (pathname.startsWith('/api/'))
      return NextResponse.json(
        { error: 'Not available to advertiser accounts', code: 'ADVERTISER_ACCOUNT' },
        { status: 403 },
      );
    return NextResponse.redirect(new URL('/advertiser', request.url));
  }
  if (area === 'advertiser' && role !== 'ADVERTISER') return deny(request, 403, 'Advertiser access required');
  if (area === 'admin' && role !== 'ADMIN') return deny(request, 403, 'Admin access required');
  if (area === 'admin' && (!staffRole || permissions.size === 0)) {
    return deny(
      request,
      403,
      'This staff account has no role yet. Ask a super admin to assign one.',
      'NO_STAFF_ROLE',
    );
  }

  // 6. Back-office pages the staff role cannot open go back to the dashboard. (APIs check
  //    their own permission in each route handler: see lib/permissions.ts.)
  if (area === 'admin' && !pathname.startsWith('/api/')) {
    const needed = adminPagePermission(pathname);
    if (needed && !permissions.has(needed)) {
      const url = new URL('/admin', request.url);
      url.searchParams.set('denied', pathname);
      return NextResponse.redirect(url);
    }
  }
  if (area === 'affiliate' && role !== 'AFFILIATE' && role !== 'ADMIN') {
    return deny(request, 403, 'Affiliate access required');
  }

  // The back office works in the brand chosen with the brand switch, among the staff member's brands
  if (area === 'admin') {
    const me = await prisma.user.findUnique({ where: { id: user.id }, select: { staffBrandIds: true } });
    brandId = resolveBrand(brands, {
      area: 'admin',
      host: null,
      cookie: cookieBrand,
      staffAllowed: me?.staffBrandIds ?? [],
    });
    headers.set(BRAND_HEADER, brandId);
  }

  // 7. Pass the verified identity to route handlers as REQUEST headers.
  headers.set(USER_ID_HEADER, user.id);
  headers.set(USER_ROLE_HEADER, role);
  if (staffRole) {
    headers.set(STAFF_ROLE_HEADER, staffRole);
    headers.set(PERMISSIONS_HEADER, [...permissions].join(','));
  }
  return pass(headers, csp);
}

export const config = {
  // Run on everything except Next's own build files and the files in public/ (the logos and the
  // service worker), so spoofed identity and brand headers are always removed. Skipping every
  // name that ends like a picture let /partners/x.png or /advertiser/x.png past it (step 5.2).
  matcher: ['/((?!_next/static/|_next/image|favicon\\.ico$|brand/|sw\\.js$).*)'],
};
