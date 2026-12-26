/**
 * Sign in as a partner (ADM-6), as a Better Auth plugin so the session cookies are set the way
 * Better Auth sets them.
 *
 * - `POST /api/auth/impersonation/start` `{ affiliateId, readOnly }`: staff with
 *   `affiliates.login_as` (read-only) or `affiliates.login_as_full` (changes allowed), who have
 *   two-step sign-in and can see the partner (data scope), get a one-hour session as the
 *   partner's account owner. Their own session is kept aside in a signed cookie.
 * - `POST /api/auth/impersonation/advertiser` `{ advertiserUserId }`: staff with
 *   `network.login_as`, two-step sign-in and access to every partner get a one-hour read-only
 *   session as one of an advertiser's logins (NET-1), to see its portal as it does.
 * - `POST /api/auth/impersonation/stop`: ends either and puts the staff session back.
 *
 * Both are written to the audit log. What the session may do is decided in
 * lib/impersonation.ts (the proxy checks every request).
 */
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api';
import { deleteSessionCookie, expireCookie, setSessionCookie } from 'better-auth/cookies';
import { z } from 'zod';
import { inScope, staffPermissions, visibleAffiliateIdsFor } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { prisma } from '@/lib/prisma';

export const IMPERSONATION_MINUTES = 60;
const ADMIN_COOKIE = 'fb_staff_session';

type SessionExtras = { impersonatedBy?: string | null; impersonationReadOnly?: boolean | null };

// biome-ignore lint/suspicious/noExplicitAny: Better Auth's endpoint context type is internal
type Ctx = any;

/** Starts a sign-in-as session for the target user and keeps the staff session aside. */
async function swapIn(
  ctx: Ctx,
  current: { session: { token: string } },
  staffId: string,
  targetUserId: string,
) {
  const target = await ctx.context.internalAdapter.findUserById(targetUserId);
  if (!target) throw new APIError('NOT_FOUND', { message: 'Account not found' });
  const session = await ctx.context.internalAdapter.createSession(
    target.id,
    true,
    {
      impersonatedBy: staffId,
      impersonationReadOnly: true,
      expiresAt: new Date(Date.now() + IMPERSONATION_MINUTES * 60_000),
    },
    true,
  );
  if (!session) throw new APIError('INTERNAL_SERVER_ERROR');
  const dontRemember = await ctx.getSignedCookie(
    ctx.context.authCookies.dontRememberToken.name,
    ctx.context.secret,
  );
  const kept = ctx.context.createAuthCookie(ADMIN_COOKIE);
  deleteSessionCookie(ctx);
  await ctx.setSignedCookie(
    kept.name,
    `${current.session.token}:${dontRemember ?? ''}`,
    ctx.context.secret,
    ctx.context.authCookies.sessionToken.attributes,
  );
  await setSessionCookie(ctx, { session, user: target }, true);
}

export function impersonation(opts: { staff2faRequired: () => boolean }) {
  return {
    id: 'fb-impersonation',
    endpoints: {
      startImpersonation: createAuthEndpoint(
        '/impersonation/start',
        {
          method: 'POST',
          body: z.object({ affiliateId: z.string().min(1).max(40), readOnly: z.boolean() }),
        },
        async (ctx) => {
          const current = await getSessionFromCtx(ctx);
          if (!current) throw new APIError('UNAUTHORIZED');
          const staff = current.user as typeof current.user & {
            role?: string;
            status?: string;
            staffRole?: string | null;
          };
          if ((current.session as SessionExtras).impersonatedBy)
            throw new APIError('BAD_REQUEST', { message: 'You are already signed in as a partner' });
          if (staff.role !== 'ADMIN' || staff.status !== 'ACTIVE') throw new APIError('FORBIDDEN');
          const permissions = await staffPermissions(staff.staffRole);
          const needed = ctx.body.readOnly ? 'affiliates.login_as' : 'affiliates.login_as_full';
          if (!permissions.has(needed))
            throw new APIError('FORBIDDEN', {
              message: ctx.body.readOnly
                ? 'You do not have permission to sign in as partners'
                : 'You may only sign in as partners read-only',
            });
          if (
            opts.staff2faRequired() &&
            !staff.twoFactorEnabled &&
            !(await prisma.passkey.count({ where: { userId: staff.id } }))
          )
            throw new APIError('FORBIDDEN', { message: 'Turn on two-step sign-in first' });

          const affiliate = await prisma.affiliate.findUnique({
            where: { id: ctx.body.affiliateId },
            select: { id: true, userId: true, status: true, user: { select: { name: true } } },
          });
          if (!affiliate || !inScope(await visibleAffiliateIdsFor(staff.id), affiliate.id))
            throw new APIError('NOT_FOUND', { message: 'Partner not found' });
          if (affiliate.status !== 'ACTIVE')
            throw new APIError('BAD_REQUEST', { message: 'Only active partners can be signed in as' });
          const target = await ctx.context.internalAdapter.findUserById(affiliate.userId);
          if (!target) throw new APIError('NOT_FOUND', { message: 'Partner not found' });

          const session = await ctx.context.internalAdapter.createSession(
            target.id,
            true,
            {
              impersonatedBy: staff.id,
              impersonationReadOnly: ctx.body.readOnly,
              expiresAt: new Date(Date.now() + IMPERSONATION_MINUTES * 60_000),
            },
            true,
          );
          if (!session) throw new APIError('INTERNAL_SERVER_ERROR');

          const dontRemember = await ctx.getSignedCookie(
            ctx.context.authCookies.dontRememberToken.name,
            ctx.context.secret,
          );
          const kept = ctx.context.createAuthCookie(ADMIN_COOKIE);
          deleteSessionCookie(ctx);
          await ctx.setSignedCookie(
            kept.name,
            `${current.session.token}:${dontRemember ?? ''}`,
            ctx.context.secret,
            ctx.context.authCookies.sessionToken.attributes,
          );
          await setSessionCookie(ctx, { session, user: target }, true);
          await logAuditAction({
            actorId: staff.id,
            action: 'partner.login_as_started',
            objectType: 'AFFILIATE',
            objectId: affiliate.id,
            payload: { readOnly: ctx.body.readOnly, minutes: IMPERSONATION_MINUTES },
            request: ctx.request,
          });
          return ctx.json({ ok: true, readOnly: ctx.body.readOnly });
        },
      ),

      startAdvertiserImpersonation: createAuthEndpoint(
        '/impersonation/advertiser',
        { method: 'POST', body: z.object({ advertiserUserId: z.string().min(1).max(40) }) },
        async (ctx) => {
          const current = await getSessionFromCtx(ctx);
          if (!current) throw new APIError('UNAUTHORIZED');
          const staff = current.user as typeof current.user & {
            role?: string;
            status?: string;
            staffRole?: string | null;
          };
          if ((current.session as SessionExtras).impersonatedBy)
            throw new APIError('BAD_REQUEST', { message: 'You are already signed in as someone else' });
          if (staff.role !== 'ADMIN' || staff.status !== 'ACTIVE') throw new APIError('FORBIDDEN');
          if (!(await staffPermissions(staff.staffRole)).has('network.login_as'))
            throw new APIError('FORBIDDEN', {
              message: 'You do not have permission to sign in as advertisers',
            });
          if (
            opts.staff2faRequired() &&
            !staff.twoFactorEnabled &&
            !(await prisma.passkey.count({ where: { userId: staff.id } }))
          )
            throw new APIError('FORBIDDEN', { message: 'Turn on two-step sign-in first' });
          // Network data spans every partner: staff limited to some partners cannot open it
          if ((await visibleAffiliateIdsFor(staff.id)) !== null)
            throw new APIError('FORBIDDEN', {
              message: 'This needs access to every partner. Your data scope covers only some of them.',
            });
          const login = await prisma.advertiserUser.findUnique({
            where: { id: ctx.body.advertiserUserId },
            select: {
              userId: true,
              advertiser: { select: { id: true, brandId: true } },
              user: { select: { status: true, role: true } },
            },
          });
          const me = await prisma.user.findUnique({
            where: { id: staff.id },
            select: { staffBrandIds: true },
          });
          const brands = me?.staffBrandIds ?? [];
          if (!login || (brands.length > 0 && !brands.includes(login.advertiser.brandId)))
            throw new APIError('NOT_FOUND', { message: 'Advertiser login not found' });
          if (login.user.role !== 'ADVERTISER' || login.user.status !== 'ACTIVE')
            throw new APIError('BAD_REQUEST', {
              message: 'Only active advertiser logins can be signed in as',
            });
          await swapIn(ctx, current, staff.id, login.userId);
          await logAuditAction({
            actorId: staff.id,
            action: 'advertiser.login_as_started',
            objectType: 'ADVERTISER',
            objectId: login.advertiser.id,
            payload: {
              readOnly: true,
              minutes: IMPERSONATION_MINUTES,
              advertiserUserId: ctx.body.advertiserUserId,
            },
            request: ctx.request,
          });
          return ctx.json({ ok: true, readOnly: true });
        },
      ),

      stopImpersonation: createAuthEndpoint('/impersonation/stop', { method: 'POST' }, async (ctx) => {
        const current = await getSessionFromCtx(ctx);
        if (!current) throw new APIError('UNAUTHORIZED');
        const staffId = (current.session as SessionExtras).impersonatedBy;
        if (!staffId) throw new APIError('BAD_REQUEST', { message: 'You are not signed in as someone else' });
        const keptCookie = ctx.context.createAuthCookie(ADMIN_COOKIE);
        const kept = await ctx.getSignedCookie(keptCookie.name, ctx.context.secret);
        await ctx.context.internalAdapter.deleteSession(current.session.token);
        const asAdvertiser = await prisma.advertiserUser.findUnique({
          where: { userId: current.user.id },
          select: { advertiserId: true },
        });
        const affiliate = asAdvertiser
          ? null
          : await prisma.affiliate.findFirst({ where: { userId: current.user.id }, select: { id: true } });
        await logAuditAction({
          actorId: staffId,
          action: asAdvertiser ? 'advertiser.login_as_ended' : 'partner.login_as_ended',
          objectType: asAdvertiser ? 'ADVERTISER' : 'AFFILIATE',
          objectId: asAdvertiser?.advertiserId ?? affiliate?.id ?? current.user.id,
          request: ctx.request,
        });
        const [token, dontRemember] = (typeof kept === 'string' ? kept : '').split(':');
        const staffSession = token ? await ctx.context.internalAdapter.findSession(token) : null;
        expireCookie(ctx, keptCookie);
        if (!staffSession || staffSession.user.id !== staffId) {
          // The staff session ended meanwhile: they sign in again
          deleteSessionCookie(ctx);
          return ctx.json({ ok: true, signedOut: true, backTo: '/login' });
        }
        await setSessionCookie(ctx, staffSession, !!dontRemember);
        return ctx.json({
          ok: true,
          signedOut: false,
          backTo: asAdvertiser
            ? `/admin/network/advertisers/${asAdvertiser.advertiserId}`
            : affiliate
              ? `/admin/partners/${affiliate.id}?tab=access`
              : '/admin/partners',
        });
      }),
    },
  } satisfies BetterAuthPlugin;
}
