/**
 * The Match-Trader connector against the simulator and the real database (DATABASE_URL,
 * DATA_ENCRYPTION_KEYS). Everything runs in-process: the adapter's HTTP calls go straight to the
 * simulator app, and the simulator's webhooks straight to the API app.
 */
import { randomBytes } from 'node:crypto';
import { createApp as createApi } from '@fb/api/app';
import { createPrismaClient } from '@fb/db';
import { encryptCredentials, processPending, pushPromoCodes, queueSyncRun } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSimulator } from '../src/simulator/app';
import { executeRun, syncConnector } from '../src/sync';
import { longJobsDone, longJobsRunning, pruneApiUsage, tick, type WorkerConfig } from '../src/worker';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const TOKEN = 'sim-test-token';
const HOOK_SECRET = randomBytes(24).toString('base64url');
const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const users: string[] = [];
const connectors: string[] = [];
const coupons: string[] = [];
let affiliateId = '';
let n = 0;

type Sim = ReturnType<typeof createSimulator>;
const simFetch = (sim: Sim) =>
  ((url: string | URL | Request, init?: RequestInit) => sim.app.request(url, init)) as typeof fetch;

// biome-ignore lint/suspicious/noExplicitAny: simulator JSON
async function simPost(sim: Sim, path: string, body: unknown = {}): Promise<any> {
  const res = await sim.app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status >= 400) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function makeConnector(settings: Record<string, unknown> = {}) {
  const c = await prisma.connector.create({
    data: {
      platform: 'match_trader',
      name: `sim ${run} ${++n}`,
      environment: 'SIMULATOR',
      baseUrl: 'http://sim.test',
      status: 'ACTIVE',
      settings: { client: { retryBaseMs: 1, pageSize: 2 }, ...settings },
    },
  });
  await prisma.connector.update({
    where: { id: c.id },
    data: { credentialsEncrypted: encryptCredentials(c.id, { apiToken: TOKEN, webhookSecret: HOOK_SECRET }) },
  });
  connectors.push(c.id);
  return c.id;
}

const newClick = async () =>
  (await prisma.click.create({ data: { affiliateId, createdAt: new Date(Date.now() - 60_000) } })).id;
const trader = (externalId: string) =>
  prisma.trader.findFirst({ where: { platform: 'match_trader', externalId } });

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `conn.${run}@fb.test`, name: 'Connector test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  affiliateId = (
    await prisma.affiliate.create({
      data: {
        status: user.status,
        userId: user.id,
        referralCode: `CON${run.toUpperCase()}`,
        payoutDetails: {},
      },
    })
  ).id;
});

afterAll(async () => {
  const traderIds = (
    await prisma.platformEvent.findMany({
      where: { connectorId: { in: connectors } },
      select: { traderId: true },
    })
  )
    .map((e) => e.traderId)
    .filter((x): x is string => !!x);
  await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
  await prisma.trader.deleteMany({ where: { id: { in: traderIds } } });
  await prisma.connector.deleteMany({ where: { id: { in: connectors } } }); // sync runs cascade
  await prisma.coupon.deleteMany({ where: { id: { in: coupons } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } }); // event emails (COMM-1)
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('scheduled sync against the simulator (MTR-3, MTR-5)', () => {
  it('imports products and every change, attributes traders, and is safe to repeat', async () => {
    const sim = createSimulator({ token: TOKEN });
    const id = await makeConnector();
    const clickId = await newClick();

    const jane = await simPost(sim, '/_sim/accounts', {
      email: 'jane@example.com',
      source: `utm_source=partners&utm_content=${clickId}`,
    });
    const bob = await simPost(sim, '/_sim/accounts', { email: 'bob@example.com' });
    const order = await simPost(sim, '/_sim/orders', {
      accountUuid: jane.uuid,
      offerUuid: 'offer-100k-1step',
    });
    await simPost(sim, '/_sim/orders', { accountUuid: bob.uuid, offerUuid: 'offer-10k-2step' });
    await simPost(sim, `/_sim/orders/${order.uuid}/refund`, { amount: 100 });

    const first = await syncConnector(prisma, id, 'INCREMENTAL', 'test', {
      fetch: simFetch(sim),
      log: quiet,
    });
    expect(first.status).toBe('SUCCEEDED');
    expect(first.counts.products.fetched).toBe(5);
    // 2 sign-ups, 2 purchases, 1 refund, 0 challenge events (accounts still active)
    expect(first.counts.events).toMatchObject({ fetched: 5, created: 5, failed: 0 });

    const product = await prisma.product.findUniqueOrThrow({
      where: { brandId_externalId: { brandId: 'fb', externalId: 'offer-100k-1step' } },
    });
    expect(product).toMatchObject({ priceCents: 49_900, accountSize: 100_000, steps: 1, type: 'CHALLENGE' });

    const t = await trader(jane.uuid);
    expect(t).toMatchObject({ affiliateId, attributionMethod: 'COOKIE', clickId });
    const events = await prisma.platformEvent.findMany({
      where: { connectorId: id, traderId: t?.id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(events.map((e) => [e.type, e.status, e.affiliateId])).toEqual([
      ['SIGNUP', 'PROCESSED', affiliateId],
      ['PURCHASE', 'PROCESSED', affiliateId],
      ['REFUND', 'PROCESSED', affiliateId],
    ]);
    expect(events[1]).toMatchObject({
      amountCents: 49_900,
      netBaseCents: 49_900,
      isFirstPurchase: true,
      productId: product.id,
    });
    expect((await trader(bob.uuid))?.affiliateId).toBeNull();

    // A passed one-step challenge opens the funded account
    const ta = (await (
      await sim.app.request('/v1/prop/trading-accounts', { headers: { authorization: `Bearer ${TOKEN}` } })
    ).json()) as {
      content: { uuid: string; accountUuid: string }[];
    };
    const janeAccount = ta.content.find((a) => a.accountUuid === jane.uuid);
    await simPost(sim, `/_sim/trading-accounts/${janeAccount?.uuid}/status`, { status: 'PASSED' });

    const second = await syncConnector(prisma, id, 'INCREMENTAL', 'test', {
      fetch: simFetch(sim),
      log: quiet,
    });
    expect(second.status).toBe('SUCCEEDED');
    expect(second.counts.events.created).toBe(2); // CHALLENGE_PASSED + FUNDED
    expect(second.counts.events.duplicate).toBeGreaterThan(0); // the overlap re-reads recent records
    const accounts = await prisma.tradingAccount.findMany({
      where: { traderId: t?.id },
      orderBy: { stage: 'asc' },
    });
    expect(accounts.map((a) => [a.stage, a.status])).toEqual([
      ['PHASE_1', 'PASSED'],
      ['FUNDED', 'ACTIVE'],
    ]);

    const runs = await prisma.syncRun.findMany({ where: { connectorId: id } });
    expect(runs.every((r) => r.status === 'SUCCEEDED' && r.finishedAt)).toBe(true);
    expect((await prisma.connector.findUniqueOrThrow({ where: { id } })).lastSyncAt).not.toBeNull();
  });

  it('retries the platform’s 429 and 5xx answers, and records a hard failure', async () => {
    const sim = createSimulator({ token: TOKEN });
    const id = await makeConnector();
    await simPost(sim, '/_sim/accounts', { email: 'x@example.com' });

    await simPost(sim, '/_sim/faults', { failNext: { status: 503, count: 2 } });
    await simPost(sim, '/_sim/faults', { failNext: { status: 429 } });
    expect(
      (await syncConnector(prisma, id, 'FULL', 'test', { fetch: simFetch(sim), log: quiet })).status,
    ).toBe('SUCCEEDED');

    await simPost(sim, '/_sim/faults', { failNext: { status: 401 } });
    const failed = await syncConnector(prisma, id, 'INCREMENTAL', 'test', {
      fetch: simFetch(sim),
      log: quiet,
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.errors[0].message).toMatch(/401/);
    let c = await prisma.connector.findUniqueOrThrow({ where: { id } });
    expect(c).toMatchObject({ status: 'ERROR', lastError: expect.stringMatching(/401/) });

    // The next good run clears the error
    await syncConnector(prisma, id, 'INCREMENTAL', 'test', { fetch: simFetch(sim), log: quiet });
    c = await prisma.connector.findUniqueOrThrow({ where: { id } });
    expect(c).toMatchObject({ status: 'ACTIVE', lastError: null });
  });
});

describe('webhooks from the simulator through the API (MTR-2)', () => {
  it('counts every event once, whatever the order and however often it is delivered', async () => {
    const id = await makeConnector();
    const api = createApi({ prisma, log: quiet });
    const sim = createSimulator({
      token: TOKEN,
      webhookUrl: `http://api.test/webhooks/match_trader/${id}`,
      webhookSecret: HOOK_SECRET,
      fetch: ((url: string | URL | Request, init?: RequestInit) => api.request(url, init)) as typeof fetch,
    });
    await simPost(sim, '/_sim/config', { webhookMode: 'queue', duplicate: true });

    const clickId = await newClick();
    const acc = await simPost(sim, '/_sim/accounts', {
      email: 'hook@example.com',
      source: `fbp_cid=${clickId}`,
    });
    const order = await simPost(sim, '/_sim/orders', {
      accountUuid: acc.uuid,
      offerUuid: 'offer-50k-2step',
      discountCode: 'ANY',
    });
    await simPost(sim, `/_sim/orders/${order.uuid}/refund`, { chargeback: true });

    const flushed = await simPost(sim, '/_sim/webhooks/flush', { shuffle: true });
    expect(flushed).toMatchObject({ sent: 8, failed: 0 }); // 4 webhooks, each twice
    await processPending(prisma); // a chargeback that arrived before its purchase

    const t = await trader(acc.uuid);
    expect(t?.affiliateId).toBe(affiliateId);
    const events = await prisma.platformEvent.findMany({
      where: { connectorId: id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(events.map((e) => e.type).sort()).toEqual(['CHARGEBACK', 'PURCHASE', 'SIGNUP']);
    expect(events.every((e) => e.status === 'PROCESSED' && e.affiliateId === affiliateId)).toBe(true);
    const purchase = events.find((e) => e.type === 'PURCHASE');
    expect(purchase).toMatchObject({ amountCents: 26_910, discountCents: 2_990, coupon: 'ANY' });
    // An active phase-1 account is not an event; it appears with its first status change
    expect(await prisma.tradingAccount.count({ where: { traderId: t?.id } })).toBe(0);
  });

  it('shows the registration form and keeps the query string as the lead source', async () => {
    const sim = createSimulator({ token: TOKEN });
    const page = await sim.app.request('/register?fbp_cid=c0123456789abcdefghijklmn&utm_source=partners');
    expect(await page.text()).toContain('value="fbp_cid=c0123456789abcdefghijklmn&amp;utm_source=partners"');
    const res = await sim.app.request('/register', {
      method: 'POST',
      body: new URLSearchParams({
        email: 'form@example.com',
        country: 'de',
        source: 'fbp_cid=c0123456789abcdefghijklmn',
      }),
    });
    expect(res.status).toBe(303);
    const accounts = (await (
      await sim.app.request('/v1/accounts', { headers: { authorization: `Bearer ${TOKEN}` } })
    ).json()) as {
      content: { leadDetails: { source: string }; addressDetails: { country: string } }[];
    };
    expect(accounts.content[0]).toMatchObject({
      leadDetails: { source: 'fbp_cid=c0123456789abcdefghijklmn' },
      addressDetails: { country: 'DE' },
    });
    expect((await sim.app.request('/v1/accounts')).status).toBe(401);
  });
});

describe('worker', () => {
  const config = (ids: string[]): WorkerConfig => ({
    syncIntervalMinutes: 15,
    fullSyncHourUtc: null,
    fxSource: null,
    staleRunMinutes: 60,
    paymentCycles: false,
    emails: false,
    postbacks: false,
    stats: false,
    connectorIds: ids,
  });

  it('queues due connectors once, runs queued syncs, and fails stale runs', async () => {
    const sim = createSimulator({ token: TOKEN });
    const id = await makeConnector();
    await simPost(sim, '/_sim/accounts', { email: 'w@example.com' });
    const stale = await prisma.syncRun.create({
      data: {
        connectorId: id,
        kind: 'INCREMENTAL',
        status: 'RUNNING',
        startedAt: new Date(Date.now() - 2 * 3600_000),
      },
    });

    // Never synced, so due; the stale run no longer blocks it
    expect(await tick(prisma, config([id]), { fetch: simFetch(sim), log: quiet })).toMatchObject({
      staleRuns: 1,
      queued: 1,
      ran: 1,
    });
    expect((await prisma.syncRun.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe('FAILED');

    // Two "Sync now" clicks queue one run
    expect(await queueSyncRun(prisma, id, 'INCREMENTAL', 'staff')).not.toBeNull();
    expect(await queueSyncRun(prisma, id, 'INCREMENTAL', 'staff')).toBeNull();
    expect(await tick(prisma, config([id]), { fetch: simFetch(sim), log: quiet })).toMatchObject({
      queued: 0,
      ran: 1,
    });

    // Just synced: nothing is due
    expect(await tick(prisma, config([id]), { fetch: simFetch(sim), log: quiet })).toMatchObject({
      queued: 0,
      ran: 0,
    });
    // 20 minutes later it is
    const later = () => new Date(Date.now() + 20 * 60_000);
    expect(await tick(prisma, config([id]), { fetch: simFetch(sim), log: quiet, now: later })).toMatchObject({
      queued: 1,
      ran: 1,
    });
  });
});

describe('trading data, promo codes and field mapping (MTR-4, MTR-6, MTR-7)', () => {
  it('syncs closed trades into daily totals, once', async () => {
    const sim = createSimulator({ token: TOKEN });
    const id = await makeConnector();
    const acct = await simPost(sim, '/_sim/accounts', { email: 'trades@example.com' });
    const order = await simPost(sim, '/_sim/orders', {
      accountUuid: acct.uuid,
      offerUuid: 'offer-10k-2step',
    });
    const state = (await (
      await sim.app.request('/v1/prop/trading-accounts', { headers: { authorization: `Bearer ${TOKEN}` } })
    ).json()) as { content: { orderUuid: string; uuid: string }[] };
    const phase1 = state.content.find((p) => p.orderUuid === order.uuid) as { uuid: string };
    await simPost(sim, '/_sim/trades', { tradingAccountUuid: phase1.uuid, count: 3, volume: 0.5 });

    const first = await syncConnector(prisma, id, 'INCREMENTAL', 'test', {
      fetch: simFetch(sim),
      log: quiet,
    });
    expect(first.counts.trades).toMatchObject({ fetched: 3, created: 3 });
    const account = await prisma.tradingAccount.findFirstOrThrow({ where: { externalId: phase1.uuid } });
    const days = await prisma.tradingDay.findMany({ where: { tradingAccountId: account.id } });
    expect(days.reduce((t, d) => t + d.trades, 0)).toBe(3);
    expect(days.reduce((t, d) => t + Number(d.lotsHundredths), 0)).toBe(150);

    const again = await syncConnector(prisma, id, 'FULL', 'test', { fetch: simFetch(sim), log: quiet });
    expect(again.counts.trades).toMatchObject({ created: 0, updated: 3 });
  });

  it('pushes a partner’s code, which the platform then honours and sends back on the order', async () => {
    const sim = createSimulator({ token: TOKEN });
    const id = await makeConnector();
    const code = `CODE${run.toUpperCase()}`;
    const c = await prisma.coupon.create({
      data: { code, discountValue: 25, affiliateId, createdBy: users[0] as string },
    });
    coupons.push(c.id);
    const pushed = await pushPromoCodes(prisma, {
      fetch: simFetch(sim),
      connectorIds: [id],
      couponIds: [c.id],
    });
    expect(pushed.pushed).toBe(1);
    const codes = await (
      await sim.app.request('/v1/prop/discount-codes', { headers: { authorization: `Bearer ${TOKEN}` } })
    ).json();
    expect(codes).toContainEqual(
      expect.objectContaining({ code, type: 'PERCENTAGE', value: 25, active: true }),
    );

    const buyer = await simPost(sim, '/_sim/accounts', { email: 'coded@example.com' });
    const order = await simPost(sim, '/_sim/orders', {
      accountUuid: buyer.uuid,
      offerUuid: 'offer-10k-2step',
      discountCode: code,
    });
    expect(order.discountAmount).toBe(24.75); // 25% of 99

    await syncConnector(prisma, id, 'INCREMENTAL', 'test', { fetch: simFetch(sim), log: quiet });
    const t = await trader(buyer.uuid);
    expect(t).toMatchObject({ affiliateId, attributionMethod: 'PROMO_CODE' });

    // Turned off here: pushed as inactive, and the platform refuses it at checkout
    await prisma.coupon.update({ where: { id: c.id }, data: { isActive: false } });
    expect(
      (await pushPromoCodes(prisma, { fetch: simFetch(sim), connectorIds: [id], couponIds: [c.id] })).pushed,
    ).toBe(1);
    const refused = await sim.app.request('/_sim/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accountUuid: buyer.uuid, offerUuid: 'offer-10k-2step', discountCode: code }),
    });
    expect(refused.status).toBe(400);
  });

  it('reads the click from the fields staff mapped, and syncs again from a chosen date', async () => {
    const sim = createSimulator({ token: TOKEN });
    // Mapped to a field the simulator leaves empty: the lead source is no longer read
    const id = await makeConnector({ attributionFields: ['remarks'] });
    const clickId = await newClick();
    const acct = await simPost(sim, '/_sim/accounts', {
      email: 'mapped@example.com',
      source: `fbp_cid=${clickId}`,
    });
    await syncConnector(prisma, id, 'INCREMENTAL', 'test', { fetch: simFetch(sim), log: quiet });
    expect((await trader(acct.uuid))?.affiliateId ?? null).toBeNull();

    // A run queued with a start date reads from that date
    const from = new Date(Date.now() - 3 * 86_400_000);
    const queued = await queueSyncRun(prisma, id, 'INCREMENTAL', 'staff', from);
    expect(queued?.rangeFrom?.getTime()).toBe(from.getTime());
    await prisma.syncRun.update({ where: { id: queued?.id }, data: { status: 'RUNNING' } });
    await executeRun(prisma, queued?.id as string, { fetch: simFetch(sim), log: quiet });
    const done = await prisma.syncRun.findUniqueOrThrow({ where: { id: queued?.id } });
    expect(done.status).toBe('SUCCEEDED');
    expect(done.rangeFrom?.getTime()).toBe(from.getTime());
  });
});

describe('task reminders (ADM-8)', () => {
  it('emails the assignee once when the reminder time comes, and again after a new time', async () => {
    const staff = await prisma.user.create({
      data: {
        email: `task.${run}@fb.test`,
        name: 'Task owner',
        role: 'ADMIN',
        staffRole: 'affiliate_manager',
        status: 'ACTIVE',
      },
    });
    users.push(staff.id);
    const now = new Date();
    const later = new Date(now.getTime() + 3_600_000);
    const task = await prisma.partnerTask.create({
      data: {
        affiliateId,
        title: `Call back ${run}`,
        dueAt: later,
        remindAt: new Date(now.getTime() - 60_000),
        assigneeId: staff.id,
      },
    });
    // A task whose reminder is still ahead, and a done one, send nothing
    await prisma.partnerTask.create({
      data: { affiliateId, title: 'later', remindAt: later, assigneeId: staff.id },
    });
    await prisma.partnerTask.create({
      data: { affiliateId, title: 'done', status: 'DONE', remindAt: now, assigneeId: staff.id },
    });
    const { sendTaskReminders } = await import('../src/worker');
    expect(await sendTaskReminders(prisma, now)).toBeGreaterThanOrEqual(1);
    const mails = () => prisma.emailMessage.findMany({ where: { userId: staff.id, kind: 'task_reminder' } });
    expect(await mails()).toHaveLength(1);
    // And under the staff member's bell (COMM-3)
    const notes = await prisma.notification.findMany({ where: { userId: staff.id, kind: 'task_reminder' } });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ category: 'tasks', url: `/admin/partners/${affiliateId}?tab=notes` });
    expect((await mails())[0]).toMatchObject({ toEmail: staff.email, affiliateId: null });
    expect((await mails())[0].subject).toContain(`Call back ${run}`);
    expect(
      (await prisma.partnerTask.findUniqueOrThrow({ where: { id: task.id } })).remindedAt,
    ).not.toBeNull();

    // Once only
    await sendTaskReminders(prisma, now);
    expect(await mails()).toHaveLength(1);
    // A new reminder time (the API clears remindedAt) sends again
    await prisma.partnerTask.update({
      where: { id: task.id },
      data: { remindAt: new Date(now.getTime() - 30_000), remindedAt: null },
    });
    await sendTaskReminders(prisma, now);
    expect(await mails()).toHaveLength(2);
    await prisma.partnerTask.deleteMany({ where: { affiliateId } });
  });
});

it('the public API usage log keeps 90 days (API-1)', async () => {
  const user = await prisma.user.create({
    data: { email: `usage.${run}@fb.test`, name: 'Usage', role: 'AFFILIATE' },
  });
  try {
    const key = await prisma.apiKey.create({
      data: { userId: user.id, name: 'x', keyHash: `usage-${run}`, prefix: 'fbk_x', audience: 'PARTNER' },
    });
    const now = new Date();
    const call = (days: number) => ({
      apiKeyId: key.id,
      endpoint: `/${days}`,
      method: 'GET',
      statusCode: 200,
      responseMs: 1,
      createdAt: new Date(now.getTime() - days * 86_400_000),
    });
    await prisma.apiUsageLog.createMany({ data: [call(0), call(89), call(91)] });
    await pruneApiUsage(prisma, now);
    const left = await prisma.apiUsageLog.findMany({ where: { apiKeyId: key.id } });
    expect(left.map((l) => l.endpoint).sort()).toEqual(['/0', '/89']);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});

describe('webhooks and pushes in the tick (API-4, BEY-16)', () => {
  it('sends due webhook deliveries of the endpoints given, and nothing else', async () => {
    const { createServer } = await import('node:http');
    const { encryptWebhookSecret, queueWebhook } = await import('@fb/ingest');
    const bodies: string[] = [];
    const server = createServer((req, res) => {
      let b = '';
      req.on('data', (c) => {
        b += c;
      });
      req.on('end', () => {
        bodies.push(b);
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const e = await prisma.webhookEndpoint.create({
      data: {
        name: `tick ${run}`,
        url: `http://127.0.0.1:${port}/h`,
        events: ['payment.sent'],
        secretEnc: 'x',
      },
    });
    try {
      await prisma.webhookEndpoint.update({
        where: { id: e.id },
        data: { secretEnc: encryptWebhookSecret(e.id, 'whsec_test') },
      });
      expect(
        await queueWebhook(prisma, 'payment.sent', `tick:${run}`, { payment_id: 'p1' }),
      ).toBeGreaterThanOrEqual(1);
      const cfg: WorkerConfig = {
        syncIntervalMinutes: 15,
        fullSyncHourUtc: null,
        fxSource: null,
        staleRunMinutes: 60,
        paymentCycles: false,
        emails: false,
        postbacks: false,
        stats: false,
        connectorIds: [],
        webhooks: { endpointIds: [e.id] },
      };
      process.env.POSTBACKS_ALLOW_PRIVATE_NETWORKS = 'true';
      const r = await tick(prisma, cfg, { log: quiet });
      expect(r.webhooks).toMatchObject({ sent: 1 });
      expect(r.pushes).toMatchObject({ people: 0, sent: 0 });
      expect(JSON.parse(bodies[0] as string)).toMatchObject({
        type: 'payment.sent',
        data: { payment_id: 'p1' },
      });
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await prisma.webhookDelivery.deleteMany({ where: { endpointId: e.id } });
      await prisma.webhookEndpoint.delete({ where: { id: e.id } });
    }
  });
});

describe('the worker’s jobs stand alone (BEY-22)', () => {
  it('one that fails is logged and counted, and the ones after it still run', async () => {
    const said: string[] = [];
    const kept = await prisma.systemHeartbeat.findMany({ where: { kind: 'JOB' } });
    const broken = new Proxy(prisma, {
      get(target, key) {
        if (key === 'payoutTransfer')
          return new Proxy({}, { get: () => () => Promise.reject(new Error('relation does not exist')) });
        if (key === 'partnerDomain') return { findMany: async () => [] };
        const v = Reflect.get(target, key);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as typeof prisma;
    const cfg: WorkerConfig = {
      syncIntervalMinutes: 15,
      fullSyncHourUtc: null,
      fxSource: null,
      staleRunMinutes: 60,
      paymentCycles: false,
      emails: false,
      postbacks: false,
      stats: false,
      connectorIds: [],
      partnerDomains: true,
      heartbeats: { everySeconds: 30 },
    };
    const log = { ...quiet, warn: (m: string) => said.push(m) };
    try {
      await prisma.systemHeartbeat.deleteMany({ where: { kind: 'JOB' } });
      expect((await tick(broken, cfg, { log })).failed).toEqual(['payouts']);
      const r = await tick(broken, cfg, { log });
      expect(r.failed).toEqual(['payouts']);
      expect(r.domains).toEqual({ checked: 0, activated: 0, failing: 0 });
      expect(said[0]).toContain('payouts: ');
      const beats = new Map(
        (await prisma.systemHeartbeat.findMany({ where: { kind: 'JOB' } })).map((b) => [b.name, b]),
      );
      expect(beats.get('payouts')).toMatchObject({ failures: 2, lastOkAt: null });
      expect(beats.get('payouts')?.lastError).toContain('does not exist');
      expect(beats.get('partner_domains')).toMatchObject({ failures: 0, lastWorkAt: null });
      expect(beats.get('partner_domains')?.lastOkAt).toBeInstanceOf(Date);
      expect(beats.get('emails')?.info).toEqual({ off: true });
    } finally {
      // The running system's own heartbeats
      await prisma.systemHeartbeat.deleteMany({ where: { kind: 'JOB' } });
      await prisma.systemHeartbeat.createMany({
        data: kept.map((b) => ({ ...b, info: b.info ?? undefined })),
      });
    }
  });
});

describe('long jobs go on beside the rounds (step 5.3)', () => {
  it('a round does not wait for the report totals, and the next one does not start them twice', async () => {
    const cfg: WorkerConfig = {
      syncIntervalMinutes: 15,
      fullSyncHourUtc: null,
      fxSource: null,
      staleRunMinutes: 60,
      paymentCycles: false,
      emails: false,
      postbacks: false,
      connectorIds: [],
      stats: { minutes: 0, rebuildHourUtc: null, recentDays: 35 },
      longJobsApart: true,
    };
    await prisma.statsState.upsert({
      where: { id: 'daily_stats' },
      create: { id: 'daily_stats' },
      update: {},
    });
    const before = new Date();
    // The refresh waits for this row, so it is still running when the round ends
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let locked = () => {};
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM stats_state WHERE id = 'daily_stats' FOR UPDATE`;
        locked();
        await held;
      },
      { timeout: 120_000 },
    );
    await isLocked;
    try {
      const first = await tick(prisma, cfg, { log: quiet });
      expect(first.stats).toBeNull();
      expect(longJobsRunning()).toContain('report_totals');
      await tick(prisma, cfg, { log: quiet });
      expect(longJobsRunning().filter((k) => k === 'report_totals')).toHaveLength(1);
    } finally {
      release();
      await holder;
    }
    await longJobsDone();
    expect(longJobsRunning()).toEqual([]);
    const state = await prisma.statsState.findUniqueOrThrow({ where: { id: 'daily_stats' } });
    expect(state.lastRunAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
  }, 120_000);
});
