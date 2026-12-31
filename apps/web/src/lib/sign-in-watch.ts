/**
 * Watches the sign-in endpoints (6.71): each request to Better Auth's sign-in, code, two-step,
 * passkey and password-link endpoints is answered as before, then written to the sign-in record
 * with the reason it worked or not (lib/sign-in-record). The answer itself changes in two small
 * ways only: an error carries a short reference ("ref") the person can quote, and a password link
 * that does not work says why ("why": expired, replaced by a newer one, already used), so the page
 * can tell them what to do. The record is written after the answer goes, so it never slows anyone.
 *
 * Whether an address has an account is never added to an answer: "wrong password" and "no such
 * account" still look the same to the person, and only staff see which it was.
 */
import { after } from 'next/server';
import { prisma } from '@/lib/prisma';
import { alertIfStuck } from '@/lib/sign-in-alert';
import {
  accountFor,
  cleanEmail,
  linkKey,
  newRef,
  recordSignIn,
  type SignInLine,
  type SignInOutcome,
  type SignInStep,
  whereFrom,
} from '@/lib/sign-in-record';
import { STAFF_ACCESS_CODE } from '@/lib/staff-access';

type Handler = (request: Request) => Promise<Response>;

function stepFor(method: string, path: string): SignInStep | null {
  if (method === 'GET') return path.startsWith('/reset-password/') ? 'link_opened' : null;
  if (method !== 'POST') return null;
  switch (path) {
    case '/sign-in/email':
      return 'password';
    case '/sign-in/email-otp':
      return 'email_code';
    case '/email-otp/send-verification-otp':
      return 'code_request';
    case '/two-factor/verify-totp':
    case '/two-factor/verify-backup-code':
      return 'two_step';
    case '/passkey/verify-authentication':
      return 'passkey';
    case '/reset-password':
      return 'password_link';
    case '/request-password-reset':
      return 'reset_request';
    default:
      return null;
  }
}

/** What a password link's token stands for, before it is used */
async function linkBefore(token: string) {
  if (!token) return null;
  const v = await prisma.verification.findFirst({
    where: { identifier: `reset-password:${token}` },
    select: { value: true, expiresAt: true },
  });
  return v ? { userId: v.value, expired: v.expiresAt < new Date() } : null;
}

/** Why a password link did not work, and whose it was */
export async function whyLinkFailed(
  token: string,
  before: { userId: string; expired: boolean } | null,
): Promise<{ outcome: SignInOutcome; userId: string | null }> {
  if (before?.expired) return { outcome: 'link_expired', userId: before.userId };
  if (!token) return { outcome: 'link_unknown', userId: null };
  const key = linkKey(token);
  const sent = await prisma.signInEvent.findFirst({
    where: { step: 'link_sent', detail: { path: ['link'], equals: key } },
    select: { userId: true, createdAt: true, detail: true },
  });
  if (!sent?.userId) return { outcome: 'link_unknown', userId: before?.userId ?? null };
  const used = await prisma.signInEvent.count({
    where: { step: 'password_link', outcome: 'ok', detail: { path: ['link'], equals: key } },
  });
  if (used) return { outcome: 'link_used', userId: sent.userId };
  const expiresAt = (sent.detail as { expiresAt?: string } | null)?.expiresAt;
  if (expiresAt && new Date(expiresAt) < new Date()) return { outcome: 'link_expired', userId: sent.userId };
  const newer = await prisma.signInEvent.count({
    where: { step: 'link_sent', userId: sent.userId, createdAt: { gt: sent.createdAt } },
  });
  return { outcome: newer ? 'link_replaced' : 'link_expired', userId: sent.userId };
}

/** The word the password page gets for a link that does not work */
const LINK_WHY: Partial<Record<SignInOutcome, string>> = {
  link_expired: 'expired',
  link_replaced: 'replaced',
  link_used: 'used',
  link_unknown: 'unknown',
};

/** The account behind a two-step attempt: the password step just before, from the same browser */
async function twoStepUser(headers: Headers): Promise<string | null> {
  const w = whereFrom(headers);
  const e = await prisma.signInEvent.findFirst({
    where: {
      outcome: 'two_step_needed',
      ipPrefix: w.ipPrefix,
      device: w.device,
      createdAt: { gt: new Date(Date.now() - 20 * 60_000) },
    },
    orderBy: { createdAt: 'desc' },
    select: { userId: true },
  });
  return e?.userId ?? null;
}

async function json(r: Response): Promise<Record<string, unknown>> {
  if (!(r.headers.get('content-type') ?? '').includes('json')) return {};
  return r
    .clone()
    .json()
    .then((b) => (b && typeof b === 'object' ? (b as Record<string, unknown>) : {}))
    .catch(() => ({}));
}

/** The same answer with extra fields in its JSON body */
function withFields(r: Response, body: Record<string, unknown>, extra: Record<string, unknown>): Response {
  const headers = new Headers(r.headers);
  headers.delete('content-length');
  return new Response(JSON.stringify({ ...body, ...extra }), {
    status: r.status,
    statusText: r.statusText,
    headers,
  });
}

/** A failed password, code or status: why, from what the account looks like */
async function whyRefused(
  step: SignInStep,
  email: string,
  status: number,
  body: Record<string, unknown>,
): Promise<Pick<SignInLine, 'outcome' | 'userId' | 'linkedBy' | 'detail'>> {
  const code = String(body.code ?? '');
  const { user, close } = await accountFor(email);
  const owner = user
    ? { userId: user.id, linkedBy: 'email' as const }
    : close
      ? { userId: close.userId, linkedBy: 'close_match' as const, detail: { closeMatch: close.why } }
      : { userId: null };
  if (status === 429) return { outcome: 'too_many_tries', ...owner };
  if (code === STAFF_ACCESS_CODE) return { outcome: 'staff_address_refused', ...owner };
  if (status === 403 && user) {
    if (user.status === 'PENDING') return { outcome: 'awaiting_approval', ...owner };
    if (user.status !== 'ACTIVE')
      return { outcome: 'account_not_active', ...owner, detail: { status: user.status } };
    if (step === 'email_code' || step === 'code_request') return { outcome: 'code_not_allowed', ...owner };
  }
  if (step === 'email_code') {
    if (code === 'OTP_EXPIRED') return { outcome: 'code_expired', ...owner };
    if (code === 'TOO_MANY_ATTEMPTS') return { outcome: 'code_too_many', ...owner };
    if (!user) return { outcome: 'no_account', ...owner };
    return { outcome: 'code_wrong', ...owner };
  }
  if (step === 'password' && (status === 401 || code === 'INVALID_EMAIL_OR_PASSWORD')) {
    if (!user) return { outcome: 'no_account', ...owner };
    const hasPassword = await prisma.account.count({
      where: { userId: user.id, providerId: 'credential', password: { not: null } },
    });
    return { outcome: hasPassword ? 'wrong_password' : 'no_password', ...owner };
  }
  return { outcome: 'error', ...owner, detail: { ...(owner.detail ?? {}), code: code || String(status) } };
}

/** Wraps Better Auth's handler: same answers, every sign-in step recorded */
export function watchSignIn(handler: Handler): Handler {
  return async (request) => {
    const path = new URL(request.url).pathname.replace(/^\/api\/auth/, '') || '/';
    const step = stepFor(request.method, path);
    if (!step) return handler(request);
    const headers = new Headers(request.headers);
    const body: Record<string, unknown> =
      request.method === 'POST'
        ? await request
            .clone()
            .json()
            .then((b) => (b && typeof b === 'object' ? b : {}))
            .catch(() => ({}))
        : {};
    const token =
      step === 'link_opened'
        ? decodeURIComponent(path.slice('/reset-password/'.length))
        : step === 'password_link'
          ? String(body.token ?? new URL(request.url).searchParams.get('token') ?? '')
          : '';
    const before = token ? await linkBefore(token).catch(() => null) : null;

    const response = await handler(request);
    const ref = newRef();
    const email = cleanEmail(body.email);

    // A password link: opened (a redirect) or used to choose the password
    if (step === 'link_opened' || step === 'password_link') {
      const location = response.headers.get('location') ?? '';
      const failed =
        step === 'link_opened' ? /[?&]error=INVALID_TOKEN/.test(location) : response.status >= 400;
      const out = await json(response);
      const tooShort = /PASSWORD_TOO_(SHORT|LONG)/.test(String(out.code ?? ''));
      const why = failed && !tooShort ? await whyLinkFailed(token, before).catch(() => null) : null;
      const line: SignInLine = {
        step,
        ref,
        headers,
        outcome: !failed ? 'ok' : tooShort ? 'password_rejected' : (why?.outcome ?? 'link_unknown'),
        userId: why?.userId ?? before?.userId ?? null,
        linkedBy: 'link',
        detail: { link: token ? linkKey(token) : null },
      };
      after(async () => {
        await recordSignIn(line);
        if (line.userId && failed) await alertIfStuck(line.userId);
      });
      if (!failed) return response;
      const word = LINK_WHY[line.outcome];
      if (step === 'link_opened' && location) {
        const to = new URL(location, request.url);
        if (word) to.searchParams.set('why', word);
        to.searchParams.set('ref', ref);
        const h = new Headers(response.headers);
        h.set('location', to.pathname + to.search);
        return new Response(null, { status: response.status, headers: h });
      }
      return withFields(response, out, { ref, ...(word && { why: word }) });
    }

    // Everything else
    const out = await json(response);
    if (response.ok) {
      after(async () => {
        if (step === 'two_step' || step === 'passkey') {
          const user = (out.user as { id?: string } | undefined)?.id ?? null;
          await recordSignIn({ step, outcome: 'ok', ref, headers, userId: user, linkedBy: 'session' });
          return;
        }
        if (step === 'code_request' && String(body.type ?? '') !== 'sign-in') return;
        const { user, close } = await accountFor(email);
        const blocked = !!user && (user.role === 'ADMIN' || user.twoFactorEnabled);
        const outcome: SignInOutcome =
          step === 'password'
            ? out.twoFactorRedirect
              ? 'two_step_needed'
              : 'ok'
            : step === 'code_request'
              ? !user
                ? 'no_account'
                : blocked
                  ? 'code_not_allowed'
                  : 'code_sent'
              : step === 'reset_request'
                ? user
                  ? 'link_sent'
                  : 'no_account'
                : 'ok';
        await recordSignIn({
          step,
          outcome,
          ref,
          headers,
          email,
          userId: user?.id ?? close?.userId ?? null,
          linkedBy: user ? 'email' : close ? 'close_match' : null,
          ...(close && { detail: { closeMatch: close.why } }),
        });
        if (user && outcome === 'code_not_allowed') await alertIfStuck(user.id);
      });
      return response;
    }
    after(async () => {
      if (step === 'two_step' || step === 'passkey') {
        const userId = step === 'two_step' ? await twoStepUser(headers) : null;
        const code = String(out.code ?? '');
        const outcome: SignInOutcome =
          response.status === 429
            ? 'too_many_tries'
            : step === 'passkey'
              ? 'passkey_failed'
              : /COOKIE/.test(code)
                ? 'two_step_timed_out'
                : 'two_step_wrong';
        await recordSignIn({ step, outcome, ref, headers, userId, linkedBy: 'two_step' });
        if (userId) await alertIfStuck(userId);
        return;
      }
      const why = await whyRefused(step, email, response.status, out);
      await recordSignIn({ step, ref, headers, email, ...why });
      if (why.userId) await alertIfStuck(why.userId);
    });
    return withFields(response, out, { ref });
  };
}
