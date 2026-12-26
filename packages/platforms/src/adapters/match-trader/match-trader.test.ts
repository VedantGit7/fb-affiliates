import { describe, expect, it } from 'vitest';
import type { ConnectorContext } from '../../types';
import {
  createMatchTraderSync,
  MatchTraderClient,
  signMatchTraderWebhook,
  verifyMatchTraderWebhook,
} from './client';
import { mapOrder, mapPropAccount, mapWebhook, mapWithdrawal, toCents } from './map';
import type { MtAccount, MtOrder, MtPropAccount } from './records';

const CID = 'c0123456789abcdefghijklmn';

const account: MtAccount = {
  uuid: 'acc-1',
  email: 'jane@example.com',
  created: '2026-11-01T10:00:00Z',
  updated: '2026-11-01T10:00:00Z',
  addressDetails: { country: 'GB' },
  leadDetails: { source: `fbp_cid=${CID}&fbp_ref=JANE10` },
};

const order: MtOrder = {
  uuid: 'ord-1',
  accountUuid: 'acc-1',
  offerUuid: 'off-100k',
  type: 'CHALLENGE',
  status: 'PARTIALLY_REFUNDED',
  amount: 539.1,
  discountAmount: 59.9,
  taxAmount: 0,
  currency: 'usd',
  discountCode: 'JANE10',
  paymentMethod: 'card',
  created: '2026-11-01T11:00:00Z',
  updated: '2026-11-03T11:00:00Z',
  refunds: [
    { uuid: 'ref-1', amount: 100, chargeback: false, created: '2026-11-02T00:00:00Z' },
    { uuid: 'cb-1', amount: 439.1, chargeback: true, created: '2026-11-03T00:00:00Z' },
  ],
};

describe('Match-Trader mapping', () => {
  it('converts money to cents without float drift', () => {
    expect(toCents(19.99)).toBe(1999);
    expect(toCents(539.1)).toBe(53910);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(null)).toBeUndefined();
  });

  it('reads the click and partner code from leadDetails.source on sign-up', () => {
    const [e] = mapWebhook({
      id: 'w1',
      timestamp: '',
      messageType: 'ACCOUNT',
      eventType: 'CREATED',
      body: account,
    });
    expect(e).toMatchObject({
      type: 'SIGNUP',
      externalId: 'acc-1',
      trader: { externalId: 'acc-1', email: 'jane@example.com', country: 'GB' },
      attribution: { clickId: CID, referralCode: 'JANE10' },
    });
  });

  it('turns an order into a purchase plus one event per refund or chargeback', () => {
    const [p, r, cb] = mapOrder(order);
    expect(p).toMatchObject({
      type: 'PURCHASE',
      externalId: 'ord-1',
      orderId: 'ord-1',
      amountCents: 53910,
      discountCents: 5990,
      currency: 'USD',
      attribution: { promoCode: 'JANE10' },
      product: { externalId: 'off-100k' },
    });
    expect(r).toMatchObject({ type: 'REFUND', externalId: 'ref-1', orderId: 'ord-1', amountCents: 10000 });
    expect(cb).toMatchObject({ type: 'CHARGEBACK', externalId: 'cb-1', amountCents: 43910 });
    expect(mapOrder({ ...order, type: 'RESET', refunds: [] })[0].type).toBe('RESET');
  });

  it('turns trading-account changes into challenge events with stable IDs', () => {
    const base: MtPropAccount = {
      uuid: 'ta-1',
      login: 1001,
      accountUuid: 'acc-1',
      orderUuid: 'ord-1',
      offerUuid: 'off-100k',
      phase: 'PHASE_1',
      status: 'ACTIVE',
      created: '2026-11-01T12:00:00Z',
      updated: '2026-11-01T12:00:00Z',
      statusChanged: null,
    };
    expect(mapPropAccount(base)).toEqual([]);
    expect(
      mapPropAccount({ ...base, status: 'PASSED', statusChanged: '2026-11-09T00:00:00Z' }),
    ).toMatchObject([
      {
        type: 'CHALLENGE_PASSED',
        externalId: 'ta-1:PASSED',
        tradingAccount: { externalId: 'ta-1', status: 'PASSED' },
      },
    ]);
    expect(mapPropAccount({ ...base, uuid: 'ta-2', phase: 'FUNDED' })).toMatchObject([
      { type: 'FUNDED', externalId: 'ta-2:FUNDED', tradingAccount: { stage: 'FUNDED' } },
    ]);
  });

  it('only counts paid withdrawals as trader payouts', () => {
    const w = {
      uuid: 'wd-1',
      accountUuid: 'acc-1',
      tradingAccountUuid: 'ta-2',
      amount: 1200,
      currency: 'USD',
      created: '2026-11-20T00:00:00Z',
      updated: '2026-11-21T00:00:00Z',
    };
    expect(mapWithdrawal({ ...w, status: 'PENDING' })).toEqual([]);
    expect(mapWithdrawal({ ...w, status: 'PAID' })).toMatchObject([
      { type: 'TRADER_PAYOUT', amountCents: 120000 },
    ]);
  });

  it('skips deletions and message types we do not use; rejects things that are not webhooks', () => {
    expect(
      mapWebhook({ id: 'w', timestamp: '', messageType: 'ACCOUNT', eventType: 'DELETED', body: account }),
    ).toEqual([]);
    expect(
      mapWebhook({ id: 'w', timestamp: '', messageType: 'LOGIN', eventType: 'CREATED', body: {} }),
    ).toEqual([]);
    expect(() => mapWebhook({ hello: 'world' })).toThrow(/Not a Match-Trader webhook/);
  });
});

describe('Match-Trader webhooks', () => {
  const ctx = (webhookSecret?: string): ConnectorContext => ({
    connectorId: 'x',
    environment: 'SIMULATOR',
    baseUrl: null,
    credentials: webhookSecret ? { webhookSecret } : {},
    settings: {},
  });
  const req = (rawBody: string, sig: string | null) => ({ rawBody, headers: { get: () => sig } });

  it('accepts only a body signed with the connector’s secret', () => {
    const body = JSON.stringify({ messageType: 'ACCOUNT' });
    const sig = signMatchTraderWebhook(body, 's3cret');
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifyMatchTraderWebhook(req(body, sig), ctx('s3cret'))).toBe(true);
    expect(verifyMatchTraderWebhook(req(`${body} `, sig), ctx('s3cret'))).toBe(false);
    expect(verifyMatchTraderWebhook(req(body, sig), ctx('other'))).toBe(false);
    expect(verifyMatchTraderWebhook(req(body, null), ctx('s3cret'))).toBe(false);
    expect(verifyMatchTraderWebhook(req(body, 'sha256=short'), ctx('s3cret'))).toBe(false);
    expect(verifyMatchTraderWebhook(req(body, sig), ctx())).toBe(false);
  });
});

describe('Match-Trader client', () => {
  type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;
  function fakeFetch(replies: Reply[]) {
    const calls: { url: string; auth: string | null }[] = [];
    const fn = (async (url: URL, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
      const r = replies.shift();
      if (!r) throw new Error('no more replies');
      if (r instanceof Error) throw r;
      return new Response(r.body === undefined ? '' : JSON.stringify(r.body), {
        status: r.status,
        headers: r.headers,
      });
    }) as unknown as typeof fetch;
    return { fn, calls };
  }
  const ctx = (fetchFn: typeof fetch, client: Record<string, number> = {}): ConnectorContext => ({
    connectorId: 'x',
    environment: 'SIMULATOR',
    baseUrl: 'http://sim.test/',
    credentials: { apiToken: 'tok' },
    settings: { client: { retryBaseMs: 1, ...client } },
    fetch: fetchFn,
  });

  it('needs a base URL and a token', () => {
    expect(() => new MatchTraderClient({ ...ctx(fetch), baseUrl: null })).toThrow(/base URL/);
    expect(() => new MatchTraderClient({ ...ctx(fetch), credentials: {} })).toThrow(/API token/);
  });

  it('retries 429, 5xx and network errors, then succeeds', async () => {
    const f = fakeFetch([
      { status: 429, headers: { 'retry-after': '0' } },
      { status: 503 },
      new TypeError('fetch failed'),
      { status: 200, body: { ok: 1 } },
    ]);
    const c = new MatchTraderClient(ctx(f.fn));
    await expect(c.get('/v1/offers', { a: 'b' })).resolves.toEqual({ ok: 1 });
    expect(f.calls).toHaveLength(4);
    expect(f.calls[0]).toEqual({ url: 'http://sim.test/v1/offers?a=b', auth: 'Bearer tok' });
  });

  it('does not retry other client errors, and gives up after maxAttempts', async () => {
    const bad = fakeFetch([{ status: 401, body: { error: 'bad token' } }]);
    await expect(new MatchTraderClient(ctx(bad.fn)).get('/v1/offers')).rejects.toMatchObject({ status: 401 });
    expect(bad.calls).toHaveLength(1);

    const down = fakeFetch([{ status: 500 }, { status: 502 }, { status: 503 }]);
    await expect(
      new MatchTraderClient(ctx(down.fn, { maxAttempts: 3 })).get('/v1/offers'),
    ).rejects.toMatchObject({
      status: 503,
    });
    expect(down.calls).toHaveLength(3);
  });

  it('syncs accounts before orders, page by page, for the requested range', async () => {
    const page = <T>(content: T[], n: number, last: boolean) => ({
      status: 200,
      body: { content, page: n, size: 1, last },
    });
    const f = fakeFetch([
      page([account], 0, false),
      page([{ ...account, uuid: 'acc-2' }], 1, true),
      page([{ ...order, refunds: [] }], 0, true),
      page([], 0, true), // trading accounts
      page([], 0, true), // withdrawals
    ]);
    const sync = createMatchTraderSync(ctx(f.fn, { pageSize: 1 }));
    const batches = [];
    for await (const b of sync.changes({
      from: new Date('2026-11-01T00:00:00Z'),
      to: new Date('2026-11-02T00:00:00Z'),
    }))
      batches.push(b.map((e) => `${e.type}:${e.externalId}`));
    expect(batches).toEqual([['SIGNUP:acc-1'], ['SIGNUP:acc-2'], ['PURCHASE:ord-1']]);
    const first = new URL(f.calls[0].url);
    expect(first.pathname).toBe('/v1/accounts');
    expect(Object.fromEntries(first.searchParams)).toEqual({
      updatedFrom: '2026-11-01T00:00:00.000Z',
      updatedTo: '2026-11-02T00:00:00.000Z',
      page: '0',
      size: '1',
    });
    expect(f.calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/v1/accounts',
      '/v1/accounts',
      '/v1/prop/orders',
      '/v1/prop/trading-accounts',
      '/v1/withdrawals',
    ]);
  });
});
