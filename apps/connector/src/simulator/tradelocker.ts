/**
 * TradeLocker simulator (SPEC MTR-8): the Brand API calls our connector makes, answering with
 * the documented fields, limits and errors (read 2026-12-12).
 *
 * DEVELOPMENT AND TESTS ONLY: the /_sim control endpoints have no authentication. Served by the
 * Match-Trader simulator under /tradelocker:
 *
 *   /tradelocker/brand-api/v1/users/all, /accounts/brand, /reports/closed-positions-history-report
 *   /tradelocker/register  GET/POST the website's registration page: creates the user with the
 *                          query string in `comment`, as the website would through the Brand API,
 *                          then goes to the Stripe simulator's checkout
 *   /tradelocker/_sim      POST users, POST accounts, POST positions, POST faults {failNext},
 *                          GET state, POST reset
 */
import { randomUUID } from 'node:crypto';
import { TL_API_KEY_HEADER, type TlAccount, type TlClosedPosition, type TlUser } from '@fb/platforms';
import { Hono } from 'hono';
import { html } from 'hono/html';

/** A test value for the simulator only; never a real key. */
export const SIM_TRADELOCKER_API_KEY = 'sim-tradelocker-key';

const SYMBOLS: Record<string, { lotSize: number; price: number }> = {
  EURUSD: { lotSize: 100_000, price: 1.08 },
  XAUUSD: { lotSize: 100, price: 2350 },
};
const MAX_RANGE_MS = 90 * 86_400_000;

export function createTradeLockerSimulator(opts: { now?: () => Date } = {}) {
  const now = opts.now ?? (() => new Date());
  const state = {
    users: [] as TlUser[],
    accounts: [] as TlAccount[],
    positions: [] as TlClosedPosition[],
    failNext: [] as number[],
    n: 617_000,
  };
  const iso = (s?: string) => (s ? new Date(s) : now()).toISOString();

  function addUser(b: Partial<TlUser>): TlUser {
    const u: TlUser = {
      id: randomUUID(),
      email: b.email ?? `tl.${++state.n}@example.com`,
      firstName: b.firstName ?? 'Sim',
      lastName: b.lastName ?? 'Trader',
      country: b.country ?? 'GB',
      comment: b.comment ?? null,
      createdDateTime: iso(b.createdDateTime),
    };
    state.users.push(u);
    return u;
  }
  function addAccount(b: Partial<TlAccount> & { userId: string }): TlAccount {
    const type = b.type === 'DEMO' ? 'DEMO' : 'LIVE';
    const a: TlAccount = {
      accountId: `${type[0]}#${++state.n}`,
      accountName: b.accountName ?? 'Challenge account',
      userId: b.userId,
      userGroupId: b.userGroupId ?? '27495',
      type,
      status: 'ACTIVE',
      externalId: b.externalId ?? null,
      createdDateTime: iso(b.createdDateTime),
    };
    state.accounts.push(a);
    return a;
  }

  const app = new Hono();
  const error = (status: 400 | 401 | 404 | 429 | 500, message: string) =>
    new Response(JSON.stringify({ message, status: 'error', statusCode: status, requestId: randomUUID() }), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  // ── Brand API ──
  app.use('/brand-api/*', async (c, next) => {
    const fault = state.failNext.shift();
    if (fault) return error(fault as 500, `simulated ${fault}`);
    if (c.req.header(TL_API_KEY_HEADER) !== SIM_TRADELOCKER_API_KEY) return error(401, 'Unauthorized');
    await next();
  });
  const list = <T extends { createdDateTime: string }>(
    rows: T[],
    b: { offset?: number; limit?: number; orderBy?: string },
    fallback: string,
  ) => {
    const [column, direction] = (b.orderBy ?? fallback).split(':');
    if (column !== 'createdDateTime' || !['ASC', 'DESC'].includes(direction)) return null;
    const offset = b.offset ?? 0;
    const limit = b.limit ?? 10_000;
    if (offset < 0 || limit < 1 || limit > 100_000) return null;
    const sign = direction === 'ASC' ? 1 : -1;
    const sorted = [...rows].sort((x, y) => sign * x.createdDateTime.localeCompare(y.createdDateTime));
    return { data: sorted.slice(offset, offset + limit), hasMore: offset + limit < sorted.length };
  };
  app.post('/brand-api/v1/users/all', async (c) => {
    const res = list(state.users, await c.req.json(), 'createdDateTime:DESC');
    return res ? c.json(res) : error(400, 'Invalid paging');
  });
  app.post('/brand-api/v1/accounts/brand', async (c) => {
    const res = list(state.accounts, await c.req.json(), 'createdDateTime:ASC');
    return res ? c.json(res) : error(400, 'Invalid paging');
  });
  app.post('/brand-api/v1/reports/closed-positions-history-report', async (c) => {
    const b = await c.req.json<{ type?: string; startDateTime?: string; endDateTime?: string }>();
    const from = Date.parse(b.startDateTime ?? '');
    const to = Date.parse(b.endDateTime ?? '');
    if (b.type !== 'LIVE' && b.type !== 'DEMO') return error(400, 'type must be LIVE or DEMO');
    if (Number.isNaN(from) || Number.isNaN(to))
      return error(400, 'startDateTime and endDateTime are required');
    if (to - from > MAX_RANGE_MS) return error(400, 'The range is over 90 days');
    const data = state.positions
      .filter((p) => {
        const t = Date.parse(p.closeDateTime);
        return p.accountId.startsWith(b.type === 'LIVE' ? 'L#' : 'D#') && t >= from && t <= to;
      })
      .sort((x, y) => x.closeDateTime.localeCompare(y.closeDateTime));
    return c.json({ data });
  });

  // ── Control ──
  app.get('/_sim/state', (c) =>
    c.json({ users: state.users, accounts: state.accounts, positions: state.positions }),
  );
  app.post('/_sim/reset', (c) => {
    Object.assign(state, { users: [], accounts: [], positions: [], failNext: [] });
    return c.json({ ok: true });
  });
  app.post('/_sim/faults', async (c) => {
    const b = await c.req.json<{ status: number; count?: number }>();
    for (let i = 0; i < (b.count ?? 1); i++) state.failNext.push(b.status);
    return c.json({ failNext: state.failNext });
  });
  app.post('/_sim/users', async (c) => c.json(addUser(await c.req.json()), 201));
  app.post('/_sim/accounts', async (c) => {
    const b = await c.req.json<Partial<TlAccount>>();
    const user = state.users.find((u) => u.id === b.userId);
    return user ? c.json(addAccount({ ...b, userId: user.id }), 201) : error(404, 'unknown userId');
  });
  app.post('/_sim/positions', async (c) => {
    const b = await c.req.json<{
      accountId?: string;
      instrument?: string;
      side?: 'BUY' | 'SELL';
      lots?: number;
      profit?: number;
      commission?: number;
      closed?: string;
    }>();
    if (!state.accounts.some((a) => a.accountId === b.accountId)) return error(404, 'unknown accountId');
    const instrument = b.instrument && b.instrument in SYMBOLS ? b.instrument : 'EURUSD';
    const s = SYMBOLS[instrument];
    const lots = b.lots ?? 0.5;
    const commission = b.commission ?? -lots * 3.5;
    const profit = b.profit ?? 12.5;
    const closed = iso(b.closed);
    const p: TlClosedPosition = {
      instrument,
      lotSize: String(s.lotSize),
      accountId: b.accountId as string,
      positionId: String(++state.n),
      closeTradeId: String(++state.n),
      side: b.side ?? 'BUY',
      amount: String(lots),
      openPrice: String(s.price),
      closePrice: String(s.price),
      openDateTime: new Date(Date.parse(closed) - 3_600_000).toISOString(),
      closeDateTime: closed,
      profit: String(profit),
      netProfit: String(profit + commission),
      commission: String(commission),
      swap: '0',
      currency: 'USD',
      closeTradeCrossPrice: '1',
    };
    state.positions.push(p);
    return c.json(p, 201);
  });

  // ── The website's registration page ──
  const page = (body: ReturnType<typeof html>) => html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Create your account · TradeLocker simulator</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}label{display:block;margin:.75rem 0 .25rem}
input,button{font:inherit;padding:.5rem;width:100%;box-sizing:border-box}button{margin-top:1rem;cursor:pointer}
.note{color:#666;font-size:.85rem}</style></head>
<body><p class="note">TradeLocker simulator: development only</p><h1>Create your account</h1>${body}</body></html>`;
  app.get('/register', (c) =>
    c.html(
      page(html`<form method="post">
  <input type="hidden" name="comment" value="${new URL(c.req.url).search.slice(1)}">
  <label for="email">Email</label><input id="email" name="email" type="email" required>
  <label for="country">Country</label><input id="country" name="country" value="GB" maxlength="2">
  <button type="submit">Register</button>
</form>`),
    ),
  );
  app.post('/register', async (c) => {
    const f = await c.req.parseBody();
    const email = String(f.email ?? '').trim();
    if (!email.includes('@')) return c.html(page(html`<p role="alert">Enter an email.</p>`), 400);
    const comment = String(f.comment ?? '');
    const u = addUser({ email, country: String(f.country || 'GB').toUpperCase(), comment: comment || null });
    addAccount({ userId: u.id });
    const q = new URLSearchParams(comment);
    q.set('trader_id', u.id);
    q.set('email', email);
    return c.redirect(`/stripe/checkout?${q}`, 303);
  });
  return { app, state };
}
