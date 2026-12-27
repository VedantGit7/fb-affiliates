/**
 * Partner communications (step 3.10) through the running app and the simulator's stand-ins: partner
 * news to a segment (COMM-2), the partners' Telegram bot and staff alerts in Slack and Discord
 * (BEY-16).
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import {
  deliverDueAlerts,
  deliverDueEmails,
  deliverDueTelegrams,
  notifyStaff,
  queueEmail,
  runBroadcasts,
} from '@fb/mail';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, setPartnerStatus } from '../helpers/db';
import { BASE_URL, SIM_URL, testIp } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
const tag = `comms-${run}`;
type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
let manager: Staff;
type Partner = Awaited<ReturnType<typeof partner>>;
let a: Partner;
let b: Partner;

async function partner(country = 'DE') {
  const p = await createTestUser({ role: 'AFFILIATE', prefix: `pc-${run}` });
  const id = p.affiliate?.id as string;
  await prisma.affiliate.update({ where: { id }, data: { tags: [tag], country } });
  const client = new TestClient();
  expect((await client.signIn(p.email, p.password)).status).toBe(200);
  return { ...p, id, client };
}
const sim = async (path: string, json?: object) => {
  const r = await fetch(`${SIM_URL}${path}`, {
    method: json || path.endsWith('reset') ? 'POST' : 'GET',
    ...(json && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: the simulator's answers
  return (await r.json()) as any;
};

beforeAll(async () => {
  [admin, analyst, manager] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('analyst'),
    signInStaff('affiliate_manager'),
  ]);
  [a, b] = await Promise.all([partner('DE'), partner('ES')]);
  await prisma.user.update({ where: { id: b.user.id }, data: { locale: 'es' } });
});
afterAll(async () => {
  await prisma.broadcast.deleteMany({ where: { name: { contains: run } } });
  await cleanup();
  await prisma.$disconnect();
});

// ─── Partner news ────────────────────────────────────────────────────

const NEWS = '/api/admin/broadcasts';
const draft = (extra: object = {}) => ({
  name: `News ${run}`,
  segment: { statuses: ['ACTIVE'], tags: [tag] },
  content: {
    en: { subject: 'Hello {firstName}', body: 'Code {referralCode}', actionLabel: 'Open' },
    es: { subject: 'Hola {firstName}', body: 'Código {referralCode}', actionLabel: 'Abrir' },
  },
  actionUrl: '/affiliate/creatives',
  ...extra,
});
const write = async (extra: object = {}, by = admin) => {
  const r = await by.client.request(NEWS, { json: draft(extra) });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
};
const post = (path: string, json: object = {}, by = admin) => by.client.request(`${NEWS}/${path}`, { json });
const work = (id: string) => runBroadcasts(prisma, { ids: [id] });

describe('partner news', () => {
  it('counts a segment, and says who has news emails off', async () => {
    const r = await post('audience', { segment: draft().segment });
    expect(r.body).toMatchObject({ count: 2, noEmail: 0, languages: { en: 1, es: 1 } });
    expect(r.body.text).toBe(`Active partners, tagged ${tag}`);
    expect((await post('audience', { segment: { statuses: ['REJECTED'] } })).status).toBe(400);
  });

  it('goes to the segment in each language, under the bell and on the News page', async () => {
    const id = await write();
    expect((await post('preview', { content: draft().content, locale: 'es' })).body.subject).toBe(
      'Hola Alex',
    );
    const sent = await post(`${id}/send`);
    expect([sent.status, sent.body.partners]).toEqual([200, 2]);
    expect((await post(`${id}/send`)).status).toBe(409);
    expect((await admin.client.request(`${NEWS}/${id}`, { method: 'PUT', json: draft() })).status).toBe(409);
    expect(await work(id)).toMatchObject({ started: 1, queued: 2, finished: 1 });
    const detail = await admin.client.request(`${NEWS}/${id}`);
    expect(detail.body).toMatchObject({ status: 'SENT', results: { recipients: 2, waiting: 2 } });

    const news = await b.client.request('/api/affiliate/news');
    expect(news.body.news[0]).toMatchObject({
      title: 'Hola Test',
      paragraphs: [`Código ${b.affiliate?.referralCode}`],
      action: { label: 'Abrir', url: '/affiliate/creatives' },
    });
    const bell = await b.client.request('/api/notifications');
    expect(bell.body.items[0]).toMatchObject({
      category: 'program_news',
      title: 'Hola Test',
      url: '/affiliate/news',
    });

    // Out through the real mail server of the development setup, with the one-click header
    const [done] = await deliverDueEmails(prisma, { affiliateIds: [a.id], bulk: true });
    expect(done?.status).toBe('SENT');
    const audit = await prisma.auditLog.findFirst({ where: { objectId: id, action: 'broadcast.send' } });
    expect(audit?.payload).toMatchObject({ partners: 2 });
  });

  it('can be stopped: only who got the email still sees it', async () => {
    const id = await write({ name: `Stop ${run}` });
    await post(`${id}/send`);
    await work(id);
    await deliverDueEmails(prisma, { affiliateIds: [a.id], bulk: true });
    const r = await post(`${id}/cancel`);
    expect(r.body).toEqual({ status: 'CANCELLED', stopped: 1 });
    const ids = async (p: Partner) =>
      (await p.client.request('/api/affiliate/news')).body.news.map((n: { id: string }) => n.id);
    expect(await ids(a)).toContain(id);
    expect(await ids(b)).not.toContain(id);
    const left = await prisma.notification.count({
      where: { dedupeKey: { startsWith: `email:broadcast:${id}:` } },
    });
    expect(left).toBe(1);
    expect((await post(`${id}/cancel`)).status).toBe(409);
  });

  it('can be scheduled and taken back', async () => {
    const id = await write({ name: `Later ${run}` });
    expect((await post(`${id}/send`, { at: '2020-01-01T00:00:00Z' })).status).toBe(400);
    const at = new Date(Date.now() + 3_600_000).toISOString();
    expect((await post(`${id}/send`, { at })).status).toBe(200);
    expect((await work(id)).started).toBe(0);
    expect((await post(`${id}/cancel`)).body.status).toBe('DRAFT');
    expect((await admin.client.request(`${NEWS}/${id}`, { method: 'DELETE' })).status).toBe(200);
  });

  it('does not send something unfinished or to a wrong address', async () => {
    const id = await write({ name: `Half ${run}`, content: { en: { subject: 'x', body: '' } } });
    const r = await post(`${id}/send`);
    expect([r.status, r.body.error]).toEqual([400, 'English: write the message']);
    const bad = await admin.client.request(NEWS, { json: draft({ actionUrl: 'javascript:alert(1)' }) });
    expect(bad.status).toBe(400);
  });

  it('keeps to roles and data scope', async () => {
    expect((await analyst.client.request(NEWS)).status).toBe(200);
    expect((await analyst.client.request(NEWS, { json: draft() })).status).toBe(403);
    expect((await a.client.request(NEWS)).status).toBe(403);
    const theirs = await write({ name: `Full ${run}` });
    await prisma.user.update({ where: { id: manager.user.id }, data: { dataScope: 'ASSIGNED' } });
    await prisma.affiliate.update({ where: { id: a.id }, data: { managerId: manager.user.id } });
    expect((await manager.client.request(`${NEWS}/${theirs}`)).status).toBe(404);
    expect((await post(`${theirs}/send`, {}, manager)).status).toBe(404);
    expect((await post(`${theirs}/cancel`, {}, manager)).status).toBe(404);
    const own = await write({ name: `Own ${run}` }, manager);
    expect((await post(`${own}/send`, {}, manager)).body.partners).toBe(1);
    await work(own);
    const to = await prisma.broadcastRecipient.findMany({ where: { broadcastId: own } });
    expect(to.map((r) => r.affiliateId)).toEqual([a.id]);
    const list = await manager.client.request(NEWS);
    expect(list.body.limited).toBe(true);
    expect(list.body.broadcasts.map((x: { id: string }) => x.id)).toEqual([own]);
  });

  it('can be left from the email, without signing in, and only that', async () => {
    const id = await write({ name: `Out ${run}` });
    await post(`${id}/send`);
    await work(id);
    const r = await prisma.broadcastRecipient.findFirstOrThrow({
      where: { broadcastId: id, affiliateId: b.id },
    });
    const url = `${BASE_URL}/api/unsubscribe?t=${r.token}`;
    const ip = { 'x-forwarded-for': testIp() };
    // Opening it changes nothing
    const opened = await fetch(url, { headers: ip, redirect: 'manual' });
    expect(opened.headers.get('location')).toContain(`/unsubscribe?t=${r.token}`);
    const prefs = async () =>
      (await prisma.affiliate.findUniqueOrThrow({ where: { id: b.id } })).notificationPrefs as Record<
        string,
        boolean
      >;
    expect((await prefs()).program_news).not.toBe(false);
    // A mail program's own button (RFC 8058)
    const out = await fetch(url, {
      method: 'POST',
      headers: { ...ip, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
    expect(out.status).toBe(200);
    expect((await prefs()).program_news).toBe(false);
    const waiting = await prisma.emailMessage.findUnique({ where: { id: r.emailId as string } });
    expect(waiting?.status).toBe('SKIPPED');
    expect((await post('audience', { segment: draft().segment })).body.noEmail).toBe(1);
    await fetch(url, {
      method: 'POST',
      headers: { ...ip, 'content-type': 'application/json' },
      body: JSON.stringify({ on: true }),
    });
    expect((await prefs()).program_news).toBe(true);
    expect((await fetch(`${BASE_URL}/api/unsubscribe?t=x`, { method: 'POST', headers: ip })).status).toBe(
      404,
    );
  });

  it('has no page in the wording editor', async () => {
    expect((await admin.client.request('/api/admin/emails/templates/program_news')).status).toBe(404);
    const list = await admin.client.request('/api/admin/emails');
    expect(list.body.templates.some((t: { key: string }) => t.key === 'program_news')).toBe(false);
  });
});

// ─── Telegram ────────────────────────────────────────────────────────

const BOT = '/api/admin/telegram-bot';
const ME = '/api/notifications/telegram';
const token = `${1_000_000 + Math.floor(Math.random() * 8_000_000)}:${randomBytes(26).toString('base64url')}`;
const chat = () => 10_000_000 + Math.floor(Math.random() * 1e9);

describe('the Telegram bot', () => {
  let before: Prisma.JsonValue;
  const chatA = chat();
  const say = async (chatId: number, text: string, extra: object = {}) =>
    (await sim('/telegram/_sim/message', { token, chatId, text, username: 'tester', ...extra })) as {
      status: number;
      reply: string | null;
    };
  const connect = async (p: Partner, chatId: number) => {
    const link = await p.client.request(ME, { method: 'POST' });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    const code = new URL(link.body.url).searchParams.get('start');
    return { code, ...(await say(chatId, `/start ${code}`)) };
  };
  beforeAll(async () => {
    const brand = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
    before = brand.telegramBot;
    await sim('/telegram/_sim/reset');
  });
  afterAll(async () => {
    await prisma.brand.update({
      where: { id: DEFAULT_BRAND_ID },
      data: { telegramBot: (before ?? {}) as Prisma.InputJsonValue },
    });
  });

  it('staff save it; the token never comes back', async () => {
    const put = (json: object, by = admin) => by.client.request(BOT, { method: 'PUT', json });
    expect((await put({ enabled: true, token }, analyst)).status).toBe(403);
    expect((await put({ enabled: true, token: 'nonsense' })).status).toBe(400);
    const unknown = await put({ enabled: true, token: `1234567:${'0'.repeat(35)}` });
    expect([unknown.status, unknown.body.error]).toEqual([400, 'Telegram does not know this token']);
    const r = await put({ enabled: true, token });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.bot).toEqual({ enabled: true, username: `fb_${token.split(':')[0]}_bot` });
    const key = token.split(':')[1] as string;
    const row = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'telegram_bot.update' },
      orderBy: { createdAt: 'desc' },
    });
    for (const shown of [r.body, (await admin.client.request(BOT)).body, row.telegramBot, audit?.payload])
      expect(JSON.stringify(shown)).not.toContain(key);
    expect((await admin.client.request(BOT, { method: 'POST' })).body.ok).toBe(true);
  });

  it('answers only Telegram', async () => {
    const r = await fetch(`${BASE_URL}/api/webhook/telegram`, {
      method: 'POST',
      headers: { 'x-forwarded-for': testIp(), 'x-telegram-bot-api-secret-token': 'guess' },
      body: JSON.stringify({ message: { chat: { id: chatA, type: 'private' }, text: '/balance' } }),
    });
    expect(r.status).toBe(401);
  });

  it('a partner connects with a link that works once', async () => {
    expect((await say(chatA, '/balance')).reply).toContain('To connect it');
    const c = await connect(a, chatA);
    expect(c.reply).toContain('Connected');
    expect((await a.client.request('/api/notifications/settings')).body.telegram.connected).toMatchObject({
      username: 'tester',
    });
    const stranger = await say(chat(), `/start ${c.code}`);
    expect(stranger.reply).toContain('already used');
    const mail = await prisma.emailMessage.findFirst({
      where: { userId: a.user.id, kind: 'telegram_connected' },
    });
    expect(mail).not.toBeNull();
    // Codes are stored as a hash, and run out
    const link = await b.client.request(ME, { method: 'POST' });
    const code = new URL(link.body.url).searchParams.get('start') as string;
    const stored = await prisma.telegramLinkCode.findUniqueOrThrow({ where: { userId: b.user.id } });
    expect(stored.codeHash).not.toContain(code);
    await prisma.telegramLinkCode.update({ where: { userId: b.user.id }, data: { expiresAt: new Date(0) } });
    expect((await say(chat(), `/start ${code}`)).reply).toContain('expired');
  });

  it('answers with what the partner’s own portal shows', async () => {
    const now = new Date();
    const ctx = {
      brandId: DEFAULT_BRAND_ID,
      source: `pc_${run}`,
      connectorId: null,
      traderPlatform: `pc_${run}`,
    };
    const trader = { externalId: `tr-${run}`, country: 'DE' };
    const raw = {};
    const attribution = { referralCode: a.affiliate?.referralCode };
    await ingestEvent(
      prisma,
      { type: 'SIGNUP', externalId: `s-${run}`, occurredAt: now, trader, attribution, raw },
      ctx,
    );
    await ingestEvent(
      prisma,
      {
        type: 'PURCHASE',
        externalId: `o-${run}`,
        orderId: `o-${run}`,
        occurredAt: now,
        trader,
        attribution,
        amountCents: 20_000,
        currency: 'USD',
        raw,
      },
      ctx,
    );
    const commission = await prisma.commission.findFirst({ where: { affiliateId: a.id } });
    const money = commission ? `$${(commission.amountCents / 100).toFixed(2)}` : null;
    const balance = await say(chatA, '/balance');
    expect(balance.reply).toContain('In the hold period');
    if (money) expect(balance.reply).toContain(money);
    const today = await say(chatA, '/today@fb_bot');
    expect(today.status).toBe(200);
    expect(today.reply).toContain('Commission');
    expect(today.reply).toContain('midnight UTC');
    const sales = await say(chatA, '/sales');
    if (money) expect(sales.reply).toContain(money);
    expect((await say(chatA, 'hello')).reply).toContain('/balance');
    // Other people's numbers stay out of reach, and groups get no answer
    expect((await say(chat(), '/sales')).reply).toContain('To connect it');
    expect((await say(chatA, '/balance', { chatType: 'group' })).reply).toBeNull();
  });

  it('a suspended partner gets nothing', async () => {
    await setPartnerStatus(a.user.id, 'SUSPENDED');
    expect((await say(chatA, '/balance')).reply).toContain('not active');
    await setPartnerStatus(a.user.id, 'ACTIVE');
  });

  const hold = (p: Partner, reason = 'A <check>') =>
    queueEmail(prisma, {
      kind: 'payment_on_hold',
      to: p.email,
      userId: p.user.id,
      affiliateId: p.id,
      data: { amountCents: 1000, currency: 'USD', reason },
    });
  const deliver = () => deliverDueTelegrams(prisma, { userIds: [a.user.id, b.user.id] });
  const got = async (chatId: number) =>
    ((await sim('/telegram/_sim/log')).messages as { chatId: string; text: string; via: string }[]).filter(
      (m) => m.chatId === String(chatId) && m.via === 'send',
    );

  it('sends the notifications the partner wants, many as one', async () => {
    await prisma.notification.updateMany({ where: { userId: a.user.id }, data: { telegramPending: false } });
    await hold(a);
    expect(await deliver()).toMatchObject({ people: 1, sent: 1, failed: 0 });
    expect((await got(chatA)).at(-1)?.text).toMatch(/^<b>.+<\/b>/);
    for (let i = 0; i < 5; i++) await hold(a);
    expect(await deliver()).toMatchObject({ sent: 1 });
    expect((await got(chatA)).at(-1)?.text).toContain('5 new notifications');
    // Telegram is down, then back: nothing is lost
    await hold(a);
    await sim('/telegram/_sim/mode', { down: true });
    expect(await deliver()).toMatchObject({ sent: 0, failed: 1 });
    await sim('/telegram/_sim/mode', {});
    expect(await deliver()).toMatchObject({ sent: 1 });
    expect(await deliver()).toMatchObject({ sent: 0 });
    // Switched off for this kind
    await a.client.request('/api/notifications/settings', {
      method: 'PUT',
      json: { categories: [{ key: 'account', telegram: false }] },
    });
    await hold(a);
    expect(await deliver()).toMatchObject({ sent: 0 });
    // Nothing for someone who did not connect
    await hold(b);
    expect(await deliver()).toMatchObject({ people: 0, sent: 0 });
  });

  it('ends when they block it, say /stop, disconnect, or staff sign them out', async () => {
    const connected = (p: Partner) => prisma.telegramLink.count({ where: { userId: p.user.id } });
    const chatB = chat();
    await connect(b, chatB);
    await sim('/telegram/_sim/block', { token, chatId: chatB, quiet: true });
    await hold(b);
    expect(await deliver()).toMatchObject({ removed: 1 });
    expect(await connected(b)).toBe(0);
    await connect(b, chatB);
    await sim('/telegram/_sim/block', { token, chatId: chatB });
    expect(await connected(b)).toBe(0);
    await connect(b, chatB);
    // b's language is Spanish: the reply is in Spanish while the brand offers it (other test files
    // switch it on for a while), else in English
    expect((await say(chatB, '/stop')).reply).toMatch(/Disconnected|Desconectado/);
    expect(await connected(b)).toBe(0);
    await connect(b, chatB);
    expect((await b.client.request(ME, { method: 'DELETE' })).body.removed).toBe(true);
    await connect(b, chatB);
    expect(
      (await admin.client.request(`/api/admin/affiliates/${b.id}/access`, { method: 'DELETE' })).status,
    ).toBe(200);
    expect(await connected(b)).toBe(0);
    await b.client.signIn(b.email, b.password);
  });

  it('is for partners, and off means off', async () => {
    expect((await admin.client.request(ME, { method: 'POST' })).status).toBe(403);
    const off = await admin.client.request(BOT, { method: 'PUT', json: { enabled: false } });
    expect(off.body.bot.enabled).toBe(false);
    expect(
      (await sim('/telegram/_sim/log')).bots.find((x: { id: string }) => x.id === token.split(':')[0])
        .webhook,
    ).toBeNull();
    expect((await a.client.request(ME, { method: 'POST' })).status).toBe(409);
    expect((await a.client.request('/api/notifications/settings')).body.telegram).toBeNull();
    const gone = await admin.client.request(BOT, { method: 'DELETE' });
    expect(gone.body).toMatchObject({ bot: null, connected: 0 });
  });
});

// ─── Slack and Discord ───────────────────────────────────────────────

describe('staff alerts', () => {
  const CHANNELS = '/api/admin/alert-channels';
  const url = (kind: string, name: string) => `${SIM_URL}/chat/${kind}/${name}-${run}`;
  const made: string[] = [];
  const add = async (json: object) => {
    const r = await admin.client.request(CHANNELS, { json });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    made.push(r.body.id);
    return r.body.id as string;
  };
  const alert = (title: string, category: 'fraud' | 'payouts' = 'fraud') =>
    notifyStaff(prisma, {
      permission: 'fraud.review',
      affiliateId: null,
      category,
      kind: 'staff.test',
      title,
      body: 'From <!channel>',
      url: '/admin/fraud',
      dedupeKey: `${title}:${run}`,
    });
  const messages = async (channel: string) =>
    (await sim('/chat/_sim/log')).messages.filter(
      (m: { channel: string }) => m.channel === `${channel}-${run}`,
    );
  afterAll(async () => {
    await prisma.alertChannel.deleteMany({ where: { id: { in: made } } });
    await prisma.notification.deleteMany({ where: { dedupeKey: { contains: run } } });
  });

  it('takes only Slack and Discord addresses, and never shows them', async () => {
    const base = { kind: 'SLACK', name: 'x', categories: ['fraud'] };
    for (const bad of [
      'https://evil.example/services/a',
      'http://169.254.169.254/',
      'http://127.0.0.1:5440/',
    ])
      expect((await admin.client.request(CHANNELS, { json: { ...base, url: bad } })).status).toBe(400);
    expect(
      (await analyst.client.request(CHANNELS, { json: { ...base, url: url('slack', 'a') } })).status,
    ).toBe(403);
    const id = await add({ ...base, name: `s ${run}`, url: url('slack', 'fraud') });
    const list = await admin.client.request(CHANNELS);
    expect(JSON.stringify(list.body)).not.toContain(`fraud-${run}`);
    const row = await prisma.alertChannel.findUniqueOrThrow({ where: { id } });
    expect(row.urlEnc).not.toContain(run);
    expect((await admin.client.request(`${CHANNELS}/${id}`, { method: 'POST' })).body).toEqual({
      ok: true,
      error: null,
    });
    expect(await messages('fraud')).toHaveLength(1);
  });

  it('sends what each channel wants, once', async () => {
    await add({
      kind: 'DISCORD',
      name: `d ${run}`,
      categories: ['fraud', 'payouts'],
      url: url('discord', 'all'),
    });
    await alert('Look at this');
    await alert('Look at this');
    await alert('A payout failed', 'payouts');
    await deliverDueAlerts(prisma, { channelIds: made });
    const slack = await messages('fraud');
    expect(slack).toHaveLength(2);
    expect(slack.at(-1).body.text).toContain('&lt;!channel&gt;');
    expect(slack.at(-1).body.text).toContain('/admin/fraud|Open>');
    const discord = await messages('all');
    expect(discord).toHaveLength(2);
    expect(discord[0].body.allowed_mentions).toEqual({ parse: [] });
  });

  it('tries again when the service is busy, and tells staff when an address is dead', async () => {
    const busy = await add({
      kind: 'SLACK',
      name: `busy ${run}`,
      categories: ['fraud'],
      url: `${SIM_URL}/chat/slack/busy`,
    });
    const gone = await add({
      kind: 'SLACK',
      name: `gone ${run}`,
      categories: ['fraud'],
      url: `${SIM_URL}/chat/slack/gone`,
    });
    await alert('Trouble');
    const now = new Date();
    expect(await deliverDueAlerts(prisma, { channelIds: [busy, gone], now })).toMatchObject({
      retrying: 1,
      failed: 1,
    });
    const waiting = await prisma.alertMessage.findFirstOrThrow({ where: { channelId: busy } });
    expect(waiting.nextAttemptAt?.getTime()).toBe(now.getTime() + 30_000);
    const told = await prisma.notification.findFirst({
      where: { userId: admin.user.id, kind: 'staff.alert_failing' },
    });
    expect(told?.title).toContain(`gone ${run}`);
    expect(told?.body).not.toContain('http');
    // Paused: what waits is dropped
    await admin.client.request(`${CHANNELS}/${busy}`, { method: 'PATCH', json: { isActive: false } });
    expect(
      await deliverDueAlerts(prisma, { channelIds: [busy], now: new Date(now.getTime() + 60_000) }),
    ).toMatchObject({ skipped: 1 });
    await alert('Quiet');
    expect(await prisma.alertMessage.count({ where: { channelId: busy } })).toBe(1);
    expect((await admin.client.request(`${CHANNELS}/${gone}`, { method: 'DELETE' })).status).toBe(200);
  });
});

// ─── The built worker, by itself ─────────────────────────────────────

describe.skipIf(process.env.WITH_WORKER !== '1')('with the real worker running', () => {
  it('sends news, Telegram messages and alerts without help', { timeout: 120_000 }, async () => {
    const before = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).telegramBot;
    const channel = await admin.client.request('/api/admin/alert-channels', {
      json: {
        kind: 'DISCORD',
        name: `w ${run}`,
        categories: ['fraud'],
        url: `${SIM_URL}/chat/discord/w-${run}`,
      },
    });
    try {
      expect(
        (await admin.client.request(BOT, { method: 'PUT', json: { enabled: true, token } })).status,
      ).toBe(200);
      const link = await a.client.request(ME, { method: 'POST' });
      const code = new URL(link.body.url).searchParams.get('start');
      const chatId = chat();
      await sim('/telegram/_sim/message', { token, chatId, text: `/start ${code}`, username: 'w' });
      await prisma.user.update({ where: { id: a.user.id }, data: { notificationSettings: {} } });
      const id = await write({ name: `Worker ${run}` });
      await post(`${id}/send`);
      await notifyStaff(prisma, {
        permission: 'fraud.review',
        affiliateId: null,
        category: 'fraud',
        kind: 'staff.test',
        title: 'Worker alert',
        body: 'x',
        url: '/admin/fraud',
        dedupeKey: `worker:${run}`,
      });
      await expect
        .poll(
          async () => {
            const results = (await admin.client.request(`${NEWS}/${id}`)).body.results;
            const log = (await sim('/telegram/_sim/log')).messages as { chatId: string; text: string }[];
            const alerts = (await sim('/chat/_sim/log')).messages as { channel: string }[];
            return {
              emails: results?.sent,
              telegram: log.some((m) => m.chatId === String(chatId) && m.text.includes('Hello Test')),
              alerts: alerts.filter((m) => m.channel === `w-${run}`).length,
            };
          },
          { timeout: 110_000, interval: 2000 },
        )
        .toEqual({ emails: 2, telegram: true, alerts: 1 });
    } finally {
      await prisma.alertChannel.deleteMany({ where: { id: channel.body.id } });
      await prisma.notification.deleteMany({ where: { dedupeKey: `worker:${run}` } });
      await prisma.brand.update({
        where: { id: DEFAULT_BRAND_ID },
        data: { telegramBot: (before ?? {}) as Prisma.InputJsonValue },
      });
    }
  });
});
