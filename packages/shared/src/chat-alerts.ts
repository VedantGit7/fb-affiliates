/**
 * Messages to chat apps (SPEC BEY-16): staff alerts to Slack and Discord channels through their
 * incoming webhooks, and the text of the partners' Telegram messages. Pure: addresses and
 * formatting; sending is in @fb/mail (alerts.ts, telegram.ts).
 *
 * Titles and texts can hold what outsiders typed (a partner's name, a provider's error), so every
 * format escapes it: nobody can mention a whole channel or hide a link behind other words.
 */
import { categoriesFor, type NotificationCategory } from './notifications';

export const ALERT_KINDS = {
  SLACK: {
    label: 'Slack',
    hosts: ['hooks.slack.com'],
    path: /^\/(services|workflows|triggers)\/[A-Za-z0-9/_-]+$/,
    example: 'https://hooks.slack.com/services/…',
    help: 'In Slack: create an app for your workspace, switch on Incoming Webhooks, add one for the channel and copy its address.',
  },
  DISCORD: {
    label: 'Discord',
    hosts: ['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com'],
    path: /^\/api(\/v\d+)?\/webhooks\/\d+\/[A-Za-z0-9_-]+$/,
    example: 'https://discord.com/api/webhooks/…',
    help: 'In Discord: channel settings → Integrations → Webhooks → New webhook, then copy its address.',
  },
} as const;
export type AlertKind = keyof typeof ALERT_KINDS;

/** What a channel can get: the staff notifications, except reminders meant for one person. */
export const ALERT_CATEGORIES: NotificationCategory[] = categoriesFor('staff').filter((c) => c !== 'tasks');

/**
 * Why an address cannot be used, or null. Only the services' own hosts are allowed, so a setting
 * cannot make the server call anything else. ALERT_EXTRA_HOSTS (host:port, comma-separated) adds
 * hosts for development and tests.
 */
export function alertUrlProblem(
  kind: AlertKind,
  raw: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const k = ALERT_KINDS[kind];
  const problem = `Enter the channel’s webhook address: ${k.example}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return problem;
  }
  const extra = (env.ALERT_EXTRA_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (extra.includes(u.host.toLowerCase())) return /^https?:$/.test(u.protocol) ? null : problem;
  return u.protocol === 'https:' &&
    !u.port &&
    !u.username &&
    !u.password &&
    (k.hosts as readonly string[]).includes(u.hostname.toLowerCase()) &&
    k.path.test(u.pathname)
    ? null
    : problem;
}

export interface ChatMessage {
  title: string;
  body?: string | null;
  /** An address of this app */
  link?: string | null;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Slack's own markup starts with <, so escaping &, < and > disarms mentions and links. */
const slackText = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    // bold, italic, strike, code: a zero-width space keeps the sign and stops the formatting
    .replace(/([*_~`])/g, '\u200b$1');

export function slackBody(m: ChatMessage): Record<string, unknown> {
  const lines = [
    `*${slackText(oneLine(m.title))}*`,
    ...(m.body ? [slackText(m.body.trim())] : []),
    ...(m.link ? [`<${m.link.replace(/[|<>\s]/g, encodeURIComponent).replace(/&/g, '&amp;')}|Open>`] : []),
  ];
  return { text: lines.join('\n'), unfurl_links: false, unfurl_media: false };
}

const discordText = (s: string) => s.replace(/([\\*_~`|>#[\]()<@:-])/g, '\\$1');

export function discordBody(m: ChatMessage): Record<string, unknown> {
  const content = [
    `**${discordText(oneLine(m.title))}**`,
    ...(m.body ? [discordText(m.body.trim())] : []),
    ...(m.link ? [`<${m.link}>`] : []),
  ].join('\n');
  // Discord takes 2000 characters. No mention ever works, whatever the text holds.
  return { content: content.slice(0, 2000), allowed_mentions: { parse: [] } };
}

const htmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Telegram's HTML (parse_mode HTML). */
export function telegramHtml(m: ChatMessage): string {
  return [
    `<b>${htmlText(oneLine(m.title))}</b>`,
    ...(m.body ? [htmlText(m.body.trim())] : []),
    ...(m.link ? [`<a href="${htmlText(m.link).replace(/"/g, '&quot;')}">Open in the portal</a>`] : []),
  ].join('\n');
}
export { htmlText as escapeTelegram };

/** A bot token as BotFather gives it: the bot's number, a colon and a key. */
export const TELEGRAM_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,64}$/;
