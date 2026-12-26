/**
 * The partners' Telegram bot (SPEC BEY-16): staff set it up, partners connect it from their
 * settings, and it answers their commands. Notifications to connected partners are sent by the
 * worker (@fb/mail telegram.ts).
 *
 * The bot shows a person what their own portal shows them, and nothing else: each command asks the
 * public API's handlers as that person, so permissions, hidden columns, agreements due and the
 * account's status all count. Only private chats are answered. Whoever opens the connected chat
 * sees the numbers, so connecting sends the person an email.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hitRateLimit } from '@fb/db';
import { matchLanguage, msg, PORTAL_LANGUAGE_KEYS, type Translate } from '@fb/i18n';
import { mailTranslate } from '@fb/i18n/server';
import { readTelegramBot, type TelegramBot, telegramCall, translateFor, writeTelegramBot } from '@fb/mail';
import { escapeTelegram as esc, TELEGRAM_TOKEN } from '@fb/shared/chat-alerts';
import { formatMoney } from '@fb/shared/currencies';
import { localDay, zoneName } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { logger } from '@fb/telemetry/log';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { type ApiCaller, heldPermissions } from './api-keys';
import { ApiError } from './api-v1/forward';
import { handlers } from './api-v1/handlers';
import { offeredLanguages } from './languages';
import { notify } from './notify';
import { prisma } from './prisma';
import { appOrigin } from './security-headers';

const log = logger('telegram');

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const WEBHOOK_PATH = '/api/webhook/telegram';
const CODE_MINUTES = 10;

// ─── Set up by staff ─────────────────────────────────────────────────

export async function telegramView() {
  const [bot, connected] = await Promise.all([readTelegramBot(prisma), prisma.telegramLink.count()]);
  return {
    bot: bot && { enabled: bot.enabled, username: bot.username },
    connected,
    // Telegram only calls https addresses; on a computer in development the simulator takes any
    publicAddress: appOrigin().startsWith('https://') || !!process.env.TELEGRAM_API_URL,
  };
}

export const telegramInput = z
  .object({
    enabled: z.boolean(),
    /** Left out or empty: keep the saved one */
    token: z
      .string()
      .trim()
      .refine((t) => !t || TELEGRAM_TOKEN.test(t), 'This is not a bot token. Copy it from BotFather.')
      .optional(),
  })
  .strict();

const COMMANDS = [
  ['balance', msg('Your balance and next payment')],
  ['today', msg('Today’s clicks, sign-ups and sales')],
  ['sales', msg('Your latest commissions')],
  ['help', msg('What this bot can do')],
  ['stop', msg('Disconnect this chat')],
] as const;

/** The commands in Telegram's menu: in English, and in each language the programme offers. */
async function setCommands(token: string) {
  const languages = await offeredLanguages();
  for (const l of PORTAL_LANGUAGE_KEYS) {
    const tr = mailTranslate(l);
    const on = l === 'en' || languages.includes(l);
    await telegramCall(token, on ? 'setMyCommands' : 'deleteMyCommands', {
      ...(on && {
        commands: COMMANDS.map(([command, description]) => ({ command, description: tr(description) })),
      }),
      ...(l !== 'en' && { language_code: l }),
    });
  }
}

/** After the offered languages change. The bot works without; its menu just stays as it was. */
export async function refreshTelegramCommands(): Promise<void> {
  const bot = await readTelegramBot(prisma);
  if (bot?.enabled) await setCommands(bot.token);
}

/** Saves, and tells Telegram where to send messages (or to stop). Nothing is saved if it refuses. */
export async function saveTelegram(
  input: z.infer<typeof telegramInput>,
): Promise<{ error: string } | { before: string | null; after: string; changedBot: boolean }> {
  const old = await readTelegramBot(prisma);
  const token = input.token || old?.token;
  if (!token) return { error: 'Enter the bot’s token' };
  const who = await telegramCall(token, 'getMe');
  if (!who.ok)
    return {
      error: who.status === 401 || who.status === 404 ? 'Telegram does not know this token' : `${who.error}`,
    };
  const username = String(who.result?.username ?? '');
  const botId = String(who.result?.id ?? '');
  if (!who.result?.is_bot || !/^\w{3,64}$/.test(username)) return { error: 'This token is not a bot’s' };
  const secret = randomBytes(32).toString('base64url');
  const set = input.enabled
    ? await telegramCall(token, 'setWebhook', {
        url: `${appOrigin()}${WEBHOOK_PATH}`,
        secret_token: secret,
        allowed_updates: ['message', 'my_chat_member'],
        drop_pending_updates: true,
      })
    : await telegramCall(token, 'deleteWebhook', { drop_pending_updates: true });
  if (!set.ok) return { error: `Telegram refused this: ${set.error}` };
  if (input.enabled) await setCommands(token);
  const changedBot = !!old && old.botId !== botId;
  if (changedBot) {
    await telegramCall(old.token, 'deleteWebhook');
    // A bot may only write to people who started it: they connect the new one themselves
    await prisma.telegramLink.deleteMany();
  }
  await writeTelegramBot(prisma, { enabled: input.enabled, username, botId, token, secretHash: sha(secret) });
  return { before: old?.username ?? null, after: username, changedBot };
}

export async function removeTelegram(): Promise<string | null> {
  const old = await readTelegramBot(prisma);
  if (!old) return null;
  await telegramCall(old.token, 'deleteWebhook');
  await writeTelegramBot(prisma, null);
  await prisma.telegramLink.deleteMany();
  return old.username;
}

/** The Check button: does Telegram know the bot, and do its messages reach us? */
export async function checkTelegram(): Promise<{ ok: boolean; message: string }> {
  const bot = await readTelegramBot(prisma);
  if (!bot) return { ok: false, message: 'Save a bot first' };
  const r = await telegramCall(bot.token, 'getWebhookInfo');
  if (!r.ok) return { ok: false, message: r.error ?? 'Telegram did not answer' };
  if (!bot.enabled) return { ok: true, message: `Telegram knows @${bot.username}. The bot is switched off.` };
  if (r.result?.url !== `${appOrigin()}${WEBHOOK_PATH}`)
    return { ok: false, message: 'Telegram sends this bot’s messages somewhere else. Save again to fix it.' };
  if (r.result?.last_error_message && Date.now() / 1000 - Number(r.result.last_error_date) < 3600)
    return {
      ok: false,
      message: `Telegram could not reach us: ${String(r.result.last_error_message).slice(0, 150)}`,
    };
  return { ok: true, message: `@${bot.username} is connected and its messages reach us.` };
}

// ─── Connected by a partner ──────────────────────────────────────────

/** What a partner's settings show; null when there is no bot to connect. */
export async function telegramFor(userId: string) {
  const bot = await readTelegramBot(prisma);
  if (!bot?.enabled) return null;
  const link = await prisma.telegramLink.findUnique({
    where: { userId },
    select: { username: true, createdAt: true },
  });
  return {
    bot: bot.username,
    connected: link && { username: link.username, since: link.createdAt.toISOString() },
  };
}

/** A link that connects whoever opens it in Telegram, once, within 10 minutes. */
export async function telegramConnectLink(userId: string, now = new Date()) {
  const bot = await readTelegramBot(prisma);
  if (!bot?.enabled) return null;
  const code = randomBytes(24).toString('base64url');
  const data = { codeHash: sha(code), expiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000) };
  await prisma.telegramLinkCode.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return { url: `https://t.me/${bot.username}?start=${code}`, minutes: CODE_MINUTES };
}

export async function disconnectTelegram(userId: string): Promise<boolean> {
  const [links] = await prisma.$transaction([
    prisma.telegramLink.deleteMany({ where: { userId } }),
    prisma.telegramLinkCode.deleteMany({ where: { userId } }),
  ]);
  return links.count > 0;
}

// ─── What people write to the bot ────────────────────────────────────

/** Messages answered per chat per minute; more are ignored */
const PER_CHAT = { max: 20, windowSeconds: 60 };

const update = z.object({
  message: z
    .object({
      chat: z.object({ id: z.number().int(), type: z.string() }),
      from: z
        .object({
          id: z.number().int(),
          username: z.string().max(64).optional(),
          language_code: z.string().max(35).optional(),
        })
        .optional(),
      text: z.string().max(5000).optional(),
    })
    .optional(),
  my_chat_member: z
    .object({
      chat: z.object({ id: z.number().int(), type: z.string() }),
      new_chat_member: z.object({ status: z.string() }),
    })
    .optional(),
});

/** Whether a call to our webhook is Telegram's: it repeats the key we gave it when saving. */
export function isTelegrams(bot: TelegramBot, headers: Headers): boolean {
  const given = Buffer.from(sha(headers.get('x-telegram-bot-api-secret-token') ?? ''));
  const ours = Buffer.from(bot.secretHash);
  return given.length === ours.length && timingSafeEqual(given, ours);
}

/** Answers one update; null when there is nothing to say. */
export async function answerTelegram(request: Request, body: unknown, now = new Date()) {
  const parsed = update.safeParse(body);
  if (!parsed.success) return null;
  const { message: m, my_chat_member: member } = parsed.data;
  if (member) {
    // They blocked the bot
    if (member.chat.type === 'private' && ['kicked', 'left'].includes(member.new_chat_member.status))
      await prisma.telegramLink.deleteMany({ where: { chatId: String(member.chat.id) } });
    return null;
  }
  // In a group everybody would read the numbers
  if (!m?.text || m.chat.type !== 'private') return null;
  const chatId = String(m.chat.id);
  if (!(await hitRateLimit(prisma, 'telegram_chat', chatId, PER_CHAT)).allowed) return null;
  const [word = '', arg = ''] = m.text.trim().split(/\s+/);
  const command = word.toLowerCase().replace(/@\w+$/, '');
  // Somebody we do not know yet is answered in the language of their Telegram app
  const stranger = mailTranslate(matchLanguage(m.from?.language_code, await offeredLanguages()));
  const text =
    command === '/start' && arg
      ? await connect(chatId, m.from?.username ?? null, arg, now, stranger)
      : await reply(request, chatId, command, now, stranger);
  return {
    method: 'sendMessage',
    chat_id: m.chat.id,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  };
}

/** A text of ours with a link to the partner's settings where it says <link>…</link> */
const withSettings = (text: string) =>
  text.replace('<link>', `<a href="${esc(appOrigin())}/affiliate/settings">`).replace('</link>', '</a>');
const help = (tr: Translate) => COMMANDS.map(([c, d]) => `/${c} – ${esc(tr(d))}`).join('\n');

async function connect(
  chatId: string,
  username: string | null,
  code: string,
  now: Date,
  t: Translate,
): Promise<string> {
  const userId = await prisma.$transaction(async (tx) => {
    const c = await tx.telegramLinkCode.findUnique({
      where: { codeHash: sha(code) },
      select: { userId: true, expiresAt: true, user: { select: { role: true, status: true } } },
    });
    if (!c) return null;
    // Works once, also when it is too late
    const used = await tx.telegramLinkCode.deleteMany({ where: { userId: c.userId, codeHash: sha(code) } });
    if (!used.count || c.expiresAt <= now || c.user.role !== 'AFFILIATE' || c.user.status !== 'ACTIVE')
      return null;
    // One chat per person and one person per chat: the newest counts
    await tx.telegramLink.deleteMany({ where: { OR: [{ chatId }, { userId: c.userId }] } });
    await tx.telegramLink.create({ data: { userId: c.userId, chatId, username, createdAt: now } });
    return c.userId;
  });
  if (!userId) {
    // Telegram sends a message again when our answer got lost
    const known = await prisma.telegramLink.findUnique({ where: { chatId }, select: { userId: true } });
    if (known) {
      const tr = await translateFor(prisma, known.userId);
      return `${esc(tr('This chat is connected.'))}\n\n${help(tr)}`;
    }
    return withSettings(
      t('This link has expired or was already used. Make a new one in <link>your partner settings</link>.'),
    );
  }
  const tr = await translateFor(prisma, userId);
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      email: true,
      name: true,
      affiliates: { select: { id: true }, orderBy: { createdAt: 'asc' }, take: 1 },
    },
  });
  await notify({
    kind: 'telegram_connected',
    to: user.email,
    userId,
    affiliateId: user.affiliates[0]?.id,
    data: { name: user.name, username, at: now.toISOString() },
    now,
  });
  return [
    `<b>${esc(tr('Connected'))}</b>`,
    withSettings(
      tr(
        'You get your notifications here from now on. Choose which ones in <link>your partner settings</link>.',
      ),
    ),
    '',
    help(tr),
  ].join('\n');
}

async function reply(
  request: Request,
  chatId: string,
  command: string,
  now: Date,
  t: Translate,
): Promise<string> {
  const link = await prisma.telegramLink.findUnique({ where: { chatId }, select: { userId: true } });
  if (!link)
    return withSettings(
      t(
        'This bot is for Funded Beyond partners. To connect it, sign in and choose “Connect Telegram” in <link>your partner settings</link>.',
      ),
    );
  const tr = await translateFor(prisma, link.userId);
  if (command === '/stop') {
    await disconnectTelegram(link.userId);
    return withSettings(
      tr(
        'Disconnected. This chat gets nothing more. You can connect again in <link>your partner settings</link>.',
      ),
    );
  }
  const held = await heldPermissions(link.userId, 'PARTNER');
  if (!held) return esc(tr('Your partner account is not active, so there is nothing to show here.'));
  const caller: ApiCaller = {
    keyId: 'telegram',
    brandId: brandNow(),
    keyName: 'Telegram',
    audience: 'PARTNER',
    scopes: [],
    userId: link.userId,
    staffRole: null,
    partner: held.partner,
    permissions: held.permissions,
    expiresAt: null,
    limit: { max: 0, remaining: 0, resetAt: now },
  };
  try {
    if (command === '/balance') return await balance(request, caller, tr);
    if (command === '/today') return await today(request, caller, now, tr);
    if (command === '/sales') return await sales(request, caller, tr);
  } catch (e) {
    if (e instanceof ApiError && e.status !== 500) return esc(tr(e.message));
    log.error('command failed', e instanceof Error ? e.message : e);
    return esc(tr('Something went wrong on our side. Try again in a minute.'));
  }
  const known = command === '/help' || command === '/start';
  return `${known ? '' : `${esc(tr('I do not know that one.'))}\n\n`}${help(tr)}`;
}

const day = (tr: Translate, iso: string) =>
  new Date(iso).toLocaleDateString(tr.locale === 'en' ? 'en-GB' : tr.locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
const lines = (title: string, rows: [string, string][], note?: string) =>
  [
    `<b>${esc(title)}</b>`,
    ...rows.map(([k, v]) => `${esc(k)}: <b>${esc(v)}</b>`),
    ...(note ? ['', esc(note)] : []),
  ].join('\n');

async function balance(request: Request, caller: ApiCaller, tr: Translate): Promise<string> {
  const none = { request, caller, params: undefined, query: undefined, body: undefined };
  const b = await handlers.getBalance(none);
  const money = (cents: number) => formatMoney(cents, b.currency);
  return lines(tr('Your balance'), [
    [tr('Balance'), money(b.balance_cents)],
    [tr('In the hold period'), money(b.pending_cents)],
    [tr('Ready to be paid'), money(b.ready_cents)],
    ...(b.in_approval_cents || b.approved_cents
      ? ([[tr('Being paid'), money(b.in_approval_cents + b.approved_cents)]] as [string, string][])
      : []),
    [tr('Paid so far'), money(b.paid_cents)],
    ...(b.next_payment_date
      ? ([[tr('Next payment'), day(tr, b.next_payment_date)]] as [string, string][])
      : []),
  ]);
}

async function baseCurrency(): Promise<string> {
  const b = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { baseCurrency: true },
  });
  return b.baseCurrency;
}

const TODAY = [
  ['clicks', msg('Clicks')],
  ['signups', msg('Sign-ups')],
  ['purchases', msg('Purchases')],
  ['net_revenue_cents', msg('Net sales')],
  ['commission_cents', msg('Commission')],
] as const;

async function today(request: Request, caller: ApiCaller, now: Date, tr: Translate): Promise<string> {
  const zone = await reportTimeZone(prisma);
  const date = localDay(now, zone);
  // Without naming columns, so one that is hidden from partners is left out rather than refused
  const r = await handlers.ownReport({
    request,
    caller,
    params: undefined,
    query: { from: date, to: date, page: 1, page_size: 1 },
    body: undefined,
  });
  const currency = await baseCurrency();
  const values = r.totals as Record<string, number | null>;
  const rows = TODAY.filter(([k]) => r.measures.includes(k)).map(([k, label]): [string, string] => [
    tr(label),
    k.endsWith('_cents') ? formatMoney(values[k] ?? 0, currency) : String(values[k] ?? 0),
  ]);
  const note = [
    zone === 'UTC'
      ? tr('Days run from midnight UTC.')
      : tr('Days run from midnight, {city} time.', { city: zoneName(zone) }),
    r.as_of && tr('Updated at {time} UTC.', { time: r.as_of.slice(11, 16) }),
  ]
    .filter(Boolean)
    .join(' ');
  return lines(tr('Today, {date}', { date: day(tr, `${date}T12:00:00Z`) }), rows, note);
}

async function sales(request: Request, caller: ApiCaller, tr: Translate): Promise<string> {
  const r = await handlers.listOwnCommissions({
    request,
    caller,
    params: undefined,
    query: { period: '30d', page: 1, page_size: 5 },
    body: undefined,
  });
  if (!r.data.length) return esc(tr('No commissions in the last 30 days.'));
  const currency = await baseCurrency();
  const list = r.data.map((c) => {
    const what = [c.product || tr(String(c.kind ?? '')), tr(String(c.status ?? ''))]
      .filter(Boolean)
      .join(', ');
    const amount =
      typeof c.amount_cents === 'number' ? ` <b>${esc(formatMoney(c.amount_cents, currency))}</b>` : '';
    return `${day(tr, String(c.at))}:${amount} ${esc(what)}`;
  });
  return [
    `<b>${esc(tr('Your latest commissions'))}</b>`,
    ...list,
    '',
    `${esc(tr('{n} in the last 30 days.', { n: r.total }))} <a href="${esc(appOrigin())}/affiliate/reports">${esc(tr('See all'))}</a>`,
  ].join('\n');
}
