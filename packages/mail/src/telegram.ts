/**
 * The partners' Telegram bot (SPEC BEY-16), outgoing side: calls to Telegram's Bot API and the
 * worker's pass that sends notifications to people who connected it. What people write to the bot
 * is answered by the web app (lib/telegram-bot.ts).
 *
 * The bot's token is part of every address, so no error from here ever contains an address.
 * TELEGRAM_API_URL points development and tests at the local simulator.
 */
import { type Prisma, type PrismaClient, workingBrand } from '@fb/db';
import { telegramHtml } from '@fb/shared/chat-alerts';
import { decryptSecret, encryptSecret } from '@fb/shared/secret-box';
import { appUrl } from './layout';
import { translateFor } from './outbox';

type Db = PrismaClient | Prisma.TransactionClient;
const SECRET = 'telegram_bot';
const TIMEOUT_MS = 10_000;
/** Notifications older than this are not sent any more (the worker or Telegram was down) */
const MAX_AGE_MS = 24 * 3_600_000;
/** One person's notifications in one go become one message when there are more than this */
const SEPARATE = 3;
const LISTED = 10;

export interface TelegramBot {
  enabled: boolean;
  username: string;
  botId: string;
  token: string;
  /** SHA-256 of the key Telegram sends with every update */
  secretHash: string;
}
type Stored = Omit<TelegramBot, 'token'> & { tokenEncrypted: string };

export async function readTelegramBot(db: Db, brandId = workingBrand()): Promise<TelegramBot | null> {
  const b = await db.brand.findUnique({ where: { id: brandId }, select: { telegramBot: true } });
  const t = b?.telegramBot as Partial<Stored> | null | undefined;
  if (!t?.tokenEncrypted || !t.username || !t.secretHash) return null;
  return {
    enabled: !!t.enabled,
    username: t.username,
    botId: String(t.botId ?? ''),
    token: decryptSecret(t.tokenEncrypted, SECRET),
    secretHash: t.secretHash,
  };
}

export async function writeTelegramBot(db: Db, bot: TelegramBot | null, brandId = workingBrand()) {
  const { token, ...rest } = bot ?? { token: '' };
  const stored = bot ? { ...rest, tokenEncrypted: encryptSecret(token, SECRET) } : {};
  await db.brand.update({ where: { id: brandId }, data: { telegramBot: stored as Prisma.InputJsonValue } });
}

export interface TelegramAnswer {
  ok: boolean;
  status: number | null;
  error: string | null;
  /** Seconds Telegram asks us to wait */
  retryAfter: number | null;
  // biome-ignore lint/suspicious/noExplicitAny: each method answers with its own shape
  result: any;
}

export interface TelegramOptions {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
}

/** One call to the Bot API. */
export async function telegramCall(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  opts: TelegramOptions = {},
): Promise<TelegramAnswer> {
  const base = ((opts.env ?? process.env).TELEGRAM_API_URL || 'https://api.telegram.org').replace(/\/+$/, '');
  const fail = (error: string, status: number | null = null): TelegramAnswer => ({
    ok: false,
    status,
    error,
    retryAfter: null,
    result: null,
  });
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(`${base}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    return fail(
      e instanceof Error && e.name === 'TimeoutError'
        ? 'Telegram did not answer in time'
        : 'Telegram could not be reached',
    );
  }
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    description?: string;
    result?: unknown;
    parameters?: { retry_after?: number };
  } | null;
  if (body?.ok) return { ok: true, status: res.status, error: null, retryAfter: null, result: body.result };
  return {
    ...fail(
      String(body?.description ?? `HTTP ${res.status}`)
        .replaceAll(token, '…')
        .slice(0, 200),
      res.status,
    ),
    retryAfter: body?.parameters?.retry_after ?? null,
  };
}

export const sendTelegram = (token: string, chatId: string, html: string, opts: TelegramOptions = {}) =>
  telegramCall(
    token,
    'sendMessage',
    { chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
    opts,
  );

/** The chat is gone for good: the person blocked the bot or deleted their account. */
const chatGone = (r: TelegramAnswer) =>
  r.status === 403 || (r.status === 400 && /chat not found/i.test(r.error ?? ''));

export interface TelegramRun {
  people: number;
  sent: number;
  failed: number;
  removed: number;
}

/** The worker: sends new notifications to the people who connected the bot and want them there. */
export async function deliverDueTelegrams(
  prisma: PrismaClient,
  opts: TelegramOptions & {
    now?: Date;
    limit?: number /** Only these people's (tests) */;
    userIds?: string[];
  } = {},
): Promise<TelegramRun> {
  const out: TelegramRun = { people: 0, sent: 0, failed: 0, removed: 0 };
  const now = opts.now ?? new Date();
  const only = opts.userIds ?? null;
  // Claimed by clearing the flag; what cannot be sent now gets it back
  const claimed = await prisma.$queryRaw<{ id: string; user_id: string; created_at: Date }[]>`
    UPDATE notifications SET telegram_pending = false
    WHERE id IN (
      SELECT id FROM notifications WHERE telegram_pending = true
        AND (${only}::text[] IS NULL OR user_id = ANY(${only}::text[]))
      ORDER BY created_at LIMIT ${opts.limit ?? 500} FOR NO KEY UPDATE SKIP LOCKED)
    RETURNING id, user_id, created_at`;
  const fresh = claimed.filter((c) => now.getTime() - c.created_at.getTime() < MAX_AGE_MS);
  if (!fresh.length) return out;
  const bot = await readTelegramBot(prisma);
  if (!bot?.enabled) return out;
  const people = await prisma.telegramLink.findMany({
    where: { userId: { in: [...new Set(fresh.map((c) => c.user_id))] }, user: { status: 'ACTIVE' } },
    select: {
      userId: true,
      chatId: true,
      user: {
        select: {
          notifications: {
            where: { id: { in: fresh.map((c) => c.id) } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, title: true, body: true, url: true },
          },
        },
      },
    },
  });
  out.people = people.length;
  const putBack = (ids: string[]) =>
    prisma.notification.updateMany({ where: { id: { in: ids } }, data: { telegramPending: true } });
  for (let i = 0; i < people.length; i++) {
    const p = people[i] as (typeof people)[number];
    const list = p.user.notifications;
    const tr = await translateFor(prisma, p.userId);
    const messages =
      list.length > SEPARATE
        ? [
            {
              ids: list.map((n) => n.id),
              html: telegramHtml({
                title: tr('{n} new notifications', { n: list.length }),
                body: [
                  ...list.slice(0, LISTED).map((n) => `• ${n.title}`),
                  ...(list.length > LISTED ? [tr('and {n} more', { n: list.length - LISTED })] : []),
                ].join('\n'),
                link: `${appUrl()}/affiliate`,
              }),
            },
          ]
        : list.map((n) => ({
            ids: [n.id],
            html: telegramHtml({ title: n.title, body: n.body, link: n.url && `${appUrl()}${n.url}` }),
          }));
    for (let k = 0; k < messages.length; k++) {
      const r = await sendTelegram(
        bot.token,
        p.chatId,
        (messages[k] as (typeof messages)[number]).html,
        opts,
      );
      if (r.ok) {
        out.sent++;
        await prisma.telegramLink.updateMany({ where: { userId: p.userId }, data: { lastSentAt: now } });
        continue;
      }
      if (chatGone(r)) {
        out.removed++;
        await prisma.telegramLink.deleteMany({ where: { userId: p.userId, chatId: p.chatId } });
        break;
      }
      out.failed++;
      if (r.status === 400) continue; // this one message; trying again gives the same answer
      // Telegram is down, our token is wrong or we are too fast: everything left waits for the next run
      await putBack([
        ...messages.slice(k).flatMap((m) => m.ids),
        ...people.slice(i + 1).flatMap((x) => x.user.notifications.map((n) => n.id)),
      ]);
      return out;
    }
  }
  return out;
}
