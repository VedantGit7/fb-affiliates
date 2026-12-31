/**
 * Authentication: Better Auth (spec/STACK.md; SPEC SEC-3, SEC-4, ROL).
 *
 * - Email + password (Argon2id; old bcrypt hashes still verify).
 * - Email one-time code sign-in. Not allowed for staff or for users with 2FA,
 *   because that path would skip the second factor.
 * - TOTP two-factor with backup codes. Staff (ADMIN) must enable it
 *   (enforced in proxy.ts unless STAFF_2FA_REQUIRED=false).
 * - Sessions in httpOnly cookies stored in the database (sessions table).
 * - Only ACTIVE users can start a session (pending applicants and suspended users cannot).
 * - Staff can be limited to approved addresses (lib/staff-access.ts, ROL-6).
 * - Rate limits are kept in the database (shared by every instance, SEC-6); sessions keep only a
 *   shortened IP (SEC-7); staff sign-ins and security changes go to the audit log (SEC-5).
 * - Codes, reset and invite links are sent at once and never stored (@fb/mail sendEmailNow).
 */

import { createHash } from 'node:crypto';
import { passkey } from '@better-auth/passkey';
import { hitRateLimit } from '@fb/db';
import { sendEmailNow } from '@fb/mail';
import { ipPrefix } from '@fb/shared/ip';
import { logger } from '@fb/telemetry/log';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { logAuditAction } from '@/lib/audit';
import { clientIpOptions, clientIpWarning } from '@/lib/client-ip';
import { impersonation } from '@/lib/impersonation-plugin';
import { inviteLinkHours, stretchInviteLink } from '@/lib/invite-link';
import { hashPassword, verifyPassword } from '@/lib/password';
import { prisma } from '@/lib/prisma';
import { sessionCookies } from '@/lib/session-cookies';
import { linkKey, recordSignIn } from '@/lib/sign-in-record';
import { logStaffRefused, STAFF_ACCESS_CODE, STAFF_ACCESS_MESSAGE, staffMayUse } from '@/lib/staff-access';

export const APP_NAME = 'Funded Beyond Partners';

export function cookieSecure(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.NODE_ENV === 'production';
}

/** Where a staff invite link lands (Better Auth adds the token). `invite=1` selects the invite email. */
export const STAFF_INVITE_REDIRECT = '/reset-password?invite=1';
/** Where a partner added by staff lands to choose their password (also the worker's reminder). */
export { PARTNER_INVITE_REDIRECT } from '@fb/shared/partners';
/** Where a partner's team member lands to choose their password (PRT-13). */
export const TEAM_INVITE_REDIRECT = '/reset-password?invite=team';
/** Where an advertiser login made by staff lands to choose its password (NET-1). */
export const ADVERTISER_INVITE_REDIRECT = '/reset-password?invite=advertiser';
/** A new password link staff sent from the sign-in check (6.71); it works as long as an invitation */
export const STAFF_RESET_REDIRECT = '/reset-password?invite=staff_reset';

/** Which email a password link goes out as, from the page it lands on. */
function passwordEmailKind(
  url: string,
):
  | 'staff_invite'
  | 'partner_invite'
  | 'team_invite'
  | 'advertiser_invite'
  | 'password_link_by_staff'
  | 'password_reset' {
  const callback = new URL(url).searchParams.get('callbackURL') ?? '';
  const invite = new URL(callback, 'http://x').searchParams.get('invite');
  return invite === '1'
    ? 'staff_invite'
    : invite === 'partner'
      ? 'partner_invite'
      : invite === 'team'
        ? 'team_invite'
        : invite === 'advertiser'
          ? 'advertiser_invite'
          : invite === 'staff_reset'
            ? 'password_link_by_staff'
            : 'password_reset';
}

/** The advertiser a login was made for, for the invite email. */
async function advertiserName(userId: string): Promise<string> {
  const a = await prisma.advertiserUser.findUnique({
    where: { userId },
    select: { advertiser: { select: { name: true, companyName: true } } },
  });
  return a ? (a.advertiser.companyName ?? a.advertiser.name) : '';
}

/** The partner account a team member was invited to, for the invite email. */
async function teamAccountName(userId: string): Promise<string> {
  const m = await prisma.affiliateMember.findUnique({
    where: { userId },
    select: { affiliate: { select: { companyName: true, user: { select: { name: true } } } } },
  });
  return m ? (m.affiliate.companyName ?? m.affiliate.user.name) : '';
}

export function staff2faRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.STAFF_2FA_REQUIRED !== 'false';
}

/** Users who must not sign in with an email code alone. */
async function emailCodeRecipient(email: string): Promise<{ blocked: boolean; userId?: string }> {
  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase().trim() },
    select: { id: true, role: true, twoFactorEnabled: true },
  });
  return {
    blocked: !!user && (user.role === 'ADMIN' || user.twoFactorEnabled),
    userId: user?.id,
  };
}

/** Better Auth endpoints whose success is written to the audit log. */
const AUDITED_AUTH_PATHS: Record<string, string> = {
  '/two-factor/enable': 'auth.two_factor_enabled',
  '/two-factor/disable': 'auth.two_factor_disabled',
  '/change-password': 'auth.password_changed',
  '/passkey/verify-registration': 'auth.passkey_added',
  '/passkey/delete-passkey': 'auth.passkey_removed',
  '/two-factor/generate-backup-codes': 'auth.backup_codes_renewed',
};

const ipWarning = clientIpWarning();
if (ipWarning) logger('auth').warn(ipWarning);

/**
 * `next build` loads route modules to collect page data, which constructs this object.
 * The build never signs anything, so a placeholder is used in that phase only. At runtime a
 * missing secret makes Better Auth refuse to start in production, which is what we want.
 */
function authSecret(): string | undefined {
  if (process.env.BETTER_AUTH_SECRET) return process.env.BETTER_AUTH_SECRET;
  if (process.env.NEXT_PHASE === 'phase-production-build')
    return 'build-phase-only-placeholder-never-used-at-runtime';
  return undefined;
}

const appUrl = process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3100';

export const auth = betterAuth({
  appName: APP_NAME,
  baseURL: appUrl,
  secret: authSecret(),
  trustedOrigins: [appUrl],
  database: prismaAdapter(prisma, { provider: 'postgresql' }),

  advanced: {
    // Our tables use database-generated cuid ids
    database: { generateId: false },
    useSecureCookies: cookieSecure(),
    // Client IP for rate limits and session records: TRUSTED_PROXIES / TRUSTED_IP_HEADERS (lib/client-ip.ts)
    ipAddress: clientIpOptions(),
  },

  user: {
    fields: { image: 'profilePicture' },
    additionalFields: {
      role: { type: 'string', input: false, defaultValue: 'AFFILIATE' },
      status: { type: 'string', input: false, defaultValue: 'PENDING' },
      // Staff role key (@fb/shared/permissions); null for affiliates. Read from the database on
      // every request (no session cookie cache), so a role change applies at once.
      staffRole: { type: 'string', input: false, required: false },
    },
  },

  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // refresh daily while in use
    additionalFields: {
      // Staff signed in as this partner (ADM-6); set only by the impersonation plugin
      impersonatedBy: { type: 'string', input: false, required: false },
      impersonationReadOnly: { type: 'boolean', input: false, required: false, defaultValue: false },
    },
  },

  emailAndPassword: {
    enabled: true,
    // Sign-up goes through /api/auth/register (it also creates the affiliate profile)
    disableSignUp: true,
    autoSignIn: false,
    minPasswordLength: 10,
    maxPasswordLength: 128,
    revokeSessionsOnPasswordReset: true,
    password: {
      hash: hashPassword,
      verify: ({ hash, password }) => verifyPassword(password, hash),
    },
    sendResetPassword: async ({ user, url, token }, request) => {
      const kind = passwordEmailKind(url);
      // An invitation (a partner, staff, a partner's team member or an advertiser's login) works as
      // long as staff chose (lib/invite-link), not a reset link's hour (6.69)
      const stretched =
        kind === 'partner_invite' ||
        kind === 'staff_invite' ||
        kind === 'team_invite' ||
        kind === 'advertiser_invite' ||
        kind === 'password_link_by_staff';
      const hours = stretched ? await inviteLinkHours() : 1;
      if (stretched) await stretchInviteLink(token, hours);
      // The first-admin command (scripts/create-admin.ts --print-link) shows the link on the
      // operator's own terminal when no mail server is set up yet. The server never sets this.
      if (process.env.FB_CLI_PRINT_INVITE_LINK === '1')
        console.log(`
Invitation link (valid ${hours} ${hours === 1 ? 'hour' : 'hours'}):
${url}
`);
      await sendEmailNow(prisma, {
        kind,
        to: user.email,
        userId: user.id,
        data:
          kind === 'team_invite'
            ? { url, hours, account: await teamAccountName(user.id) }
            : kind === 'advertiser_invite'
              ? { url, hours, advertiser: await advertiserName(user.id) }
              : stretched
                ? { url, hours }
                : { url },
      });
      // The sign-in record (6.71): which link went, so a later "this link does not work" can say
      // why (a newer one was sent, it ran out, it was used)
      await recordSignIn({
        step: 'link_sent',
        outcome: 'link_sent',
        userId: user.id,
        linkedBy: 'link',
        headers: request?.headers ?? null,
        detail: {
          link: linkKey(token),
          kind,
          expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
        },
      });
    },
  },

  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
    // In the database, so every app instance counts together (SEC-6). Better Auth's key holds the
    // client IP, so it is hashed before it is stored (SEC-7).
    customStorage: {
      consume: async (key, rule) => {
        const r = await hitRateLimit(prisma, 'auth', createHash('sha256').update(key).digest('base64url'), {
          max: rule.max,
          windowSeconds: rule.window,
        });
        return { allowed: r.allowed, retryAfter: r.allowed ? null : r.retryAfter };
      },
    },
    customRules: {
      '/sign-in/email': { window: 60, max: 5 },
      '/sign-in/email-otp': { window: 60, max: 5 },
      '/passkey/verify-authentication': { window: 60, max: 10 },
      '/email-otp/send-verification-otp': { window: 60, max: 3 },
      '/two-factor/verify-totp': { window: 60, max: 5 },
      '/two-factor/verify-backup-code': { window: 60, max: 5 },
      '/request-password-reset': { window: 60, max: 3 },
    },
  },

  databaseHooks: {
    session: {
      create: {
        before: async (session, ctx) => {
          const user = await prisma.user.findUnique({
            where: { id: session.userId },
            select: { status: true, role: true },
          });
          if (user?.status !== 'ACTIVE') {
            throw new APIError('FORBIDDEN', {
              message:
                user?.status === 'PENDING'
                  ? 'Your application is awaiting approval. We will email you when it is approved.'
                  : 'Unable to sign in. Please contact support if you need assistance.',
            });
          }
          // Staff only from approved addresses, when there is a list (ROL-6)
          const headers = ctx?.request?.headers ?? ctx?.headers;
          if (user.role === 'ADMIN' && !(await staffMayUse(new Headers(headers ?? {})))) {
            await logStaffRefused(session.userId, new Headers(headers ?? {}));
            throw new APIError('FORBIDDEN', { message: STAFF_ACCESS_MESSAGE, code: STAFF_ACCESS_CODE });
          }
          // Only a shortened IP is kept with the session (SEC-7)
          return { data: { ...session, ipAddress: session.ipAddress ? ipPrefix(session.ipAddress) : null } };
        },
        after: async (session) => {
          // Staff signing in as a partner is not the partner signing in (logged by the plugin)
          if ((session as { impersonatedBy?: string | null }).impersonatedBy) return;
          const user = await prisma.user.update({
            where: { id: session.userId },
            data: { lastLogin: new Date() },
            select: { role: true },
          });
          if (user.role === 'ADMIN')
            await logAuditAction({
              actorId: session.userId,
              action: 'auth.sign_in',
              objectType: 'user',
              objectId: session.userId,
              ipPrefix: session.ipAddress ?? null,
              userAgent: session.userAgent ?? null,
            });
        },
      },
    },
  },

  hooks: {
    // Security changes to an account go to the audit log (SEC-5)
    after: createAuthMiddleware(async (ctx) => {
      const action = AUDITED_AUTH_PATHS[ctx.path];
      const userId = ctx.context.session?.user.id ?? ctx.context.newSession?.user.id;
      if (!action || !userId || ctx.context.returned instanceof Error) return;
      await logAuditAction({
        actorId: userId,
        action,
        objectType: 'user',
        objectId: userId,
        request: ctx.request,
      });
    }),
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === '/sign-in/email-otp') {
        const email = String((ctx.body as { email?: string } | undefined)?.email ?? '');
        if (email && (await emailCodeRecipient(email)).blocked) {
          throw new APIError('FORBIDDEN', {
            message: 'Please sign in with your password and authenticator app.',
          });
        }
      }
    }),
  },

  plugins: [
    // Passkeys (BEY-20): sign in without a password; for staff they count as two-step sign-in
    passkey({
      rpID: new URL(appUrl).hostname,
      rpName: APP_NAME,
      origin: new URL(appUrl).origin,
    }),
    impersonation({ staff2faRequired }),
    twoFactor({
      issuer: APP_NAME,
      backupCodeOptions: { amount: 10, length: 10 },
    }),
    emailOTP({
      otpLength: 6,
      expiresIn: 10 * 60,
      allowedAttempts: 5,
      disableSignUp: true,
      sendVerificationOTP: async ({ email, otp, type }) => {
        // Staff and 2FA users never receive sign-in codes. The response stays the same,
        // so the endpoint does not reveal who is staff.
        const recipient = await emailCodeRecipient(email);
        if (type === 'sign-in' && recipient.blocked) return;
        // Linked to the account so it shows in the partner's email history, data export and erasure
        await sendEmailNow(prisma, {
          kind: 'sign_in_code',
          to: email,
          userId: recipient.userId,
          data: { code: otp },
        });
      },
    }),
    sessionCookies(), // must be last
  ],
});

export type AuthSession = typeof auth.$Infer.Session;
