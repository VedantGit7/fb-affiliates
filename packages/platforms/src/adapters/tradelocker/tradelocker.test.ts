import { describe, expect, it } from 'vitest';
import type { ConnectorContext } from '../../types';
import { createTradeLockerSync, mapTlPosition, mapTlUser, tlAccountTypes, tlDate } from './index';
import type { TlClosedPosition, TlUser } from './records';

const CID = 'c0123456789abcdefghijklmn';
const user = (id: string, createdDateTime: string, over: Partial<TlUser> = {}): TlUser => ({
  id,
  email: `${id}@example.com`,
  firstName: 'Jane',
  lastName: 'Roe',
  country: 'GB',
  comment: null,
  createdDateTime,
  ...over,
});
const position: TlClosedPosition = {
  instrument: 'EURUSD',
  lotSize: '100000',
  accountId: 'L#1',
  positionId: '10',
  closeTradeId: '11',
  side: 'SELL',
  amount: '0.5',
  openPrice: '1.10',
  closePrice: '1.08',
  openDateTime: '2026-11-01T10:00:00.000Z',
  closeDateTime: '2026-11-01T12:00:00.000Z',
  profit: '-12.34',
  netProfit: '-14.09',
  commission: '-1.75',
  swap: '0',
  currency: 'usd',
  closeTradeCrossPrice: '1',
};

describe('TradeLocker mapping', () => {
  it('reads a sign-up and the click from the user’s comment', () => {
    const e = mapTlUser(user('u1', '2026-11-01T10:00:00Z', { comment: `fbp_cid=${CID}&fbp_ref=JANE` }));
    expect(e).toMatchObject({
      type: 'SIGNUP',
      externalId: 'u1',
      trader: { externalId: 'u1', email: 'u1@example.com', country: 'GB', name: 'Jane Roe' },
      attribution: { clickId: CID, referralCode: 'JANE' },
    });
    expect(JSON.stringify(e.raw)).not.toMatch(/Roe|@example/);
  });

  it('turns a closed position into a trade', () => {
    expect(mapTlPosition(position, 'u1')).toMatchObject({
      externalId: '10:11',
      trader: { externalId: 'u1' },
      tradingAccount: { externalId: 'L#1' },
      side: 'SELL',
      lots: 0.5,
      notionalCents: 5_400_000,
      profitCents: -1_234,
      feeCents: 175,
      currency: 'USD',
    });
    // A yen pair: the cross rate brings the value into the account's currency
    const jpy = { ...position, instrument: 'USDJPY', closePrice: '150', closeTradeCrossPrice: '0.01' };
    expect(mapTlPosition(jpy, 'u1').notionalCents).toBe(7_500_000);
  });

  it('reads times without a zone as UTC, and which accounts count', () => {
    expect(tlDate('2026-11-01T10:00:00').toISOString()).toBe('2026-11-01T10:00:00.000Z');
    expect(tlDate('2026-11-01T10:00:00+02:00').toISOString()).toBe('2026-11-01T08:00:00.000Z');
    expect(tlAccountTypes({})).toEqual(['LIVE']);
    expect(tlAccountTypes({ accountTypes: ['DEMO'] })).toEqual(['DEMO']);
    expect(tlAccountTypes({ accountTypes: ['nope'] })).toEqual(['LIVE']);
  });
});

describe('TradeLocker sync', () => {
  function fake(routes: Record<string, (body: Record<string, unknown>) => unknown>) {
    const calls: { path: string; body: Record<string, unknown>; key: string | null }[] = [];
    const fetchFn = (async (url: URL, init?: RequestInit) => {
      const path = new URL(url).pathname.replace('/brand-api/v1', '');
      const body = JSON.parse(String(init?.body));
      calls.push({ path, body, key: new Headers(init?.headers).get('brand-api-key') });
      const answer = routes[path]?.(body);
      return answer ? Response.json(answer) : Response.json({ message: 'no' }, { status: 403 });
    }) as unknown as typeof fetch;
    const ctx: ConnectorContext = {
      connectorId: 'x',
      environment: 'SIMULATOR',
      baseUrl: 'http://tl.test/',
      credentials: { apiKey: 'k' },
      settings: { client: { retryBaseMs: 1, pageSize: 2 } },
      fetch: fetchFn,
    };
    return { ctx, calls };
  }

  it('reads users newest first and stops at the start of the range', async () => {
    const users = ['05', '04', '03', '02', '01'].map((d) => user(`u${d}`, `2026-11-${d}T00:00:00Z`));
    const f = fake({
      '/users/all': (b) => {
        const o = b.offset as number;
        return { data: users.slice(o, o + 2), hasMore: o + 2 < users.length };
      },
    });
    const got: string[] = [];
    for await (const b of createTradeLockerSync(f.ctx).changes({
      from: new Date('2026-11-03T12:00:00Z'),
      to: new Date('2026-11-04T12:00:00Z'),
    }))
      got.push(...b.map((e) => e.externalId));
    expect(got).toEqual(['u04']);
    expect(f.calls).toHaveLength(2); // the last page is never asked for
    expect(f.calls[0]).toMatchObject({ key: 'k', body: { orderBy: 'createdDateTime:DESC' } });
  });

  it('asks for closed positions a week at a time and gives them their user', async () => {
    const f = fake({
      '/accounts/brand': () => ({
        data: [{ accountId: 'L#1', userId: 'u1', createdDateTime: '2026-11-01T00:00:00Z' }],
        hasMore: false,
      }),
      '/reports/closed-positions-history-report': (b) => ({
        data: String(b.startDateTime).startsWith('2026-11-01')
          ? [position, { ...position, accountId: 'L#unknown' }]
          : [],
      }),
    });
    const trades = [];
    for await (const b of createTradeLockerSync(f.ctx).trades?.({
      from: null,
      to: new Date('2026-11-10T00:00:00Z'),
    }) ?? [])
      trades.push(...b);
    expect(trades.map((t) => t.trader.externalId)).toEqual(['u1']);
    const windows = f.calls.filter((c) => c.path.includes('closed')).map((c) => c.body);
    expect(windows.map((w) => w.endDateTime)).toEqual([
      '2026-11-08T00:00:00.000Z',
      '2026-11-10T00:00:00.000Z',
    ]);
    expect(windows[0]).toMatchObject({ type: 'LIVE' });
  });

  it('needs a base URL and a key, and says what the platform answered', async () => {
    const { ctx } = fake({});
    expect(() => createTradeLockerSync({ ...ctx, baseUrl: null })).toThrow(/base URL/);
    expect(() => createTradeLockerSync({ ...ctx, credentials: {} })).toThrow(/API key/);
    await expect(
      (async () => {
        for await (const _ of createTradeLockerSync(ctx).changes({ from: null, to: new Date() })) break;
      })(),
    ).rejects.toThrow(/403 from \/brand-api\/v1\/users\/all/);
  });
});
