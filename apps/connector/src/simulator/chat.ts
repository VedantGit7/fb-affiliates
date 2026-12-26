/**
 * Stand-ins for Telegram's Bot API, Slack's incoming webhooks and Discord's webhooks (BEY-16).
 * DEVELOPMENT AND TESTS ONLY. Nothing here reaches the real services.
 *
 * Under /telegram:
 *   POST /bot<token>/<method>     getMe, setWebhook, deleteWebhook, getWebhookInfo, setMyCommands,
 *                                 deleteMyCommands, sendMessage. Any well-formed token works; its number is the bot.
 *   POST /_sim/message            { token, chatId, text, username?, language? }: a person writes to the bot;
 *                                 calls the bot's webhook and returns its reply
 *   POST /_sim/block              { token, chatId }: a person blocks the bot
 *   POST /_sim/mode               { down?, limit? }: answer 500, or 429 with retry_after
 *   GET /_sim/log, POST /_sim/reset
 * Under /chat:
 *   POST /slack/<name>, /discord/<name>   a channel; "gone" answers 404, "busy" 429, "broken" 500
 *   GET /_sim/log, POST /_sim/reset
 */
import { Hono } from 'hono';

interface Bot {
  webhook: { url: string; secret: string } | null;
  blocked: Set<string>;
  /** The menu per language; '' for everybody else */
  commands: Map<string, unknown>;
  lastError: string | null;
}
interface Sent {
  bot: string;
  chatId: string;
  text: string;
  /** Sent by the app, or its answer to a message */
  via: 'send' | 'reply';
}

export function createTelegramSimulator() {
  const bots = new Map<string, Bot>();
  const log: Sent[] = [];
  const mode = { down: false, limit: false };
  const app = new Hono();
  const botId = (token: string) => token.split(':')[0] ?? '';
  const botOf = (token: string) => {
    let b = bots.get(botId(token));
    if (!b) {
      b = { webhook: null, blocked: new Set(), commands: new Map(), lastError: null };
      bots.set(botId(token), b);
    }
    return b;
  };
  const keep = (s: Sent) => {
    log.push(s);
    if (log.length > 1000) log.shift();
  };
  /** What Telegram refuses in parse_mode HTML */
  const badHtml = (text: string) => /<(?!\/?(b|i|a|code|pre)(\s[^<>]*)?>)|&(?!(amp|lt|gt|quot);)/.test(text);

  app.get('/_sim/log', (c) =>
    c.json({
      messages: log,
      bots: [...bots].map(([id, b]) => ({
        id,
        webhook: b.webhook?.url ?? null,
        commands: Object.fromEntries(b.commands),
      })),
    }),
  );
  app.post('/_sim/reset', (c) => {
    log.length = 0;
    mode.down = mode.limit = false;
    return c.json({ ok: true });
  });
  app.post('/_sim/mode', async (c) => {
    const b = (await c.req.json()) as Partial<typeof mode>;
    mode.down = !!b.down;
    mode.limit = !!b.limit;
    return c.json(mode);
  });

  async function deliver(token: string, update: object) {
    const b = botOf(token);
    if (!b.webhook) return { delivered: false, status: null, reply: null };
    const res = await fetch(b.webhook.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': b.webhook.secret },
      body: JSON.stringify({ update_id: Date.now(), ...update }),
    }).catch(() => null);
    b.lastError = res?.ok ? null : `Wrong response from the webhook: ${res?.status ?? 'no answer'}`;
    const a = (await res?.json().catch(() => null)) as {
      method?: string;
      chat_id?: number;
      text?: string;
    } | null;
    if (a?.method === 'sendMessage' && a.text) {
      if (badHtml(a.text)) return { delivered: true, status: 400, reply: null };
      keep({ bot: botId(token), chatId: String(a.chat_id), text: a.text, via: 'reply' });
    }
    return { delivered: true, status: res?.status ?? null, reply: a?.text ?? null };
  }
  app.post('/_sim/message', async (c) => {
    const m = (await c.req.json()) as {
      token: string;
      chatId: number;
      text: string;
      username?: string;
      chatType?: string;
      language?: string;
    };
    botOf(m.token).blocked.delete(String(m.chatId));
    return c.json(
      await deliver(m.token, {
        message: {
          message_id: 1,
          chat: { id: m.chatId, type: m.chatType ?? 'private' },
          from: {
            id: m.chatId,
            is_bot: false,
            first_name: 'Test',
            username: m.username,
            language_code: m.language,
          },
          text: m.text,
        },
      }),
    );
  });
  app.post('/_sim/block', async (c) => {
    const m = (await c.req.json()) as { token: string; chatId: number; quiet?: boolean };
    botOf(m.token).blocked.add(String(m.chatId));
    // quiet: the webhook call got lost, so the app finds out when it next writes
    if (m.quiet) return c.json({ ok: true });
    return c.json(
      await deliver(m.token, {
        my_chat_member: {
          chat: { id: m.chatId, type: 'private' },
          new_chat_member: { status: 'kicked', user: { id: 1 } },
        },
      }),
    );
  });

  app.post('/:bot{bot[^/]+}/:method', async (c) => {
    const token = c.req.param('bot').slice(3);
    const no = (status: 400 | 401 | 403 | 404 | 429 | 500, description: string, parameters?: object) =>
      c.json({ ok: false, error_code: status, description, ...(parameters && { parameters }) }, status);
    if (mode.down) return no(500, 'Internal Server Error');
    if (mode.limit) return no(429, 'Too Many Requests: retry after 5', { retry_after: 5 });
    // A token whose key is all zeros is one Telegram does not know
    if (!/^\d{5,20}:[A-Za-z0-9_-]{30,}$/.test(token)) return no(404, 'Not Found');
    if (/:0+$/.test(token)) return no(401, 'Unauthorized');
    const b = botOf(token);
    const p = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const yes = (result: unknown) => c.json({ ok: true, result });
    switch (c.req.param('method')) {
      case 'getMe':
        return yes({ id: Number(botId(token)), is_bot: true, username: `fb_${botId(token)}_bot` });
      case 'setWebhook':
        if (!/^[A-Za-z0-9_-]{1,256}$/.test(String(p.secret_token ?? '')))
          return no(400, 'Bad Request: secret token contains unallowed characters');
        b.webhook = { url: String(p.url), secret: String(p.secret_token) };
        return yes(true);
      case 'deleteWebhook':
        b.webhook = null;
        return yes(true);
      case 'getWebhookInfo':
        return yes({
          url: b.webhook?.url ?? '',
          pending_update_count: 0,
          ...(b.lastError && {
            last_error_message: b.lastError,
            last_error_date: Math.floor(Date.now() / 1000),
          }),
        });
      case 'setMyCommands': {
        const list = p.commands as { command?: string; description?: string }[] | undefined;
        if (!list?.length || list.some((x) => !/^[a-z0-9_]{1,32}$/.test(x.command ?? '')))
          return no(400, 'Bad Request: BOT_COMMAND_INVALID');
        if (list.some((x) => !x.description || x.description.length > 256))
          return no(400, 'Bad Request: BOT_COMMAND_DESCRIPTION_INVALID');
        b.commands.set(String(p.language_code ?? ''), list);
        return yes(true);
      }
      case 'deleteMyCommands':
        b.commands.delete(String(p.language_code ?? ''));
        return yes(true);
      case 'sendMessage': {
        const chatId = String(p.chat_id);
        const text = String(p.text ?? '');
        if (b.blocked.has(chatId)) return no(403, 'Forbidden: bot was blocked by the user');
        if (!text || text.length > 4096) return no(400, 'Bad Request: message text is empty or too long');
        if (badHtml(text)) return no(400, "Bad Request: can't parse entities");
        keep({ bot: botId(token), chatId, text, via: 'send' });
        return yes({ message_id: log.length });
      }
      default:
        return no(404, 'Not Found');
    }
  });
  return { app, log };
}

export function createChatSimulator() {
  const log: { kind: 'slack' | 'discord'; channel: string; body: Record<string, unknown> }[] = [];
  const app = new Hono();
  app.get('/_sim/log', (c) => c.json({ messages: log }));
  app.post('/_sim/reset', (c) => {
    log.length = 0;
    return c.json({ ok: true });
  });
  for (const kind of ['slack', 'discord'] as const)
    app.post(`/${kind}/:channel`, async (c) => {
      const channel = c.req.param('channel');
      if (channel === 'gone') return c.text('no_service', 404);
      if (channel === 'busy') return c.text('rate_limited', 429, { 'Retry-After': '30' });
      if (channel === 'broken') return c.text('oops', 500);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const text = kind === 'slack' ? body?.text : body?.content;
      if (typeof text !== 'string' || !text) return c.text('no_text', 400);
      if (kind === 'discord' && text.length > 2000) return c.json({ content: ['too long'] }, 400);
      log.push({ kind, channel, body: body as Record<string, unknown> });
      if (log.length > 500) log.shift();
      return kind === 'slack' ? c.text('ok') : c.body(null, 204);
    });
  return { app, log };
}
