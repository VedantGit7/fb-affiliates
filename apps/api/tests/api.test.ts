/**
 * The API against the real database (DATABASE_URL, DATA_ENCRYPTION_KEYS). Calls the app
 * in-process; no server needed.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@fb/db';
import { encryptCredentials } from '@fb/ingest';
import { matchTraderApi, signEventsRequest } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';

const prisma = createPrismaClient();
const app = createApp({ prisma, log: { warn: () => {}, error: console.error } });
const run = randomBytes(4).toString('hex');
const secret = randomBytes(32).toString('base64url');
const hookSecret = randomBytes(32).toString('base64url');
const users: string[] = [];
const connectors: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
// biome-ignore lint/suspicious/noExplicitAny: test responses
const json = (res: Response): Promise<any> => res.json();

async function connector(
  platform: string,
  status: 'ACTIVE' | 'PAUSED',
  creds: Record<string, string>,
  settings = {},
) {
  const c = await prisma.connector.create({
    data: { platform, name: uid(`test ${platform}`), environment: 'SIMULATOR', status, settings },
  });
  await prisma.connector.update({
    where: { id: c.id },
    data: { credentialsEncrypted: encryptCredentials(c.id, creds) },
  });
  connectors.push(c.id);
  return c;
}

let active: string;
let paused: string;
let asMatchTrader: string;
let mt: string;
let affiliateId: string;
let clickId: string;

beforeAll(async () => {
  active = (await connector('events_api', 'ACTIVE', { signingSecret: secret })).id;
  paused = (await connector('events_api', 'PAUSED', { signingSecret: secret })).id;
  asMatchTrader = (
    await connector('events_api', 'ACTIVE', { signingSecret: secret }, { traderPlatform: 'match_trader' })
  ).id;
  mt = (await connector('match_trader', 'ACTIVE', { apiToken: 'x', webhookSecret: hookSecret })).id;
  const user = await prisma.user.create({
    data: { email: `api.${run}@fb.test`, name: 'API test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const aff = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `API${run.toUpperCase()}`,
      payoutDetails: {},
    },
  });
  affiliateId = aff.id;
  clickId = (await prisma.click.create({ data: { affiliateId, createdAt: new Date(Date.now() - 3600_000) } }))
    .id;
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
  await prisma.trader.deleteMany({ where: { externalId: { contains: run } } });
  await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } }); // event emails (COMM-1)
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

function send(
  body: unknown,
  opts: { connector?: string | null; key?: string; at?: Date; sig?: string } = {},
) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const c = opts.connector === undefined ? active : opts.connector;
  if (c) headers['x-fb-connector'] = c;
  headers['x-fb-signature'] = opts.sig ?? signEventsRequest(raw, opts.key ?? secret, opts.at);
  return app.request('/v1/events', { method: 'POST', headers, body: raw });
}

const signup = (extra: Record<string, unknown> = {}) => ({
  type: 'SIGNUP',
  id: uid('signup'),
  occurred_at: new Date().toISOString(),
  trader: { id: uid('trader'), email: 'someone@example.com', country: 'de' },
  ...extra,
});

describe('POST /v1/events: many at once for one partner (step 5.3)', () => {
  // Sign-ups for one partner took the partner's lock after writing rows that point at it: with
  // FOR UPDATE two of them waited on each other (a deadlock), and the rest queued for the lock
  // until Prisma gave up (both answered 500). Now only a CPL plan's sign-ups take that lock.
  it('takes 24 sign-ups at the same moment, each once', async () => {
    const code = `API${run.toUpperCase()}`;
    const res = await Promise.all(
      Array.from({ length: 24 }, () => send({ events: [signup({ referral_code: code })] })),
    );
    expect(res.map((r) => r.status)).toEqual(Array(24).fill(200));
    const bodies = (await Promise.all(res.map((r) => r.json()))) as {
      results: { status: string; event_id: string }[];
    }[];
    const results = bodies.map((b) => b.results[0]);
    expect(results.map((r) => r.status)).toEqual(Array(24).fill('PROCESSED'));
    expect(new Set(results.map((r) => r.event_id)).size).toBe(24);
  });
});

describe('POST /v1/events: security', () => {
  const body = { events: [signup()] };
  it.each([
    ['no connector header', { connector: null }, 401, /missing x-fb-connector/],
    ['unknown connector', { connector: 'nope' }, 401, /unknown connector/],
    ['paused connector', { connector: 'PAUSED' }, 403, /paused/],
    ['wrong secret', { key: 'wrong' }, 401, /does not match/],
    ['old signature', { at: new Date(Date.now() - 10 * 60_000) }, 401, /too old/],
    ['malformed signature', { sig: 'v1=abc' }, 401, /malformed/],
  ])('rejects %s', async (_, opts, status, message) => {
    const o = { ...opts } as Parameters<typeof send>[1] & { connector?: string | null };
    if (o.connector === 'PAUSED') o.connector = paused;
    const res = await send(body, o);
    expect(res.status).toBe(status);
    expect((await json(res)).message).toMatch(message);
  });

  it('rejects a body changed after signing', async () => {
    const raw = JSON.stringify(body);
    const res = await send(raw.replace('SIGNUP', 'PURCHASE'), { sig: signEventsRequest(raw, secret) });
    expect(res.status).toBe(401);
  });
});

describe('POST /v1/events', () => {
  it('stores events, attributes them, and is idempotent', async () => {
    const e = signup({ click_id: clickId });
    const first = await send({ events: [e] });
    expect(first.status).toBe(200);
    const [r] = (await json(first)).results;
    expect(r).toMatchObject({ id: e.id, duplicate: false, status: 'PROCESSED', affiliate_id: affiliateId });

    const again = await send({ events: [e] });
    expect((await json(again)).results[0]).toMatchObject({ event_id: r.event_id, duplicate: true });
    const row = await prisma.platformEvent.findUniqueOrThrow({ where: { id: r.event_id } });
    expect(row).toMatchObject({ source: 'events_api', connectorId: active, traderPlatform: 'events_api' });
    expect(JSON.stringify(row.payload)).not.toContain('someone@example.com');
  });

  it('reads the click from attribution_key and files traders under the configured platform', async () => {
    const e = signup({ attribution_key: `utm_source=partners&fbp_cid=${clickId}` });
    const res = await send({ events: [e] }, { connector: asMatchTrader });
    expect((await json(res)).results[0]).toMatchObject({ status: 'PROCESSED', affiliate_id: affiliateId });
    const trader = await prisma.trader.findFirstOrThrow({ where: { externalId: e.trader.id } });
    expect(trader).toMatchObject({ platform: 'match_trader', country: 'DE', attributionMethod: 'COOKIE' });
  });

  it('explains what is wrong with a body', async () => {
    const res = await send({
      events: [
        { type: 'PURCHASE', id: 'x', occurred_at: 'yesterday', trader: { id: 't' }, amount_cents: 100 },
        { type: 'REFUND', id: 'y', occurred_at: new Date().toISOString(), trader: { id: 't' } },
      ],
    });
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.error).toBe('invalid_request');
    const paths = body.issues.map((i: { path: string }) => i.path);
    expect(paths).toEqual(
      expect.arrayContaining(['events.0.occurred_at', 'events.0.currency', 'events.1.order_id']),
    );
  });

  it('takes a payment fee on purchases, never more than the amount', async () => {
    const e = signup({ click_id: clickId });
    await send({ events: [e] });
    const purchase = {
      type: 'PURCHASE',
      id: uid('order'),
      order_id: uid('order'),
      occurred_at: new Date().toISOString(),
      trader: { id: e.trader.id },
      amount_cents: 10_000,
      fee_cents: 350,
      currency: 'USD',
    };
    const ok = await send({ events: [purchase] });
    expect(ok.status).toBe(200);
    const [r] = (await json(ok)).results;
    const row = await prisma.platformEvent.findUniqueOrThrow({ where: { id: r.event_id } });
    expect(row).toMatchObject({ feeCents: 350, feeBaseCents: 350 });

    const bad = await send({ events: [{ ...purchase, id: uid('order'), fee_cents: 10_001 }] });
    expect(bad.status).toBe(400);
    expect((await json(bad)).issues.map((i: { path: string }) => i.path)).toEqual(['events.0.fee_cents']);
  });

  it('limits a request to 100 events', async () => {
    const res = await send({ events: Array.from({ length: 101 }, () => signup()) });
    expect(res.status).toBe(400);
  });

  it('publishes its OpenAPI document', async () => {
    const res = await app.request('/openapi.json');
    const doc = await json(res);
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.paths['/v1/events'].post.requestBody).toBeDefined();
    expect(doc.components.schemas.Event.properties.amount_cents).toBeDefined();
  });

  it('reports health', async () => {
    expect((await app.request('/health')).status).toBe(200);
  });

  it('answers only on the addresses SECURITY.md lists (step 5.2)', () => {
    const routes = [
      ...new Set(app.routes.filter((r) => r.method !== 'ALL').map((r) => `${r.method} ${r.path}`)),
    ];
    expect(routes.sort()).toEqual(
      [
        'GET /friends/me',
        'GET /friends/widget',
        'GET /friends/widget.js',
        'GET /health',
        'GET /openapi.json',
        'POST /friends/view',
        'POST /leads/:offerId/status',
        'POST /v1/events',
        'POST /webhooks/:platform/:connectorId',
      ].sort(),
    );
  });

  it('every answer says nosniff and may not be framed, refusals included (step 5.2)', async () => {
    for (const res of [
      await app.request('/health'),
      await app.request('/openapi.json'),
      await app.request('/v1/events', { method: 'POST', body: '{}' }),
      await app.request('/nowhere'),
    ]) {
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
    }
  });
});

describe('POST /webhooks/match_trader/:connector', () => {
  const { signMatchTraderWebhook } = matchTraderApi;
  const hook = (body: unknown, key = hookSecret, to = mt) => {
    const raw = JSON.stringify(body);
    return app.request(`/webhooks/match_trader/${to}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signature': signMatchTraderWebhook(raw, key) },
      body: raw,
    });
  };
  const account = () => ({
    uuid: uid('mtacc'),
    email: 'trader@example.com',
    created: new Date().toISOString(),
    updated: new Date().toISOString(),
    leadDetails: { source: `fbp_cid=${clickId}` },
  });

  it('accepts a signed webhook and attributes the trader', async () => {
    const acc = account();
    const msg = {
      id: uid('w'),
      timestamp: acc.created,
      messageType: 'ACCOUNT',
      eventType: 'CREATED',
      body: acc,
    };
    const res = await hook(msg);
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({
      received: 1,
      results: [{ type: 'SIGNUP', status: 'PROCESSED', duplicate: false }],
    });
    const trader = await prisma.trader.findFirstOrThrow({
      where: { platform: 'match_trader', externalId: acc.uuid },
    });
    expect(trader.affiliateId).toBe(affiliateId);

    // The platform retrying the same webhook changes nothing
    expect((await json(await hook(msg))).results[0].duplicate).toBe(true);
  });

  it('rejects bad signatures, unknown platforms and connectors, and non-webhooks', async () => {
    const msg = { id: 'w', timestamp: '', messageType: 'ACCOUNT', eventType: 'CREATED', body: account() };
    expect((await hook(msg, 'wrong')).status).toBe(401);
    expect((await hook(msg, hookSecret, 'nope')).status).toBe(404);
    expect((await hook(msg, hookSecret, active)).status).toBe(404); // an events_api connector
    expect((await app.request(`/webhooks/events_api/${active}`, { method: 'POST', body: '{}' })).status).toBe(
      404,
    );
    expect((await hook({ hello: 'world' })).status).toBe(400);
  });

  it('records a malformed record as rejected instead of failing the whole delivery', async () => {
    const bad = { ...account(), created: 'not a date' };
    const res = await hook({
      id: 'w',
      timestamp: '',
      messageType: 'ACCOUNT',
      eventType: 'CREATED',
      body: bad,
    });
    expect(res.status).toBe(200);
    expect((await json(res)).results[0]).toMatchObject({
      status: 'REJECTED',
      error: expect.stringMatching(/occurredAt/),
    });
  });
});

describe('rate limits (SEC-6)', () => {
  const limited = createApp({
    prisma,
    log: { warn: () => {}, error: console.error },
    limits: {
      perConnectorPerMinute: 3,
      failuresPerIpPerMinute: 2,
      clientIp: { trustedHeaders: ['x-test-ip'], trustedProxies: [] },
    },
  });
  const post = (ip: string, connectorId: string, key = secret) => {
    const raw = JSON.stringify({ events: [signup()] });
    return limited.request('/v1/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-test-ip': ip,
        'x-fb-connector': connectorId,
        'x-fb-signature': signEventsRequest(raw, key),
      },
      body: raw,
    });
  };

  it('turns away an address after repeated failed requests, even with a good signature', async () => {
    const ip = `198.51.100.${Number.parseInt(run.slice(0, 2), 16) % 250}`;
    expect((await post(ip, active, 'wrong')).status).toBe(401);
    expect((await post(ip, 'nope')).status).toBe(401);
    const blocked = await post(ip, active);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await json(blocked)).error).toBe('rate_limited');
    // Another address is not affected
    expect((await post('203.0.113.7', active)).status).toBe(200);
  });

  it('limits requests per connector', async () => {
    const own = (await connector('events_api', 'ACTIVE', { signingSecret: secret })).id;
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await post(`192.0.2.${i + 1}`, own)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect((await post('192.0.2.9', active)).status).toBe(200);
  });
});
