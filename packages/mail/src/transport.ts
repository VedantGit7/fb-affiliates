/**
 * Email transport (SPEC COMM, STACK: Email). Moved from apps/web in step 1.10 so the worker can
 * send too.
 *
 * Picks the transport from the environment:
 *   1. SMTP_HOST set   → SMTP through Nodemailer (any provider; Mailpit in development)
 *   2. RESEND_API_KEY  → Resend API
 *   3. neither         → development only: the message is logged, not sent.
 *                        In production this is an error.
 * The brand's own email services (Admin → Email services, providers.ts) come before these.
 *
 * Every caller gets an honest result. Refferq's code reported "sent" even when
 * Resend returned an error.
 */
import { logger } from '@fb/telemetry/log';
import type { Transporter } from 'nodemailer';

const log = logger('mailer');

export interface MailAttachment {
  filename: string;
  content: string | Buffer;
  contentType?: string;
}

export interface MailMessage {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  from?: string;
  attachments?: MailAttachment[];
  /** Extra headers, e.g. List-Unsubscribe */
  headers?: Record<string, string>;
}

export type MailTransportName = 'smtp' | 'resend' | 'log';

export interface MailResult {
  ok: boolean;
  /** How it went: the server's settings, or `provider:<name>` (Admin → Email services) */
  transport: MailTransportName | `provider:${string}`;
  messageId?: string;
  error?: string;
  /** Not sent because every email service is used up: try again then, without counting a try */
  deferUntil?: Date;
  /** Trying again would not help (the recipient is refused, or not allowed on this server) */
  final?: boolean;
}

/**
 * EMAIL_ONLY_TO: a staging server sends only to these addresses and @domains (comma-separated), so
 * test data never emails real partners. Returns why the email is not sent, or null.
 */
export function recipientsAllowed(
  to: string | string[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const only = (env.EMAIL_ONLY_TO ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!only.length) return null;
  const address = (s: string) => (s.match(/<([^>]+)>/)?.[1] ?? s).trim().toLowerCase();
  const refused = (Array.isArray(to) ? to : [to])
    .map(address)
    .filter((a) => !only.some((o) => (o.startsWith('@') ? a.endsWith(o) : a === o)));
  return refused.length
    ? `Not sent: this server sends only to EMAIL_ONLY_TO (${refused.length} other address)`
    : null;
}

export function defaultFrom(): string {
  return (
    process.env.EMAIL_FROM || process.env.RESEND_FROM_EMAIL || 'Funded Beyond Partners <no-reply@localhost>'
  );
}

export function activeTransport(env: NodeJS.ProcessEnv = process.env): MailTransportName {
  if (env.SMTP_HOST) return 'smtp';
  if (env.RESEND_API_KEY) return 'resend';
  return 'log';
}

let smtp: Transporter | null = null;

async function getSmtp(): Promise<Transporter> {
  if (!smtp) {
    const nodemailer = await import('nodemailer');
    const port = Number(process.env.SMTP_PORT || 587);
    smtp = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
        : undefined,
    });
  }
  return smtp;
}

/** Plain-text fallback for clients that do not render HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function sendMail(msg: MailMessage): Promise<MailResult> {
  const transport = activeTransport();
  const blocked = recipientsAllowed(msg.to);
  if (blocked) return { ok: false, transport, error: blocked, final: true };
  const from = msg.from || defaultFrom();
  const text = msg.text ?? htmlToText(msg.html);

  try {
    if (transport === 'smtp') {
      const info = await (await getSmtp()).sendMail({
        from,
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        text,
        replyTo: msg.replyTo,
        attachments: msg.attachments,
        headers: msg.headers,
      });
      return { ok: true, transport, messageId: info.messageId };
    }

    if (transport === 'resend') {
      const { Resend } = await import('resend');
      const { data, error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
        from,
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        text,
        replyTo: msg.replyTo,
        attachments: msg.attachments?.map((a) => ({
          filename: a.filename,
          content: typeof a.content === 'string' ? Buffer.from(a.content) : a.content,
          contentType: a.contentType,
        })),
        headers: msg.headers,
      });
      if (error) return { ok: false, transport, error: error.message };
      return { ok: true, transport, messageId: data?.id };
    }

    if (process.env.NODE_ENV === 'production') {
      return {
        ok: false,
        transport,
        error: 'No email transport configured (set SMTP_HOST or RESEND_API_KEY)',
      };
    }
    const files = msg.attachments?.length
      ? ` attachments=${msg.attachments.map((a) => a.filename).join(',')}`
      : '';
    log.info(`no mail server is set, so this was not sent: "${msg.subject}"${files}`);
    return { ok: true, transport };
  } catch (err) {
    return { ok: false, transport, error: err instanceof Error ? err.message : String(err) };
  }
}
