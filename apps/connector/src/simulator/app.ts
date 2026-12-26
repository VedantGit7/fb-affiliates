/**
 * Match-Trader simulator (SPEC MTR-10). Funded Beyond has no Match-Trader access yet, so the
 * connector is built and tested against this. It serves the record shapes and REST paths in
 * @fb/platforms/adapters/match-trader/records.ts and sends signed webhooks.
 *
 * DEVELOPMENT AND TESTS ONLY: the /_sim control endpoints have no authentication.
 *
 *   Broker REST (Bearer token)   GET /v1/offers, /v1/accounts, /v1/prop/orders,
 *                                /v1/prop/trading-accounts, /v1/withdrawals, /v1/prop/trades
 *                                (paged); GET/POST/PUT /v1/prop/discount-codes (promo codes
 *                                pushed by us; an order with a known code gets its discount,
 *                                any other code 10%)
 *   Trader pages                 GET/POST /register, /checkout: a registration form that keeps
 *                                every query parameter in leadDetails.source, as a CRM would
 *   Control                      /_sim/... create records, change them, inject faults, queue,
 *                                duplicate and shuffle webhooks (see routes below)
 *   Postback receiver            GET/POST /_sim/postback-receiver stands in for a partner's
 *                                tracker: it records every call (GET .../log) and can answer
 *                                with an error to show retries (POST .../fail). Our postbacks
 *                                reach it only with POSTBACKS_ALLOW_PRIVATE_NETWORKS=true.
 */
import { randomUUID } from 'node:crypto';
import {
  type MtAccount,
  type MtDiscountCode,
  type MtMessageType,
  type MtOffer,
  type MtOrder,
  type MtPropAccount,
  type MtTrade,
  type MtWebhook,
  type MtWithdrawal,
  matchTraderApi,
} from '@fb/platforms';
import { Hono } from 'hono';
import { html } from 'hono/html';

export interface SimulatorOptions {
  /** Bearer token the REST API accepts. */
  token: string;
  webhookUrl?: string | null;
  webhookSecret?: string | null;
  /** For tests: how webhooks are sent (defaults to the global fetch). */
  fetch?: typeof fetch;
  now?: () => Date;
}

interface ReceivedPostback {
  at: string;
  method: string;
  url: string;
  event: string | null;
  delivery: string | null;
  signature: string | null;
  test: boolean;
  body: string | null;
  answered: number;
}

interface Delivery {
  id: string;
  messageType: string;
  eventType: string;
  status: number | null;
  error?: string;
  at: string;
}

const SEED_OFFERS: MtOffer[] = [
  {
    uuid: 'offer-10k-2step',
    name: '10K Two-Step',
    type: 'CHALLENGE',
    phases: 2,
    initialBalance: 10_000,
    price: 99,
    currency: 'USD',
    active: true,
  },
  {
    uuid: 'offer-50k-2step',
    name: '50K Two-Step',
    type: 'CHALLENGE',
    phases: 2,
    initialBalance: 50_000,
    price: 299,
    currency: 'USD',
    active: true,
  },
  {
    uuid: 'offer-100k-1step',
    name: '100K One-Step',
    type: 'CHALLENGE',
    phases: 1,
    initialBalance: 100_000,
    price: 499,
    currency: 'USD',
    active: true,
  },
  {
    uuid: 'offer-25k-eur',
    name: '25K Two-Step (EUR)',
    type: 'CHALLENGE',
    phases: 2,
    initialBalance: 25_000,
    price: 199,
    currency: 'EUR',
    active: true,
  },
  {
    uuid: 'offer-reset',
    name: 'Challenge reset',
    type: 'RESET',
    phases: null,
    initialBalance: null,
    price: 79,
    currency: 'USD',
    active: true,
  },
];

export function createSimulator(opts: SimulatorOptions) {
  const now = opts.now ?? (() => new Date());
  const send = opts.fetch ?? fetch;
  const state = {
    offers: new Map<string, MtOffer>(),
    accounts: new Map<string, MtAccount>(),
    orders: new Map<string, MtOrder>(),
    propAccounts: new Map<string, MtPropAccount>(),
    withdrawals: new Map<string, MtWithdrawal>(),
    // `updated` is the close time, for paging
    trades: new Map<string, MtTrade & { updated: string }>(),
    discountCodes: new Map<string, MtDiscountCode & { updated: string }>(),
    webhookUrl: opts.webhookUrl ?? null,
    webhookSecret: opts.webhookSecret ?? null,
    /** immediate: send as records change; queue: hold until /_sim/webhooks/flush */
    webhookMode: 'immediate' as 'immediate' | 'queue',
    /** Send every webhook twice (platforms retry; we must not count twice) */
    duplicate: false,
    queue: [] as MtWebhook[],
    deliveries: [] as Delivery[],
    faults: { latencyMs: 0, failNext: [] as number[] },
    login: 100_000,
    postbacks: [] as ReceivedPostback[],
    postbackFailNext: [] as number[],
  };
  const reset = () => {
    for (const m of [
      state.offers,
      state.accounts,
      state.orders,
      state.propAccounts,
      state.withdrawals,
      state.trades,
      state.discountCodes,
    ])
      m.clear();
    for (const o of SEED_OFFERS) state.offers.set(o.uuid, { ...o });
    state.queue = [];
    state.deliveries = [];
    state.faults = { latencyMs: 0, failNext: [] };
    state.webhookMode = 'immediate';
    state.duplicate = false;
    state.postbacks = [];
    state.postbackFailNext = [];
  };
  reset();

  const iso = (d?: string | Date) => (d ? new Date(d) : now()).toISOString();

  // ── Webhooks ──
  async function deliver(msg: MtWebhook): Promise<Delivery> {
    const d: Delivery = {
      id: msg.id,
      messageType: msg.messageType,
      eventType: msg.eventType,
      status: null,
      at: iso(),
    };
    if (!state.webhookUrl || !state.webhookSecret) {
      d.error = 'no webhook URL or secret configured';
    } else {
      const body = JSON.stringify(msg);
      try {
        const res = await send(state.webhookUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-signature': matchTraderApi.signMatchTraderWebhook(body, state.webhookSecret),
          },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        d.status = res.status;
        if (!res.ok) d.error = (await res.text()).slice(0, 300);
      } catch (e) {
        d.error = e instanceof Error ? e.message : String(e);
      }
    }
    state.deliveries.push(d);
    if (state.deliveries.length > 500) state.deliveries.shift();
    return d;
  }

  async function emit(messageType: MtMessageType, eventType: 'CREATED' | 'UPDATED', body: unknown) {
    const msg: MtWebhook = {
      id: randomUUID(),
      timestamp: iso(),
      messageType,
      eventType,
      body: structuredClone(body),
    };
    const copies = state.duplicate ? [msg, msg] : [msg];
    if (state.webhookMode === 'queue') state.queue.push(...copies);
    else for (const m of copies) await deliver(m);
  }

  // ── Records ──
  function createAccount(input: {
    email: string;
    country?: string;
    source?: string | null;
    created?: string;
    firstname?: string;
  }) {
    const at = iso(input.created);
    const a: MtAccount = {
      uuid: randomUUID(),
      email: input.email,
      created: at,
      updated: at,
      personalDetails: { firstname: input.firstname ?? 'Sim', lastname: 'Trader' },
      addressDetails: { country: input.country ?? 'GB' },
      leadDetails: { source: input.source ?? null, statusUuid: null },
      accountConfiguration: { partnerId: '1' },
    };
    state.accounts.set(a.uuid, a);
    return a;
  }

  function openStage(order: MtOrder, phase: MtPropAccount['phase'], at: string): MtPropAccount {
    const p: MtPropAccount = {
      uuid: randomUUID(),
      login: ++state.login,
      accountUuid: order.accountUuid,
      orderUuid: order.uuid,
      offerUuid: order.offerUuid,
      phase,
      status: 'ACTIVE',
      created: at,
      updated: at,
      statusChanged: null,
    };
    state.propAccounts.set(p.uuid, p);
    return p;
  }

  function page<T extends { updated: string; uuid: string }>(all: Iterable<T>, q: URLSearchParams) {
    const from = q.get('updatedFrom');
    const to = q.get('updatedTo');
    const pageNo = Math.max(0, Number(q.get('page') ?? 0) || 0);
    const size = Math.min(500, Math.max(1, Number(q.get('size') ?? 100) || 100));
    const rows = [...all]
      .filter(
        (r) =>
          (!from || r.updated >= new Date(from).toISOString()) &&
          (!to || r.updated <= new Date(to).toISOString()),
      )
      .sort((a, b) => a.updated.localeCompare(b.updated) || a.uuid.localeCompare(b.uuid));
    const content = rows.slice(pageNo * size, pageNo * size + size);
    return { content, page: pageNo, size, last: (pageNo + 1) * size >= rows.length };
  }

  const app = new Hono();
  const bad = (message: string, status: 400 | 404 = 400) =>
    new Response(JSON.stringify({ error: message }), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  // ── Broker REST API ──
  app.use('/v1/*', async (c, next) => {
    if (state.faults.latencyMs) await new Promise((r) => setTimeout(r, state.faults.latencyMs));
    if (c.req.header('authorization') !== `Bearer ${opts.token}`)
      return c.json({ error: 'Unauthorized' }, 401);
    const fault = state.faults.failNext.shift();
    if (fault)
      return c.json(
        { error: `simulated ${fault}` },
        fault as 500,
        fault === 429 ? { 'retry-after': '0' } : {},
      );
    await next();
  });
  app.get('/v1/offers', (c) => c.json([...state.offers.values()]));
  app.get('/v1/accounts', (c) => c.json(page(state.accounts.values(), new URL(c.req.url).searchParams)));
  app.get('/v1/prop/orders', (c) => c.json(page(state.orders.values(), new URL(c.req.url).searchParams)));
  app.get('/v1/prop/trading-accounts', (c) =>
    c.json(page(state.propAccounts.values(), new URL(c.req.url).searchParams)),
  );
  app.get('/v1/withdrawals', (c) =>
    c.json(page(state.withdrawals.values(), new URL(c.req.url).searchParams)),
  );
  app.get('/v1/prop/trades', (c) => c.json(page(state.trades.values(), new URL(c.req.url).searchParams)));
  // Promo codes (MTR-6): we create and update them; a code is unique, case ignored
  const findCode = (code: string) =>
    [...state.discountCodes.values()].find((d) => d.code.toLowerCase() === code.toLowerCase());
  const codeBody = (b: Partial<MtDiscountCode>): string | null => {
    if (typeof b.code !== 'string' || !/^[A-Za-z0-9_-]{2,40}$/.test(b.code)) return 'code is invalid';
    if (b.type !== 'PERCENTAGE' && b.type !== 'AMOUNT') return 'type must be PERCENTAGE or AMOUNT';
    if (typeof b.value !== 'number' || b.value <= 0 || (b.type === 'PERCENTAGE' && b.value > 100))
      return 'value is invalid';
    return null;
  };
  app.get('/v1/prop/discount-codes', (c) => c.json([...state.discountCodes.values()]));
  app.post('/v1/prop/discount-codes', async (c) => {
    const b = await c.req.json<Partial<MtDiscountCode>>();
    const invalid = codeBody(b);
    if (invalid) return bad(invalid);
    if (findCode(b.code as string)) return c.json({ error: 'code already exists' }, 409);
    const d = {
      uuid: randomUUID(),
      code: b.code as string,
      type: b.type as MtDiscountCode['type'],
      value: b.value as number,
      currency: b.currency ?? 'USD',
      usageLimit: b.usageLimit ?? null,
      validFrom: b.validFrom ?? null,
      validTo: b.validTo ?? null,
      active: b.active ?? true,
      partnerRef: b.partnerRef ?? null,
      updated: now().toISOString(),
    };
    state.discountCodes.set(d.uuid, d);
    return c.json(d, 201);
  });
  app.put('/v1/prop/discount-codes/:uuid', async (c) => {
    const d = state.discountCodes.get(c.req.param('uuid'));
    if (!d) return bad('unknown discount code', 404);
    const b = await c.req.json<Partial<MtDiscountCode>>();
    const invalid = codeBody({ ...d, ...b });
    if (invalid) return bad(invalid);
    const other = b.code ? findCode(b.code) : undefined;
    if (other && other.uuid !== d.uuid) return c.json({ error: 'code already exists' }, 409);
    Object.assign(d, b, { uuid: d.uuid, updated: now().toISOString() });
    return c.json(d);
  });

  // ── Control ──
  app.post('/_sim/reset', (c) => {
    reset();
    return c.json({ ok: true });
  });
  app.get('/_sim/state', (c) =>
    c.json({
      accounts: state.accounts.size,
      orders: state.orders.size,
      tradingAccounts: state.propAccounts.size,
      withdrawals: state.withdrawals.size,
      trades: state.trades.size,
      discountCodes: state.discountCodes.size,
      queued: state.queue.length,
      webhookUrl: state.webhookUrl,
      webhookMode: state.webhookMode,
      duplicate: state.duplicate,
      faults: state.faults,
    }),
  );
  app.post('/_sim/config', async (c) => {
    const b = await c.req.json<{
      webhookUrl?: string | null;
      webhookSecret?: string | null;
      webhookMode?: 'immediate' | 'queue';
      duplicate?: boolean;
    }>();
    if (b.webhookUrl !== undefined) state.webhookUrl = b.webhookUrl;
    if (b.webhookSecret !== undefined) state.webhookSecret = b.webhookSecret;
    if (b.webhookMode) state.webhookMode = b.webhookMode;
    if (b.duplicate !== undefined) state.duplicate = b.duplicate;
    return c.json({ ok: true });
  });
  app.post('/_sim/faults', async (c) => {
    const b = await c.req.json<{ latencyMs?: number; failNext?: { status: number; count?: number } }>();
    if (b.latencyMs !== undefined) state.faults.latencyMs = Math.max(0, Math.min(30_000, b.latencyMs));
    if (b.failNext)
      for (let i = 0; i < (b.failNext.count ?? 1); i++) state.faults.failNext.push(b.failNext.status);
    return c.json(state.faults);
  });
  app.get('/_sim/webhooks', (c) =>
    c.json({ queued: state.queue.length, deliveries: state.deliveries.slice(-100) }),
  );
  app.post('/_sim/webhooks/flush', async (c) => {
    const b = await c.req.json<{ shuffle?: boolean }>().catch(() => ({ shuffle: false }));
    const batch = state.queue.splice(0);
    if (b.shuffle) {
      for (let i = batch.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [batch[i], batch[j]] = [batch[j], batch[i]];
      }
    }
    const results = [];
    for (const m of batch) results.push(await deliver(m));
    return c.json({ sent: results.length, failed: results.filter((r) => r.error).length, results });
  });

  // ── A partner's tracker, for postbacks ──
  app.on(['GET', 'POST'], '/_sim/postback-receiver', async (c) => {
    const status = state.postbackFailNext.shift() ?? 200;
    state.postbacks.push({
      at: now().toISOString(),
      method: c.req.method,
      url: c.req.url,
      event: c.req.header('x-fb-event') ?? null,
      delivery: c.req.header('x-fb-delivery') ?? null,
      signature: c.req.header('x-fb-signature') ?? null,
      test: c.req.header('x-fb-test') === '1',
      body: c.req.method === 'POST' ? (await c.req.text()).slice(0, 4000) : null,
      answered: status,
    });
    state.postbacks = state.postbacks.slice(-200);
    return c.text(status === 200 ? 'OK' : `simulated ${status}`, status as 200);
  });
  app.get('/_sim/postback-receiver/log', (c) => c.json([...state.postbacks].reverse().slice(0, 100)));
  app.post('/_sim/postback-receiver/fail', async (c) => {
    const b = await c.req
      .json<{ status?: number; count?: number }>()
      .catch(() => ({}) as { status?: number });
    const status = Number(b.status ?? 500);
    if (!Number.isInteger(status) || status < 200 || status > 599)
      return c.json({ error: 'status 200-599' }, 400);
    for (let i = 0; i < Math.min(50, (b as { count?: number }).count ?? 1); i++)
      state.postbackFailNext.push(status);
    return c.json({ failNext: state.postbackFailNext });
  });
  app.post('/_sim/postback-receiver/clear', (c) => {
    state.postbacks = [];
    state.postbackFailNext = [];
    return c.json({ ok: true });
  });

  app.post('/_sim/accounts', async (c) => {
    const b = await c.req.json<{ email?: string; country?: string; source?: string; created?: string }>();
    if (!b.email) return bad('email is required');
    const a = createAccount({ email: b.email, country: b.country, source: b.source, created: b.created });
    await emit('ACCOUNT', 'CREATED', a);
    return c.json(a, 201);
  });

  async function placeOrder(b: {
    accountUuid?: string;
    offerUuid?: string;
    discountCode?: string | null;
    created?: string;
    paymentMethod?: string;
  }) {
    const account = b.accountUuid && state.accounts.get(b.accountUuid);
    const offer = b.offerUuid && state.offers.get(b.offerUuid);
    if (!account) return { error: 'unknown accountUuid' };
    if (!offer) return { error: 'unknown offerUuid' };
    const at = iso(b.created);
    // A code we were sent gives its own discount while it is active and valid; any other code 10%
    const known = b.discountCode ? findCode(b.discountCode) : undefined;
    const usable =
      known &&
      known.active &&
      (!known.validFrom || known.validFrom <= at) &&
      (!known.validTo || known.validTo >= at);
    if (known && !usable) return { error: 'the discount code is not valid' };
    const discount = !b.discountCode
      ? 0
      : known
        ? known.type === 'PERCENTAGE'
          ? Math.round(offer.price * known.value) / 100
          : Math.min(offer.price, known.value)
        : Math.round(offer.price * 10) / 100;
    const order: MtOrder = {
      uuid: randomUUID(),
      accountUuid: account.uuid,
      offerUuid: offer.uuid,
      type: offer.type,
      status: 'PAID',
      amount: Math.round((offer.price - discount) * 100) / 100,
      discountAmount: discount,
      taxAmount: 0,
      currency: offer.currency,
      discountCode: b.discountCode || null,
      paymentMethod: b.paymentMethod ?? 'card',
      created: at,
      updated: at,
      refunds: [],
    };
    state.orders.set(order.uuid, order);
    await emit('PROP_ORDER', 'CREATED', order);
    if (offer.type === 'CHALLENGE') {
      const stage = openStage(order, 'PHASE_1', at);
      await emit('PROP_ACCOUNT', 'CREATED', stage);
    }
    return { order };
  }

  app.post('/_sim/orders', async (c) => {
    const r = await placeOrder(await c.req.json());
    return 'error' in r ? bad(r.error as string) : c.json(r.order, 201);
  });
  app.post('/_sim/orders/:uuid/refund', async (c) => {
    const order = state.orders.get(c.req.param('uuid'));
    if (!order) return bad('unknown order', 404);
    const b = await c.req
      .json<{ amount?: number; chargeback?: boolean; created?: string }>()
      .catch(() => ({}) as Record<string, never>);
    const refunded = order.refunds.reduce((s, r) => s + r.amount, 0);
    const amount = Math.min(b.amount ?? order.amount - refunded, order.amount - refunded);
    if (amount <= 0) return bad('nothing left to refund');
    const at = iso(b.created);
    order.refunds.push({ uuid: randomUUID(), amount, chargeback: !!b.chargeback, created: at });
    order.status = b.chargeback
      ? 'CHARGEBACK'
      : refunded + amount >= order.amount
        ? 'REFUNDED'
        : 'PARTIALLY_REFUNDED';
    order.updated = at;
    await emit('PROP_ORDER', 'UPDATED', order);
    return c.json(order);
  });
  app.post('/_sim/trading-accounts/:uuid/status', async (c) => {
    const p = state.propAccounts.get(c.req.param('uuid'));
    if (!p) return bad('unknown trading account', 404);
    const b = await c.req.json<{ status: 'PASSED' | 'FAILED' | 'CLOSED'; at?: string }>();
    if (!['PASSED', 'FAILED', 'CLOSED'].includes(b.status))
      return bad('status must be PASSED, FAILED or CLOSED');
    const at = iso(b.at);
    Object.assign(p, { status: b.status, statusChanged: at, updated: at });
    await emit('PROP_ACCOUNT', 'UPDATED', p);
    let next: MtPropAccount | null = null;
    if (b.status === 'PASSED') {
      const offer = state.offers.get(p.offerUuid);
      const order = state.orders.get(p.orderUuid);
      const phase =
        p.phase === 'PHASE_1' && offer?.phases === 2 ? 'PHASE_2' : p.phase === 'FUNDED' ? null : 'FUNDED';
      if (order && phase) {
        next = openStage(order, phase, at);
        await emit('PROP_ACCOUNT', 'CREATED', next);
      }
    }
    return c.json({ account: p, next });
  });
  // Closed trades on a trading account (MTR-4): one, or `count` random ones
  app.post('/_sim/trades', async (c) => {
    const b = await c.req.json<{
      tradingAccountUuid?: string;
      symbol?: string;
      side?: 'BUY' | 'SELL';
      volume?: number;
      profit?: number;
      commission?: number;
      spreadCost?: number;
      durationSeconds?: number;
      closed?: string;
      count?: number;
    }>();
    const p = b.tradingAccountUuid ? state.propAccounts.get(b.tradingAccountUuid) : undefined;
    if (!p) return bad('unknown tradingAccountUuid');
    const offer = state.offers.get(p.offerUuid);
    const symbols = [
      { symbol: 'EURUSD', contractSize: 100_000, price: 1.08 },
      { symbol: 'XAUUSD', contractSize: 100, price: 2350 },
      { symbol: 'US30', contractSize: 1, price: 39_000 },
    ];
    const count = Math.max(1, Math.min(200, b.count ?? 1));
    const made: MtTrade[] = [];
    for (let i = 0; i < count; i++) {
      const s = symbols.find((x) => x.symbol === b.symbol) ?? symbols[i % symbols.length];
      const closeTime = iso(b.closed);
      const volume = b.volume ?? Math.round((0.1 + ((i * 37) % 20) / 10) * 100) / 100;
      const t = {
        uuid: randomUUID(),
        accountUuid: p.accountUuid,
        tradingAccountUuid: p.uuid,
        symbol: s.symbol,
        side: b.side ?? (i % 2 ? 'SELL' : 'BUY'),
        volume,
        openPrice: s.price,
        closePrice: s.price,
        contractSize: s.contractSize,
        profit: b.profit ?? Math.round(((i % 3) - 1) * volume * 4_000) / 100,
        // A $3.50 per lot fee and a 1-pip-like spread cost, unless the test says otherwise
        commission: b.commission ?? -Math.round(volume * 350) / 100,
        spreadCost: b.spreadCost ?? Math.round(volume * 1_000) / 100,
        currency: offer?.currency ?? 'USD',
        openTime: new Date(Date.parse(closeTime) - (b.durationSeconds ?? 3_600) * 1000).toISOString(),
        closeTime,
        updated: closeTime,
      } satisfies MtTrade & { updated: string };
      state.trades.set(t.uuid, t);
      made.push(t);
    }
    return c.json(made, 201);
  });
  app.post('/_sim/withdrawals', async (c) => {
    const b = await c.req.json<{ tradingAccountUuid?: string; amount?: number; created?: string }>();
    const p = b.tradingAccountUuid ? state.propAccounts.get(b.tradingAccountUuid) : undefined;
    if (p?.phase !== 'FUNDED') return bad('tradingAccountUuid must be a funded account');
    if (!b.amount || b.amount <= 0) return bad('amount must be more than 0');
    const at = iso(b.created);
    const offer = state.offers.get(p.offerUuid);
    const w: MtWithdrawal = {
      uuid: randomUUID(),
      accountUuid: p.accountUuid,
      tradingAccountUuid: p.uuid,
      amount: b.amount,
      currency: offer?.currency ?? 'USD',
      status: 'PAID',
      created: at,
      updated: at,
    };
    state.withdrawals.set(w.uuid, w);
    await emit('WITHDRAWAL', 'CREATED', w);
    return c.json(w, 201);
  });

  // ── Trader pages: registration keeps the query string in leadDetails.source ──
  const page$ = (title: string, body: ReturnType<typeof html>) => html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title} · Match-Trader simulator</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}label{display:block;margin:.75rem 0 .25rem}
input,select,button{font:inherit;padding:.5rem;width:100%;box-sizing:border-box}button{margin-top:1rem;cursor:pointer}
.note{color:#666;font-size:.85rem}</style></head>
<body><p class="note">Match-Trader simulator: development only</p><h1>${title}</h1>${body}</body></html>`;

  app.get('/register', (c) => {
    const query = new URL(c.req.url).search.slice(1);
    return c.html(
      page$(
        'Create your account',
        html`<form method="post" action="/register">
  <input type="hidden" name="source" value="${query}">
  <label for="email">Email</label><input id="email" name="email" type="email" required>
  <label for="country">Country</label><input id="country" name="country" value="GB" maxlength="2">
  <button type="submit">Register</button>
</form>`,
      ),
    );
  });
  app.post('/register', async (c) => {
    const f = await c.req.parseBody();
    const email = String(f.email ?? '').trim();
    if (!email.includes('@'))
      return c.html(page$('Create your account', html`<p role="alert">Enter an email.</p>`), 400);
    const a = createAccount({
      email,
      country: String(f.country || 'GB').toUpperCase(),
      source: String(f.source ?? '') || null,
    });
    await emit('ACCOUNT', 'CREATED', a);
    return c.redirect(`/checkout?account=${encodeURIComponent(a.uuid)}`, 303);
  });
  app.get('/checkout', (c) => {
    const account = c.req.query('account') ?? '';
    if (!state.accounts.has(account))
      return c.html(page$('Checkout', html`<p role="alert">Unknown account.</p>`), 404);
    const options = [...state.offers.values()]
      .filter((o) => o.active && o.type === 'CHALLENGE')
      .map((o) => html`<option value="${o.uuid}">${o.name}: ${o.price} ${o.currency}</option>`);
    return c.html(
      page$(
        'Buy a challenge',
        html`<p data-testid="account-id">Account ${account}</p>
<form method="post" action="/checkout">
  <input type="hidden" name="account" value="${account}">
  <label for="offer">Challenge</label><select id="offer" name="offer">${options}</select>
  <label for="code">Discount code</label><input id="code" name="code">
  <button type="submit">Pay</button>
</form>`,
      ),
    );
  });
  app.post('/checkout', async (c) => {
    const f = await c.req.parseBody();
    const r = await placeOrder({
      accountUuid: String(f.account ?? ''),
      offerUuid: String(f.offer ?? ''),
      discountCode: String(f.code ?? '').trim() || null,
    });
    if ('error' in r) return c.html(page$('Checkout', html`<p role="alert">${r.error}</p>`), 400);
    const o = r.order as MtOrder;
    return c.html(
      page$(
        'Thank you',
        html`<p>Order <span data-testid="order-id">${o.uuid}</span>: ${o.amount} ${o.currency} paid.</p>`,
      ),
    );
  });

  app.get('/health', (c) => c.json({ ok: true }));
  return { app, state, reset };
}
