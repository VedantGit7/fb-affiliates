/**
 * The email outbox (SPEC COMM-1). Every system email is a row in email_messages:
 *
 * - queueEmail(db, …)        in the caller's transaction where there is one. An email the partner
 *                             turned off is kept as SKIPPED, so staff can see why it was not sent.
 *                             A dedupe key makes queuing the same thing twice a no-op.
 * - deliverDueEmails(prisma)  the connector worker sends what is due, with retries after 1, 5, 30,
 *                             120 and 360 minutes, then marks it FAILED.
 * - deliverEmail(prisma, id)  the app sends one at once after queuing it (the worker retries).
 * - sendEmailNow(prisma, …)   security emails (codes, links): sent at once, logged without data.
 *
 * Emails are rendered when sent, from the data stored at queue time, in the recipient's language
 * (users.locale): staff wording for that language when there is some (email_templates), else the
 * built-in text in that language when it is switched on (brands.portal_languages) and translated,
 * else the English staff wording, else the built-in English. Queuing an email also makes the
 * in-app notification for it (NOTICES), which follows the person's own in-app choices.
 */

import { type Prisma, type PrismaClient, workingBrand } from '@fb/db';
import { isPortalLanguage, type Translate } from '@fb/i18n';
import { mailTranslate } from '@fb/i18n/server';
import { notificationPrefs, type PartnerNotification } from '@fb/shared/partners';
import { logger } from '@fb/telemetry/log';
import { appUrl, type Rendered, renderEmail } from './layout';
import { createNotification } from './notices';
import { sendWithProviders } from './providers';
import { applyOverride, NOTICES, type TemplateOverride, template } from './templates';
import type { MailAttachment, MailMessage, MailResult } from './transport';

const log = logger('mail');

type Db = PrismaClient | Prisma.TransactionClient;
export type Sender = (msg: MailMessage) => Promise<MailResult>;

export const EMAIL_BACKOFF_MINUTES = [1, 5, 30, 120, 360] as const;
export const EMAIL_MAX_ATTEMPTS = EMAIL_BACKOFF_MINUTES.length + 1;
/** A claimed email is left alone by other workers for this long while it is being sent. */
const LEASE_MINUTES = 10;
const FOOTER = 'Funded Beyond Partners';

export class UnknownEmailError extends Error {}

/**
 * Renders an email from its data (the sample data when none is given), with staff wording laid
 * over the built-in text when given, for sending or preview.
 */
export function renderTemplate(
  kind: string,
  data?: Record<string, unknown>,
  opts: {
    base?: string;
    override?: TemplateOverride | null;
    /** The language of the built-in text */
    locale?: string;
    unsubscribeUrl?: string;
  } = {},
): Rendered {
  const base = opts.base ?? appUrl();
  const tr = mailTranslate(opts.locale);
  const t = template(kind);
  if (!t) throw new UnknownEmailError(`Unknown email: ${kind}`);
  const optional = t.category !== 'security' && t.category !== 'account';
  const d = data ?? t.sample;
  return renderEmail(applyOverride(t.render(d, { appUrl: base, tr }), opts.override, d), {
    base,
    footer: FOOTER,
    manageUrl: optional ? `${base}/affiliate/settings` : undefined,
    unsubscribeUrl: opts.unsubscribeUrl,
    tr,
  });
}

export interface QueueInput {
  kind: string;
  /** The brand it is from (ROL-4); by default the partner's, else the one being worked in */
  brandId?: string;
  to: string;
  userId?: string | null;
  affiliateId?: string | null;
  data?: Record<string, unknown>;
  dedupeKey?: string;
  now?: Date;
  /** The language; by default the user's own (users.locale), else English */
  locale?: string;
  /** One of many (Partner news): sent after all other emails */
  bulk?: boolean;
}

/** The language if the programme offers it and it has translation files, else English. */
export async function offeredLanguage(
  db: Db,
  locale: string | null | undefined,
  brandId = workingBrand(),
): Promise<string> {
  if (!isPortalLanguage(locale) || locale === 'en') return 'en';
  const b = await db.brand.findUnique({ where: { id: brandId }, select: { portalLanguages: true } });
  return b?.portalLanguages.includes(locale) ? locale : 'en';
}

/** Translates what one person is sent (a notification, an answer of the Telegram bot). */
export async function translateFor(db: Db, userId: string): Promise<Translate> {
  return mailTranslate(await offeredLanguage(db, await localeOf(db, { userId })));
}

/**
 * How an email is worded in a language: the staff wording for it (else the English one, unless the
 * built-in text is in the language itself) and the language of the built-in text.
 */
export async function emailWording(
  db: Db,
  kind: string,
  locale: string,
  brandId = workingBrand(),
): Promise<{ override: TemplateOverride | null; locale: string }> {
  const builtIn = await offeredLanguage(db, locale, brandId);
  const rows = await db.emailTemplate.findMany({
    where: { brandId, kind, locale: { in: [...new Set([locale, 'en'])] } },
    select: { locale: true, subject: true, heading: true, body: true, actionLabel: true, note: true },
  });
  const override =
    rows.find((r) => r.locale === locale) ??
    (builtIn === 'en' ? rows.find((r) => r.locale === 'en') : undefined) ??
    null;
  return { override, locale: builtIn };
}

async function localeOf(db: Db, input: { userId?: string | null; locale?: string }): Promise<string> {
  if (input.locale) return input.locale;
  if (!input.userId) return 'en';
  return (
    (await db.user.findUnique({ where: { id: input.userId }, select: { locale: true } }))?.locale ?? 'en'
  );
}

/** The recipient's name, so every email's wording can use {name} and {firstName}. */
async function withName(db: Db, input: QueueInput): Promise<Record<string, unknown>> {
  const data = input.data ?? {};
  if (data.name != null || !input.userId) return data;
  const u = await db.user.findUnique({ where: { id: input.userId }, select: { name: true } });
  return u ? { ...data, name: u.name } : data;
}

/**
 * Queues an email. Returns its ID, or null when it was already queued (same dedupe key).
 * Safe inside a transaction: a duplicate never raises an error.
 */
export async function queueEmail(db: Db, input: QueueInput): Promise<string | null> {
  const t = template(input.kind);
  if (!t) throw new UnknownEmailError(`Unknown email: ${input.kind}`);
  if (t.category === 'security') throw new Error(`${input.kind} is sent at once with sendEmailNow`);
  const data = await withName(db, input);
  const now = input.now ?? new Date();

  let skip: string | null = null;
  if (t.category !== 'account') {
    const prefs = input.affiliateId
      ? notificationPrefs(
          (
            await db.affiliate.findUnique({
              where: { id: input.affiliateId },
              select: { notificationPrefs: true },
            })
          )?.notificationPrefs,
        )
      : null;
    if (prefs && !prefs[t.category as PartnerNotification]) skip = 'Turned off by the partner';
  }
  const locale = await localeOf(db, input);
  const wording = await emailWording(db, input.kind, locale);
  const subject = renderTemplate(input.kind, data, wording).subject.replace(/\s+/g, ' ').slice(0, 300);
  const brandId =
    input.brandId ??
    (input.affiliateId
      ? (await db.affiliate.findUnique({ where: { id: input.affiliateId }, select: { brandId: true } }))
          ?.brandId
      : undefined) ??
    workingBrand();
  const row = {
    brandId,
    kind: input.kind,
    locale,
    toEmail: input.to,
    userId: input.userId ?? null,
    affiliateId: input.affiliateId ?? null,
    subject,
    data: data as Prisma.InputJsonValue,
    status: skip ? ('SKIPPED' as const) : ('QUEUED' as const),
    error: skip,
    nextAttemptAt: skip ? null : now,
    createdAt: now,
    bulk: !!input.bulk,
  };
  let id: string | null;
  if (!input.dedupeKey) id = (await db.emailMessage.create({ data: row, select: { id: true } })).id;
  else {
    const made = await db.emailMessage.createMany({
      data: [{ ...row, dedupeKey: input.dedupeKey }],
      skipDuplicates: true,
    });
    if (!made.count) return null;
    id =
      (await db.emailMessage.findUnique({ where: { dedupeKey: input.dedupeKey }, select: { id: true } }))
        ?.id ?? null;
  }
  // The in-app notification for the same thing (whether or not the email is sent)
  const notice = NOTICES[input.kind];
  if (notice && input.userId)
    await createNotification(db, {
      userId: input.userId,
      category: notice.category,
      kind: input.kind,
      title: subject,
      body: notice.body?.(data, mailTranslate(wording.locale)) ?? null,
      url: notice.url(data),
      brandId,
      dedupeKey: input.dedupeKey ? `email:${input.dedupeKey}` : null,
      now,
    });
  return id;
}

/**
 * Who a brand's emails come from (ROL-4): its own sender and reply address when staff set them,
 * else the installation's sender.
 */
export async function brandSender(db: Db, brandId: string): Promise<{ from?: string; replyTo?: string }> {
  const b = await db.brand
    .findUnique({
      where: { id: brandId },
      select: { name: true, senderName: true, senderEmail: true, replyTo: true },
    })
    .catch(() => null);
  if (!b) return {};
  const name = (b.senderName || b.name).replace(/["<>\r\n]/g, '');
  return {
    ...(b.senderEmail && { from: `"${name}" <${b.senderEmail}>` }),
    ...(b.replyTo && { replyTo: b.replyTo }),
  };
}

/** Sends a security email at once. Nothing it contains (codes, links) is stored. */
export async function sendEmailNow(
  prisma: Db,
  input: Omit<QueueInput, 'dedupeKey'>,
  opts: { send?: Sender } = {},
): Promise<MailResult> {
  return sendAndLog(prisma, input, opts, null);
}

/**
 * Like sendEmailNow, but only once per key, even with several workers: the log row is claimed
 * with the key before the email goes. Null when it was already sent (or tried) with this key.
 */
export async function sendEmailOnce(
  prisma: Db,
  input: Omit<QueueInput, 'dedupeKey'>,
  key: string,
  opts: { send?: Sender } = {},
): Promise<MailResult | null> {
  const t = template(input.kind);
  if (!t) throw new UnknownEmailError(`Unknown email: ${input.kind}`);
  const made = await prisma.emailMessage.createMany({
    data: [
      {
        brandId: input.brandId ?? workingBrand(),
        kind: input.kind,
        locale: 'en',
        toEmail: input.to,
        userId: input.userId ?? null,
        affiliateId: input.affiliateId ?? null,
        subject: t.label,
        data: {},
        // Not QUEUED: the email job must not pick it up; it is sent right here
        status: 'SKIPPED',
        error: 'Sending',
        dedupeKey: key,
      },
    ],
    skipDuplicates: true,
  });
  if (!made.count) return null;
  const row = await prisma.emailMessage.findUniqueOrThrow({
    where: { dedupeKey: key },
    select: { id: true },
  });
  return sendAndLog(prisma, input, opts, row.id);
}

async function sendAndLog(
  prisma: Db,
  input: Omit<QueueInput, 'dedupeKey'>,
  opts: { send?: Sender },
  claimed: string | null,
): Promise<MailResult> {
  const t = template(input.kind);
  if (!t) throw new UnknownEmailError(`Unknown email: ${input.kind}`);
  const locale = await localeOf(prisma, input).catch(() => 'en');
  const brandId = input.brandId ?? workingBrand();
  const wording = await emailWording(prisma, input.kind, locale, brandId).catch(() => ({}));
  const r = renderTemplate(input.kind, input.data ?? {}, wording);
  const sender: Sender = opts.send ?? ((msg) => sendWithProviders(prisma, msg, { brandId }));
  const result = await sender({
    ...(await brandSender(prisma, brandId)),
    to: input.to,
    subject: r.subject,
    html: r.html,
    text: r.text,
  });
  const now = new Date();
  const logged = {
    brandId,
    locale,
    // Sign-in codes are in the subject; keep the subject without them
    subject: t.category === 'security' ? t.label : r.subject.slice(0, 300),
    status: result.ok ? ('SENT' as const) : ('FAILED' as const),
    error: result.ok ? null : (result.error ?? 'not sent').slice(0, 500),
    attempts: 1,
    sentAt: result.ok ? now : null,
    transport: result.transport,
    messageId: result.messageId ?? null,
  };
  await (claimed
    ? prisma.emailMessage.update({ where: { id: claimed }, data: logged })
    : prisma.emailMessage.create({
        data: {
          ...logged,
          kind: input.kind,
          toEmail: input.to,
          userId: input.userId ?? null,
          affiliateId: input.affiliateId ?? null,
          data: {},
        },
      })
  ).catch((e) => log.error('could not log a security email', e));
  return result;
}

export interface DeliveryResult {
  id: string;
  status: 'SENT' | 'QUEUED' | 'FAILED';
  error?: string;
}

/** Claims due emails (or the one given), so no other worker sends them at the same time. */
async function claim(
  prisma: PrismaClient,
  now: Date,
  opts: { id?: string; limit: number; affiliateIds?: string[]; bulk?: boolean },
) {
  const only = opts.affiliateIds ?? null;
  const bulk = opts.bulk ?? null;
  return prisma.$transaction(async (tx) => {
    const rows = opts.id
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM email_messages WHERE id = ${opts.id} AND status = 'QUEUED'
          FOR NO KEY UPDATE SKIP LOCKED`
      : await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM email_messages
          WHERE status = 'QUEUED' AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
            AND (${only}::text[] IS NULL OR affiliate_id = ANY(${only}::text[]))
            AND (${bulk}::boolean IS NULL OR bulk = ${bulk}::boolean)
          ORDER BY bulk, next_attempt_at NULLS FIRST, created_at
          LIMIT ${opts.limit}
          FOR NO KEY UPDATE SKIP LOCKED`;
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    await tx.emailMessage.updateMany({
      where: { id: { in: ids } },
      data: { nextAttemptAt: new Date(now.getTime() + LEASE_MINUTES * 60_000) },
    });
    return tx.emailMessage.findMany({ where: { id: { in: ids } } });
  });
}

/** Attachments kept beside the email: a scheduled report's file, only to the person it was made for. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
async function attachmentsOf(
  prisma: PrismaClient,
  m: { userId: string | null; data: unknown },
  now: Date,
): Promise<{ attachments?: MailAttachment[] }> {
  const fileId = (m.data as { attachmentFileId?: unknown } | null)?.attachmentFileId;
  if (typeof fileId !== 'string' || !m.userId) return {};
  const f = await prisma.reportFile.findFirst({
    where: { id: fileId, userId: m.userId, expiresAt: { gt: now } },
    select: { name: true, bytes: true, format: true },
  });
  if (!f || f.bytes.length > ATTACHMENT_MAX_BYTES) return {};
  const type: Record<string, string> = {
    CSV: 'text/csv',
    XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    PDF: 'application/pdf',
  };
  return { attachments: [{ filename: f.name, content: Buffer.from(f.bytes), contentType: type[f.format] }] };
}

/**
 * A way out of Partner news in the email itself: a link in the footer, and the headers mail
 * programs use for their own Unsubscribe button (RFC 2369, one-click RFC 8058).
 */
export const unsubscribeUrl = (token: string, base = appUrl()) =>
  `${base}/unsubscribe?t=${encodeURIComponent(token)}`;
async function unsubscribeOf(prisma: PrismaClient, m: { id: string; kind: string }) {
  if (m.kind !== 'program_news') return null;
  const r = await prisma.broadcastRecipient.findUnique({
    where: { emailId: m.id },
    select: { token: true },
  });
  if (!r?.token) return null;
  return {
    url: unsubscribeUrl(r.token),
    headers: {
      'List-Unsubscribe': `<${appUrl()}/api/unsubscribe?t=${encodeURIComponent(r.token)}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

async function send(
  prisma: PrismaClient,
  m: Awaited<ReturnType<typeof claim>>[number],
  now: Date,
  given: Sender | undefined,
): Promise<DeliveryResult> {
  // The brand's email services in order (Admin → Email services), then the server's settings
  const sender: Sender = given ?? ((msg) => sendWithProviders(prisma, msg, { brandId: m.brandId, now }));
  let result: MailResult;
  try {
    const out = await unsubscribeOf(prisma, m);
    const r = renderTemplate(m.kind, (m.data ?? {}) as Record<string, unknown>, {
      ...(await emailWording(prisma, m.kind, m.locale, m.brandId)),
      unsubscribeUrl: out?.url,
    });
    result = await sender({
      ...(await brandSender(prisma, m.brandId)),
      to: m.toEmail,
      subject: r.subject,
      html: r.html,
      text: r.text,
      ...(await attachmentsOf(prisma, m, now)),
      ...(out && { headers: out.headers }),
    });
  } catch (e) {
    result = { ok: false, transport: 'log', error: e instanceof Error ? e.message : String(e) };
  }
  const attempts = m.attempts + 1;
  if (result.ok) {
    await prisma.emailMessage.update({
      where: { id: m.id },
      data: {
        status: 'SENT',
        attempts,
        sentAt: now,
        nextAttemptAt: null,
        error: null,
        transport: result.transport,
        messageId: result.messageId ?? null,
      },
    });
    return { id: m.id, status: 'SENT' };
  }
  const error = (result.error ?? 'not sent').slice(0, 500);
  // Every email service is used up for now: it waits for the first to start again, and the wait
  // does not count as a try (Partner news to more partners than a day's allowance)
  if (result.deferUntil) {
    await prisma.emailMessage.update({
      where: { id: m.id },
      data: { status: 'QUEUED', error, transport: result.transport, nextAttemptAt: result.deferUntil },
    });
    return { id: m.id, status: 'QUEUED', error };
  }
  const wait = EMAIL_BACKOFF_MINUTES[attempts - 1];
  const final = result.final || attempts >= EMAIL_MAX_ATTEMPTS || wait == null;
  await prisma.emailMessage.update({
    where: { id: m.id },
    data: {
      status: final ? 'FAILED' : 'QUEUED',
      attempts,
      error,
      transport: result.transport,
      nextAttemptAt: final ? null : new Date(now.getTime() + (wait ?? 0) * 60_000),
    },
  });
  return { id: m.id, status: final ? 'FAILED' : 'QUEUED', error };
}

/** Sends the emails that are due (the worker calls this every tick). */
export async function deliverDueEmails(
  prisma: PrismaClient,
  opts: {
    now?: Date;
    limit?: number;
    send?: Sender /** Only these partners' emails (tests) */;
    affiliateIds?: string[];
    /** Only Partner news (true) or only everything else (false); left out: both, news last */
    bulk?: boolean;
    /** Emails sent side by side */
    concurrency?: number;
  } = {},
): Promise<DeliveryResult[]> {
  const now = opts.now ?? new Date();
  const due = await claim(prisma, now, {
    limit: opts.limit ?? 50,
    affiliateIds: opts.affiliateIds,
    bulk: opts.bulk,
  });
  due.sort((a, b) => Number(a.bulk) - Number(b.bulk));
  const out: DeliveryResult[] = [];
  const next = async () => {
    for (let m = due.shift(); m; m = due.shift()) out.push(await send(prisma, m, now, opts.send));
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 1) }, next));
  return out;
}

/** Sends one queued email at once (after queuing it from a request). The worker retries failures. */
export async function deliverEmail(
  prisma: PrismaClient,
  id: string | null,
  opts: { now?: Date; send?: Sender } = {},
): Promise<DeliveryResult | null> {
  if (!id) return null;
  const now = opts.now ?? new Date();
  try {
    const [m] = await claim(prisma, now, { id, limit: 1 });
    return m ? await send(prisma, m, now, opts.send) : null;
  } catch (e) {
    log.error('could not send at once; the worker will retry', e);
    return null;
  }
}

/** Queues a failed or skipped email again, as a new try (staff "Send again"). */
export async function resendEmail(prisma: PrismaClient, id: string, now = new Date()): Promise<boolean> {
  const m = await prisma.emailMessage.findUnique({ where: { id }, select: { kind: true, status: true } });
  const t = m && template(m.kind);
  if (!m || !t || t.category === 'security' || m.status !== 'FAILED') return false;
  const r = await prisma.emailMessage.updateMany({
    where: { id, status: 'FAILED' },
    data: { status: 'QUEUED', attempts: 0, nextAttemptAt: now, error: null },
  });
  return r.count === 1;
}
