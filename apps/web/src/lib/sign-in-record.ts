/**
 * The sign-in record (6.71): every step of signing in, with why it worked or not, so staff can
 * tell why someone cannot get in (lib/sign-in-check) instead of guessing.
 *
 * What is kept: the step, its outcome, the account it was about (and how that was known), the site
 * the page was opened on, a shortened IP (SEC-7), the browser and device, and a short reference the
 * person sees with an error. Never a password or a code. An address that matches no account is kept
 * only as a keyed hash and partly shown ("ja•••oe@gmail.com"), and is tied to the account it most
 * likely meant (a Gmail address without its dots, a one-letter typo). Rows go after the brand's
 * signInKeepDays (@fb/db pruneSignInEvents).
 */
import { createHmac, randomInt } from 'node:crypto';
import type { Prisma } from '@fb/db';
import { ipPrefix } from '@fb/shared/ip';
import { logger } from '@fb/telemetry/log';
import { requestIp } from '@/lib/client-ip';
import { prisma } from '@/lib/prisma';

const log = logger('sign-in-record');

export const SIGN_IN_STEPS = {
  password: 'Sign-in with password',
  email_code: 'Sign-in with an email code',
  code_request: 'Email code asked for',
  two_step: 'Two-step code',
  passkey: 'Sign-in with a passkey',
  password_link: 'Choosing a password with a link',
  link_opened: 'Password link opened',
  link_sent: 'Password link sent',
  reset_request: 'Password link asked for (Forgot password)',
  browser_check: 'Browser check after sign-in',
  help_request: 'Help asked for from the sign-in page',
} as const;
export type SignInStep = keyof typeof SIGN_IN_STEPS;

/** Every outcome: what staff read, and whether it is a failure */
export const OUTCOMES = {
  ok: { text: 'Worked', failure: false },
  two_step_needed: { text: 'Password right; asked for the two-step code', failure: false },
  code_sent: { text: 'A code was emailed', failure: false },
  link_sent: { text: 'Sent', failure: false },
  sent_by_staff: { text: 'Sent by staff', failure: false },
  wrong_password: { text: 'Wrong password', failure: true },
  no_account: { text: 'No account with this email address', failure: true },
  no_password: { text: 'Has not chosen a password yet', failure: true },
  awaiting_approval: { text: 'Account is waiting for approval', failure: true },
  account_not_active: { text: 'Account is not active', failure: true },
  staff_address_refused: { text: 'Staff sign-in from an address that is not allowed', failure: true },
  too_many_tries: { text: 'Too many tries in a minute: blocked for up to a minute', failure: true },
  code_wrong: { text: 'Wrong email code', failure: true },
  code_expired: { text: 'Email code had run out (codes work 10 minutes)', failure: true },
  code_too_many: { text: 'Too many wrong codes: needs a new code', failure: true },
  code_not_allowed: {
    text: 'Email codes are off for this account (staff or two-step): use the password',
    failure: true,
  },
  two_step_wrong: { text: 'Wrong two-step code', failure: true },
  two_step_timed_out: { text: 'Took too long to enter the two-step code', failure: true },
  passkey_failed: { text: 'Passkey did not work', failure: true },
  link_expired: { text: 'The link had run out', failure: true },
  link_replaced: { text: 'An older link: a newer one was sent, which ends the earlier ones', failure: true },
  link_used: { text: 'The link was already used: the password is chosen', failure: true },
  link_unknown: { text: 'The link is not valid (copied wrong, or very old)', failure: true },
  password_rejected: { text: 'Password not accepted (10 to 128 characters)', failure: true },
  session_not_kept: {
    text: 'Signed in, but the browser did not keep the sign-in (often an email app’s built-in browser)',
    failure: true,
  },
  help_asked: { text: 'Asked for help', failure: false },
  error: { text: 'Something else went wrong', failure: true },
} as const;
export type SignInOutcome = keyof typeof OUTCOMES;

export const isFailure = (o: string) =>
  (OUTCOMES as Record<string, { failure: boolean }>)[o]?.failure ?? true;
export const outcomeText = (o: string) =>
  (OUTCOMES as Record<string, { text: string }>)[o]?.text ?? o.replaceAll('_', ' ');

// ─── Emails ──────────────────────────────────────────────────────────

export const cleanEmail = (e: unknown) =>
  String(e ?? '')
    .trim()
    .toLowerCase()
    .slice(0, 254);

/** A keyed hash of an address, to group attempts without keeping the address */
export function emailHash(email: string): string {
  const key = process.env.BETTER_AUTH_SECRET || 'sign-in-record';
  return createHmac('sha256', key)
    .update(`sign-in:${cleanEmail(email)}`)
    .digest('hex');
}

/** "jane.doe@gmail.com" → "ja•••oe@gmail.com" */
export function maskEmail(email: string): string {
  const e = cleanEmail(email);
  const at = e.lastIndexOf('@');
  if (at < 1) return e ? `${e.slice(0, 2)}•••` : '';
  const local = e.slice(0, at);
  const shown =
    local.length <= 2
      ? `${local[0]}•••`
      : local.length <= 5
        ? `${local.slice(0, 2)}•••`
        : `${local.slice(0, 2)}•••${local.slice(-2)}`;
  return `${shown}${e.slice(at)}`;
}

const GMAIL = new Set(['gmail.com', 'googlemail.com']);

/** The address the mail server delivers to: Gmail ignores dots and anything after "+" */
export function deliveredAs(email: string): string {
  const e = cleanEmail(email);
  const at = e.lastIndexOf('@');
  if (at < 1) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  local = local.split('+')[0];
  if (GMAIL.has(domain)) {
    local = local.replaceAll('.', '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

export type CloseMatch = { userId: string; email: string; why: 'same_inbox' | 'typo' };

/**
 * The account an address that matches none most likely meant: the same Gmail inbox written
 * differently (dots, "+", googlemail), or one or two letters off in the same domain, or the same
 * name at a mistyped domain. Only when exactly one account fits.
 */
export async function closeMatch(email: string): Promise<CloseMatch | null> {
  const e = cleanEmail(email);
  const at = e.lastIndexOf('@');
  if (at < 1) return null;
  const local = e.slice(0, at);
  const domain = e.slice(at + 1);
  const domains = GMAIL.has(domain) ? [...GMAIL] : [domain];
  const [sameDomain, sameName] = await Promise.all([
    prisma.user.findMany({
      where: { OR: domains.map((d) => ({ email: { endsWith: `@${d}` } })) },
      select: { id: true, email: true },
      take: 20_000,
    }),
    prisma.user.findMany({
      where: { email: { startsWith: `${local}@` } },
      select: { id: true, email: true },
      take: 50,
    }),
  ]);
  const inbox = deliveredAs(e);
  const sameInbox = sameDomain.filter((u) => u.email !== e && deliveredAs(u.email) === inbox);
  if (sameInbox.length === 1)
    return { userId: sameInbox[0].id, email: sameInbox[0].email, why: 'same_inbox' };
  const near = [
    ...sameDomain.filter((u) => distance(u.email.slice(0, u.email.lastIndexOf('@')), local, 2) <= 2),
    ...sameName.filter((u) => distance(u.email.slice(u.email.lastIndexOf('@') + 1), domain, 2) <= 2),
  ].filter((u, i, all) => u.email !== e && all.findIndex((x) => x.id === u.id) === i);
  // Short names are too easy to confuse with someone else's
  if (near.length === 1 && local.length >= 4)
    return { userId: near[0].id, email: near[0].email, why: 'typo' };
  return null;
}

// ─── Browser and device ──────────────────────────────────────────────

/** "Chrome on Android", "Gmail app's browser on iPhone" */
export function deviceOf(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'Mac'
            : /CrOS/.test(ua)
              ? 'Chromebook'
              : /Linux/.test(ua)
                ? 'Linux'
                : 'another system';
  const inApp = /FBAN|FBAV|FB_IAB/.test(ua)
    ? 'Facebook app’s browser'
    : /Instagram/.test(ua)
      ? 'Instagram app’s browser'
      : /GSA\//.test(ua)
        ? 'Google app’s browser'
        : /Line\//.test(ua)
          ? 'LINE app’s browser'
          : /WhatsApp/.test(ua)
            ? 'WhatsApp’s browser'
            : /; wv\)/.test(ua)
              ? 'an app’s built-in browser'
              : null;
  const browser =
    inApp ??
    (/Edg\//.test(ua)
      ? 'Edge'
      : /SamsungBrowser/.test(ua)
        ? 'Samsung Internet'
        : /OPR\/|Opera/.test(ua)
          ? 'Opera'
          : /Firefox\/|FxiOS/.test(ua)
            ? 'Firefox'
            : /CriOS|Chrome\//.test(ua)
              ? 'Chrome'
              : /Safari\//.test(ua)
                ? 'Safari'
                : /node|curl|undici|playwright/i.test(ua)
                  ? 'a program'
                  : 'a browser');
  return `${browser} on ${os}`.slice(0, 160);
}

export const isInAppBrowser = (device: string | null) => !!device && /app’s|built-in/.test(device);

/** A password link's token, as it is kept in the record (never the token itself) */
export const linkKey = (token: string) =>
  createHmac('sha256', process.env.BETTER_AUTH_SECRET || 'sign-in-record')
    .update(`link:${token}`)
    .digest('hex')
    .slice(0, 32);

// ─── References ──────────────────────────────────────────────────────

// No 0/O, 1/I/L: a reference is read off a phone screen
const REF_LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function newRef(): string {
  let r = '';
  for (let i = 0; i < 6; i++) r += REF_LETTERS[randomInt(REF_LETTERS.length)];
  return r;
}

export const cleanRef = (r: string) =>
  r
    .trim()
    .toUpperCase()
    .replace(/^REF[\s:#-]*/, '')
    .replace(/[^A-Z0-9]/g, '');

// ─── Writing a line ──────────────────────────────────────────────────

export interface SignInLine {
  step: SignInStep;
  outcome: SignInOutcome;
  userId?: string | null;
  linkedBy?: 'email' | 'close_match' | 'link' | 'two_step' | 'session' | 'help' | 'staff' | null;
  /** The address typed, when there was one; kept in full only when it is the account's own */
  email?: string | null;
  headers?: Headers | null;
  ref?: string;
  detail?: Record<string, unknown>;
}

/** Where the request came from: the site, a shortened IP, the device */
export function whereFrom(headers: Headers | null | undefined) {
  if (!headers) return { site: null, ipPrefix: null, device: null };
  const ip = requestIp(headers);
  const site = (headers.get('x-forwarded-host') ?? headers.get('host') ?? '').split(',')[0].trim() || null;
  return {
    site: site?.slice(0, 160) ?? null,
    ipPrefix: ip ? ipPrefix(ip) : null,
    device: deviceOf(headers.get('user-agent')),
  };
}

/** Writes one line; never throws (a failed write must not stop anyone signing in) */
export async function recordSignIn(line: SignInLine): Promise<string> {
  const ref = line.ref ?? newRef();
  try {
    const email = line.email ? cleanEmail(line.email) : '';
    await prisma.signInEvent.create({
      data: {
        step: line.step,
        outcome: line.outcome,
        userId: line.userId ?? null,
        linkedBy: line.userId ? (line.linkedBy ?? 'email') : null,
        emailHash: email ? emailHash(email) : null,
        // In full when tied to the account (its own address, or the one it most likely meant, so
        // staff see the typo); otherwise partly hidden
        emailShown: email
          ? line.userId && (line.linkedBy ?? 'email') !== 'help'
            ? email.slice(0, 160)
            : maskEmail(email)
          : null,
        ...whereFrom(line.headers),
        ref,
        ...(line.detail && { detail: line.detail as Prisma.InputJsonValue }),
      },
    });
  } catch (e) {
    log.error('a sign-in step could not be recorded', e);
  }
  return ref;
}

/**
 * The account an address belongs to, or the one it most likely meant. `close` is set when the
 * address itself has no account.
 */
export async function accountFor(email: string): Promise<{
  user: { id: string; email: string; status: string; role: string; twoFactorEnabled: boolean } | null;
  close: CloseMatch | null;
}> {
  const e = cleanEmail(email);
  if (!e) return { user: null, close: null };
  const user = await prisma.user.findUnique({
    where: { email: e },
    select: { id: true, email: true, status: true, role: true, twoFactorEnabled: true },
  });
  return { user, close: user ? null : await closeMatch(e) };
}
