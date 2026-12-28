/**
 * The email services staff set up in the back office (step 5.8, Admin → Email services), used one
 * after the other: free plans each have a small daily or monthly allowance, so when one is used up
 * the next one sends.
 *
 * For each email the enabled services are tried in their order:
 *   - one paused (its quota used up until a time, or failing for a few minutes) is skipped;
 *   - the email is counted against the service's daily limit BEFORE it is sent, in one statement,
 *     so the web app and the worker sending at the same time never pass the limit; a service at its
 *     daily or monthly limit is paused until the next day or month (UTC) and skipped;
 *   - a service that says its quota or rate is used up is paused the same way; one that cannot be
 *     reached or refuses the sign-in is paused for a few minutes (an hour for the sign-in) and the
 *     next one is tried. The count is given back when nothing was sent.
 *   - a recipient the service refuses is not tried elsewhere: every service would refuse it, and it
 *     would use up their allowances.
 * After them, the server's own mail settings (SMTP_HOST or RESEND_API_KEY) when set. With no
 * enabled service at all, only the server's settings are used, as before.
 * When every service is used up, the email waits until the first one starts again (`deferUntil`)
 * instead of failing: Partner news to more partners than the day's allowance goes out over days.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { decryptJson, encryptJson, type Keyring } from '@fb/shared/secret-box';
import { logger } from '@fb/telemetry/log';
import type { Transporter } from 'nodemailer';
import {
  activeTransport,
  defaultFrom,
  htmlToText,
  type MailMessage,
  type MailResult,
  recipientsAllowed,
  sendMail,
} from './transport';

const log = logger('mail-providers');

type Db = PrismaClient | Prisma.TransactionClient;
const MIN = 60_000;
/** How long a service that failed is skipped before it is tried again */
export const FAILING_PAUSE_MINUTES = 5;
/** ... and one that refused the sign-in (the password is wrong or was withdrawn) */
export const SIGN_IN_PAUSE_MINUTES = 60;
/** The most services one brand can have */
export const MAX_MAIL_PROVIDERS = 10;

/** The services with free plans and SMTP, for filling in the address (staff can change it) */
export const MAIL_PRESETS = {
  brevo: { label: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, secure: false, dailyLimit: 300 },
  mailjet: { label: 'Mailjet', host: 'in-v3.mailjet.com', port: 587, secure: false, dailyLimit: 200 },
  smtp2go: { label: 'SMTP2GO', host: 'mail.smtp2go.com', port: 2525, secure: false, dailyLimit: 200 },
  resend: { label: 'Resend', host: 'smtp.resend.com', port: 465, secure: true, dailyLimit: 100 },
  smtp: { label: 'Other (SMTP)', host: '', port: 587, secure: false, dailyLimit: null },
} as const satisfies Record<
  string,
  { label: string; host: string; port: number; secure: boolean; dailyLimit: number | null }
>;
export type MailPreset = keyof typeof MAIL_PRESETS;

export interface MailCredentials {
  user: string;
  password: string;
}

const context = (id: string) => `mail_provider:${id}`;
export const encryptMailCredentials = (id: string, c: MailCredentials, keyring?: Keyring) =>
  encryptJson(c, context(id), keyring);
export const decryptMailCredentials = (id: string, token: string, keyring?: Keyring) =>
  decryptJson<MailCredentials>(token, context(id), keyring);

export interface ProviderRow {
  id: string;
  name: string;
  host: string;
  port: number;
  secure: boolean;
  credentialsEncrypted: string | null;
  fromEmail: string | null;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  pausedUntil: Date | null;
  updatedAt: Date;
}

/** What sends one message through one service: nodemailer in use, a stand-in in tests */
export type ConnectFn = (p: ProviderRow) => Pick<Transporter, 'sendMail'>;

/** Why a send failed, which decides what happens next */
export type FailureKind = 'quota' | 'sign_in' | 'service' | 'recipient';

interface SmtpError {
  code?: string;
  responseCode?: number;
  response?: string;
  command?: string;
  message?: string;
}

const QUOTA = /quota|limit|exceed|too many|rate|credit|daily|monthly|throttl|suspend|plan/i;

/** Reads an SMTP failure: the service's allowance, its sign-in, the service itself or the recipient */
export function classifyFailure(err: unknown): FailureKind {
  const e = (err ?? {}) as SmtpError;
  const text = `${e.response ?? ''} ${e.message ?? ''}`;
  const code = e.responseCode ?? 0;
  if (e.code === 'EAUTH' || code === 535 || code === 534 || code === 530) return 'sign_in';
  // "Message size exceeds the limit" is about this email, not the allowance
  if (/size/i.test(text) && code >= 500) return 'recipient';
  if (code >= 400 && QUOTA.test(text)) return 'quota';
  if (e.command === 'RCPT TO' && code >= 500) return 'recipient';
  if (e.code === 'EENVELOPE' && code >= 500 && /recipient|mailbox|address|user unknown/i.test(text))
    return 'recipient';
  return 'service';
}

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const nextDay = (d: Date) => new Date(utcDay(d).getTime() + 24 * 60 * MIN);
const monthStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
const nextMonth = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));

/** The service's name as the email log shows it (email_messages.transport) */
const via = (p: { name: string }): `provider:${string}` => `provider:${p.name.slice(0, 100)}`;

const recipients = (to: string | string[]) => (Array.isArray(to) ? to.length : 1) || 1;

/** Counts `n` emails against today's allowance; false when that would pass the daily limit */
async function reserve(db: Db, p: ProviderRow, day: Date, n: number): Promise<boolean> {
  if (p.dailyLimit != null && n > p.dailyLimit) return false;
  const rows = await db.$queryRaw<{ sent: number }[]>`
    INSERT INTO mail_provider_usage (provider_id, day, sent) VALUES (${p.id}, ${day}::date, ${n})
    ON CONFLICT (provider_id, day) DO UPDATE SET sent = mail_provider_usage.sent + ${n}
    WHERE ${p.dailyLimit}::int IS NULL OR mail_provider_usage.sent + ${n} <= ${p.dailyLimit}::int
    RETURNING sent`;
  return rows.length > 0;
}

async function giveBack(db: Db, id: string, day: Date, n: number) {
  await db.$executeRaw`
    UPDATE mail_provider_usage SET sent = GREATEST(sent - ${n}, 0), failed = failed + 1
    WHERE provider_id = ${id} AND day = ${day}::date`;
}

async function sentThisMonth(db: Db, id: string, now: Date): Promise<number> {
  const [r] = await db.$queryRaw<{ n: number }[]>`
    SELECT COALESCE(SUM(sent), 0)::int AS n FROM mail_provider_usage
    WHERE provider_id = ${id} AND day >= ${monthStart(now)}::date`;
  return r?.n ?? 0;
}

async function pause(db: Db, id: string, until: Date, reason: string, error?: string, now = new Date()) {
  await db.mailProvider.update({
    where: { id },
    data: {
      pausedUntil: until,
      pauseReason: reason.slice(0, 300),
      ...(error && { lastError: error.slice(0, 500), lastErrorAt: now }),
    },
  });
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const transports = new Map<string, Transporter>();
const nodemailerConnect = async (p: ProviderRow): Promise<Transporter> => {
  const key = `${p.id}:${p.updatedAt.getTime()}`;
  let t = transports.get(key);
  if (!t) {
    for (const k of transports.keys()) if (k.startsWith(`${p.id}:`)) transports.delete(k);
    const nodemailer = await import('nodemailer');
    const creds = p.credentialsEncrypted ? decryptMailCredentials(p.id, p.credentialsEncrypted) : null;
    t = nodemailer.createTransport({
      host: p.host,
      port: p.port,
      secure: p.secure,
      // Never in clear text to a real service; a mail catcher on this machine (tests) has no TLS
      requireTLS: !p.secure && process.env.NODE_ENV === 'production' && !LOCAL_HOSTS.has(p.host),
      auth: creds ? { user: creds.user, pass: creds.password } : undefined,
      // A service that does not answer gives way to the next one quickly
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });
    transports.set(key, t);
  }
  return t;
};

/** Puts the service's own sender address in place of the brand's, keeping the brand's name */
function senderFor(p: ProviderRow, from: string | undefined): string | undefined {
  if (!p.fromEmail) return from;
  const name = from?.match(/^\s*"?([^"<]*?)"?\s*</)?.[1]?.trim();
  return name ? `"${name.replace(/["<>\r\n]/g, '')}" <${p.fromEmail}>` : p.fromEmail;
}

export interface ProviderSendOptions {
  brandId?: string;
  now?: Date;
  /** Only this service (the "Send test email" button) */
  onlyId?: string;
  /** Use the server's own mail settings after the services (default: when set) */
  fallback?: boolean;
  connect?: ConnectFn;
}

/** The enabled services of a brand, in order */
export function enabledProviders(db: Db, brandId: string, onlyId?: string) {
  return db.mailProvider.findMany({
    where: { brandId, ...(onlyId ? { id: onlyId } : { enabled: true }) },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
}

/** Sends one email through the brand's services in order (see the top of this file). */
export async function sendWithProviders(
  db: Db,
  msg: MailMessage,
  opts: ProviderSendOptions = {},
): Promise<MailResult> {
  const blocked = recipientsAllowed(msg.to);
  if (blocked) return { ok: false, transport: 'log', error: blocked, final: true };
  const now = opts.now ?? new Date();
  const brandId = opts.brandId ?? 'fb';
  const list = await enabledProviders(db, brandId, opts.onlyId).catch((e) => {
    log.error('could not read the email services; using the server settings', e);
    return [];
  });
  if (!list.length)
    return opts.onlyId ? { ok: false, transport: 'log', error: 'No such service' } : sendMail(msg);

  const n = recipients(msg.to);
  const day = utcDay(now);
  const text = msg.text ?? htmlToText(msg.html);
  const tried: string[] = [];
  // The services whose allowance is used up, and the first time one starts again
  const usedUpIds = new Set<string>();
  let usedUp: Date | null = null;
  const usedUpUntil = (id: string, until: Date) => {
    usedUpIds.add(id);
    if (!usedUp || until < usedUp) usedUp = until;
  };
  for (const p of list) {
    const test = p.id === opts.onlyId;
    if (!test && p.pausedUntil && p.pausedUntil > now) {
      if (p.pauseReason?.startsWith('Used up')) usedUpUntil(p.id, p.pausedUntil);
      tried.push(`${p.name}: paused (${p.pauseReason ?? 'failing'})`);
      continue;
    }
    if (p.monthlyLimit != null && (await sentThisMonth(db, p.id, now)) + n > p.monthlyLimit) {
      const until = nextMonth(now);
      await pause(db, p.id, until, `Used up: ${p.monthlyLimit} emails this month`);
      usedUpUntil(p.id, until);
      tried.push(`${p.name}: this month's ${p.monthlyLimit} emails are used up`);
      continue;
    }
    if (!(await reserve(db, p, day, n))) {
      const until = nextDay(now);
      await pause(db, p.id, until, `Used up: ${p.dailyLimit} emails today`);
      usedUpUntil(p.id, until);
      tried.push(`${p.name}: today's ${p.dailyLimit} emails are used up`);
      continue;
    }
    try {
      const t = opts.connect ? opts.connect(p) : await nodemailerConnect(p);
      const info = await t.sendMail({
        // The installation's sender when neither the brand nor the service has one: a service refuses
        // an email without a sender (Brevo: 451 Invalid from)
        from: senderFor(p, msg.from || defaultFrom()),
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        text,
        replyTo: msg.replyTo,
        attachments: msg.attachments,
        headers: msg.headers,
      });
      await db.mailProvider.update({
        where: { id: p.id },
        data: { lastSentAt: now, ...(p.pausedUntil && { pausedUntil: null, pauseReason: null }) },
      });
      return { ok: true, transport: via(p), messageId: info.messageId };
    } catch (err) {
      await giveBack(db, p.id, day, n).catch(() => {});
      const kind = classifyFailure(err);
      const error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      log.warn(`${p.name} could not send (${kind}): ${error}`);
      if (kind === 'recipient') {
        await db.mailProvider
          .update({ where: { id: p.id }, data: { lastError: error, lastErrorAt: now } })
          .catch(() => {});
        return { ok: false, transport: via(p), error, final: true };
      }
      if (test) {
        await db.mailProvider
          .update({ where: { id: p.id }, data: { lastError: error, lastErrorAt: now } })
          .catch(() => {});
        return { ok: false, transport: via(p), error };
      }
      if (kind === 'quota') {
        const until = /month/i.test(error) ? nextMonth(now) : nextDay(now);
        await pause(db, p.id, until, 'Used up: the service says its allowance is used up', error, now);
        usedUpUntil(p.id, until);
      } else {
        const minutes = kind === 'sign_in' ? SIGN_IN_PAUSE_MINUTES : FAILING_PAUSE_MINUTES;
        const reason = kind === 'sign_in' ? 'The service refused the sign-in' : 'The service failed';
        await pause(db, p.id, new Date(now.getTime() + minutes * MIN), reason, error, now);
      }
      tried.push(`${p.name}: ${error}`);
    }
  }
  if (opts.onlyId) return { ok: false, transport: 'log', error: tried.join('; ') || 'Not sent' };
  if ((opts.fallback ?? true) && activeTransport() !== 'log') {
    const r = await sendMail(msg);
    if (r.ok) return r;
    tried.push(`server settings: ${r.error}`);
  }
  const error = `No email service could send it. ${tried.join('; ')}`.slice(0, 500);
  // Every service is used up (none merely failing): wait for the first one to start again
  const until: Date | null = usedUp;
  if (until && list.every((p) => usedUpIds.has(p.id)))
    return { ok: false, transport: 'log', error, deferUntil: until };
  return { ok: false, transport: 'log', error };
}

export interface ProviderUsage {
  id: string;
  today: number;
  month: number;
  failedToday: number;
}

/** Today's and this month's emails per service */
export async function providerUsage(db: Db, ids: string[], now = new Date()): Promise<ProviderUsage[]> {
  if (!ids.length) return [];
  const rows = await db.$queryRaw<{ id: string; today: number; month: number; failed: number }[]>`
    SELECT provider_id AS id,
      COALESCE(SUM(sent) FILTER (WHERE day = ${utcDay(now)}::date), 0)::int AS today,
      COALESCE(SUM(sent), 0)::int AS month,
      COALESCE(SUM(failed) FILTER (WHERE day = ${utcDay(now)}::date), 0)::int AS failed
    FROM mail_provider_usage
    WHERE provider_id = ANY(${ids}) AND day >= ${monthStart(now)}::date
    GROUP BY provider_id`;
  return ids.map((id) => {
    const r = rows.find((x) => x.id === id);
    return { id, today: r?.today ?? 0, month: r?.month ?? 0, failedToday: r?.failed ?? 0 };
  });
}
