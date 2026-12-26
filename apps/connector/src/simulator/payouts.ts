/**
 * Payout provider simulator (SPEC FIN-9). The payout providers are built and tried against this
 * before any sandbox: it answers the requests @fb/payouts makes, with the shapes those providers
 * document, and keeps every transfer so tests can look at it.
 *
 * DEVELOPMENT AND TESTS ONLY: the /_sim control endpoints have no authentication. Served by the
 * Match-Trader simulator under /payouts:
 *
 *   /payouts/paypal        POST /v1/oauth2/token, POST /v1/payments/payouts, GET .../{batch}
 *   /payouts/wise          GET /v1/profiles/{id}, POST /v3/profiles/{id}/quotes, POST /v1/accounts,
 *                          POST /v1/transfers, POST /v3/profiles/{id}/transfers/{t}/payments,
 *                          GET /v1/transfers/{t}
 *   /payouts/nowpayments   POST /v1/auth, GET /v1/balance, POST /v1/payout,
 *                          POST /v1/payout/{batch}/verify, GET /v1/payout/{batch}
 *   /payouts/_sim          GET state, POST mode {provider, outcome, sendError, balanceCents},
 *                          POST reset, POST nowpayments/{batch}/verify (verified in NOWPayments)
 *
 * A transfer is pending when sent and takes the provider's outcome ("paid" by default) the first
 * time its status is asked for. The same idempotency key (PayPal's sender_batch_id, Wise's
 * customerTransactionId) returns the transfer already made, as the providers do.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { Hono } from 'hono';

export type SimProvider = 'paypal' | 'wise' | 'nowpayments';
export type SimOutcome = 'paid' | 'failed' | 'pending' | 'unclaimed';

export interface SimTransfer {
  provider: SimProvider;
  ref: string;
  key: string | null;
  amount: string;
  currency: string;
  to: string;
  status: string;
  checks: number;
  verified: boolean;
  createdAt: string;
}

export interface PayoutSimulatorOptions {
  paypal?: { clientId: string; clientSecret: string };
  wise?: { apiToken: string; profileId: string };
  nowpayments?: { apiKey: string; email: string; password: string; twoFactorSecret: string };
}

/** Test values for the simulator only; never real credentials. */
export const SIM_PAYOUT_CREDENTIALS = {
  paypal: { clientId: 'sim-paypal-client', clientSecret: 'sim-paypal-secret' },
  wise: { apiToken: 'sim-wise-token', profileId: '1001' },
  nowpayments: {
    apiKey: 'sim-np-key',
    email: 'payouts@simulator.test',
    password: 'sim-np-password',
    twoFactorSecret: 'JBSWY3DPEHPK3PXP',
  },
} as const;

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function totp(secret: string, at: number): string {
  let bits = '';
  for (const c of secret.toUpperCase()) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = (h[h.length - 1] as number) & 0x0f;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export function createPayoutSimulator(opts: PayoutSimulatorOptions = {}) {
  const creds = {
    paypal: opts.paypal ?? SIM_PAYOUT_CREDENTIALS.paypal,
    wise: opts.wise ?? SIM_PAYOUT_CREDENTIALS.wise,
    nowpayments: opts.nowpayments ?? SIM_PAYOUT_CREDENTIALS.nowpayments,
  };
  const state = {
    transfers: new Map<string, SimTransfer>(),
    mode: {
      paypal: { outcome: 'paid' as SimOutcome, sendError: null as number | null },
      wise: { outcome: 'paid' as SimOutcome, sendError: null as number | null, balanceCents: 10_000_000 },
      nowpayments: { outcome: 'paid' as SimOutcome, sendError: null as number | null },
    },
    tokens: new Set<string>(),
    wiseQuotes: new Map<string, { currency: string; amount: number }>(),
    wiseAccounts: new Map<number, { holder: string; to: string; currency: string }>(),
  };
  const reset = () => {
    state.transfers.clear();
    state.tokens.clear();
    state.wiseQuotes.clear();
    state.wiseAccounts.clear();
    state.mode.paypal = { outcome: 'paid', sendError: null };
    state.mode.wise = { outcome: 'paid', sendError: null, balanceCents: 10_000_000 };
    state.mode.nowpayments = { outcome: 'paid', sendError: null };
  };
  const findByKey = (provider: SimProvider, key: string) =>
    [...state.transfers.values()].find((t) => t.provider === provider && t.key === key);
  /** The first status check after sending settles a pending transfer to the provider's outcome */
  const settle = (t: SimTransfer, final: Record<SimOutcome, string>) => {
    t.checks += 1;
    const outcome = state.mode[t.provider].outcome;
    if (t.checks >= 1 && t.verified && outcome !== 'pending') t.status = final[outcome];
    return t;
  };
  /** A one-off send error set by a test (500, 429, 400), cleared once used */
  const sendError = (provider: SimProvider) => {
    const e = state.mode[provider].sendError;
    state.mode[provider].sendError = null;
    return e;
  };

  const app = new Hono();

  // ── PayPal ──
  const pp = new Hono();
  pp.post('/v1/oauth2/token', async (c) => {
    const basic = c.req.header('authorization')?.replace(/^Basic /, '') ?? '';
    const [id, secret] = Buffer.from(basic, 'base64').toString().split(':');
    if (id !== creds.paypal.clientId || secret !== creds.paypal.clientSecret)
      return c.json({ error: 'invalid_client', error_description: 'Client Authentication failed' }, 401);
    const token = `pp-${randomUUID()}`;
    state.tokens.add(token);
    return c.json({ access_token: token, token_type: 'Bearer', expires_in: 32400 });
  });
  pp.use('/v1/payments/*', async (c, next) => {
    if (!state.tokens.has(c.req.header('authorization')?.replace(/^Bearer /, '') ?? ''))
      return c.json({ name: 'AUTHENTICATION_FAILURE', message: 'Authentication failed' }, 401);
    await next();
  });
  const ppBody = (t: SimTransfer) => ({
    batch_header: {
      payout_batch_id: t.ref,
      batch_status: t.status === 'PENDING' || t.status === 'UNCLAIMED' ? 'PROCESSING' : 'SUCCESS',
      sender_batch_header: { sender_batch_id: t.key },
    },
    items: [
      {
        payout_item_id: `${t.ref}-1`,
        transaction_id: t.status === 'SUCCESS' ? `PPTX${t.ref.slice(-8)}` : undefined,
        transaction_status: t.status,
        payout_item: { amount: { value: t.amount, currency: t.currency }, receiver: t.to },
        ...(t.status === 'FAILED' && {
          errors: { name: 'RECEIVER_UNREGISTERED', message: 'Receiver is unregistered' },
        }),
      },
    ],
  });
  pp.post('/v1/payments/payouts', async (c) => {
    const err = sendError('paypal');
    if (err) return c.json({ name: 'INTERNAL_SERVICE_ERROR', message: 'simulated error' }, err as 500);
    const b = (await c.req.json()) as {
      sender_batch_header?: { sender_batch_id?: string };
      items?: { amount?: { value?: string; currency?: string }; receiver?: string }[];
    };
    const key = b.sender_batch_header?.sender_batch_id ?? null;
    const item = b.items?.[0];
    if (!key || !item?.receiver || !item.amount?.value || !item.amount.currency)
      return c.json({ name: 'VALIDATION_ERROR', message: 'Invalid request' }, 400);
    const existing = findByKey('paypal', key);
    if (existing) return c.json(ppBody(existing), 201);
    const t: SimTransfer = {
      provider: 'paypal',
      ref: `PPB${randomUUID().replace(/-/g, '').slice(0, 13).toUpperCase()}`,
      key,
      amount: item.amount.value,
      currency: item.amount.currency,
      to: item.receiver,
      status: 'PENDING',
      checks: 0,
      verified: true,
      createdAt: new Date().toISOString(),
    };
    state.transfers.set(t.ref, t);
    return c.json(ppBody(t), 201);
  });
  pp.get('/v1/payments/payouts/:id', (c) => {
    const t = state.transfers.get(c.req.param('id'));
    if (!t || t.provider !== 'paypal')
      return c.json({ name: 'RESOURCE_NOT_FOUND', message: 'Not found' }, 404);
    settle(t, { paid: 'SUCCESS', failed: 'FAILED', unclaimed: 'UNCLAIMED', pending: 'PENDING' });
    return c.json(ppBody(t));
  });
  app.route('/paypal', pp);

  // ── Wise ──
  const wi = new Hono();
  wi.use('*', async (c, next) => {
    if (c.req.header('authorization') !== `Bearer ${creds.wise.apiToken}`)
      return c.json({ error: 'unauthorized', error_description: 'Invalid token' }, 401);
    await next();
  });
  wi.get('/v1/profiles/:id', (c) =>
    c.req.param('id') === creds.wise.profileId
      ? c.json({ id: Number(creds.wise.profileId), type: 'business', details: { name: 'Simulator Ltd' } })
      : c.json({ errors: [{ message: 'Profile not found' }] }, 404),
  );
  wi.post('/v3/profiles/:id/quotes', async (c) => {
    const err = sendError('wise');
    if (err) return c.json({ errors: [{ message: 'simulated error' }] }, err as 500);
    const b = (await c.req.json()) as { targetCurrency?: string; targetAmount?: number };
    if (!b.targetCurrency || !b.targetAmount) return c.json({ errors: [{ message: 'Invalid quote' }] }, 400);
    const id = randomUUID();
    state.wiseQuotes.set(id, { currency: b.targetCurrency, amount: b.targetAmount });
    return c.json({ id, targetAmount: b.targetAmount, targetCurrency: b.targetCurrency });
  });
  wi.post('/v1/accounts', async (c) => {
    const b = (await c.req.json()) as {
      accountHolderName?: string;
      currency?: string;
      details?: { email?: string; iban?: string };
    };
    const to = b.details?.email ?? b.details?.iban;
    if (!b.accountHolderName || !to || !b.currency)
      return c.json({ errors: [{ message: 'Invalid recipient' }] }, 400);
    const id = 40_000_000 + state.wiseAccounts.size + 1;
    state.wiseAccounts.set(id, { holder: b.accountHolderName, to, currency: b.currency });
    return c.json({ id, accountHolderName: b.accountHolderName, currency: b.currency });
  });
  const wiBody = (t: SimTransfer) => ({ id: Number(t.ref), status: t.status, customerTransactionId: t.key });
  wi.post('/v1/transfers', async (c) => {
    const b = (await c.req.json()) as {
      targetAccount?: number;
      quoteUuid?: string;
      customerTransactionId?: string;
    };
    const quote = state.wiseQuotes.get(b.quoteUuid ?? '');
    const account = state.wiseAccounts.get(b.targetAccount ?? 0);
    if (!quote || !account || !b.customerTransactionId)
      return c.json({ errors: [{ message: 'Invalid transfer' }] }, 400);
    const existing = findByKey('wise', b.customerTransactionId);
    if (existing) return c.json(wiBody(existing));
    const t: SimTransfer = {
      provider: 'wise',
      ref: String(50_000_000 + state.transfers.size + 1),
      key: b.customerTransactionId,
      amount: String(quote.amount),
      currency: quote.currency,
      to: `${account.holder} <${account.to}>`,
      status: 'incoming_payment_waiting',
      checks: 0,
      verified: false,
      createdAt: new Date().toISOString(),
    };
    state.transfers.set(t.ref, t);
    return c.json(wiBody(t));
  });
  wi.post('/v3/profiles/:id/transfers/:t/payments', (c) => {
    const t = state.transfers.get(c.req.param('t'));
    if (!t || t.provider !== 'wise') return c.json({ errors: [{ message: 'Transfer not found' }] }, 404);
    if (t.verified) return c.json({ type: 'BALANCE', status: 'COMPLETED', errorCode: null });
    const cents = Math.round(Number(t.amount) * 100);
    if (cents > state.mode.wise.balanceCents)
      return c.json({ type: 'BALANCE', status: 'REJECTED', errorCode: 'balance.payment-option-unavailable' });
    state.mode.wise.balanceCents -= cents;
    t.verified = true;
    t.status = 'processing';
    return c.json({ type: 'BALANCE', status: 'COMPLETED', errorCode: null });
  });
  wi.get('/v1/transfers/:t', (c) => {
    const t = state.transfers.get(c.req.param('t'));
    if (!t || t.provider !== 'wise') return c.json({ errors: [{ message: 'Transfer not found' }] }, 404);
    settle(t, {
      paid: 'outgoing_payment_sent',
      failed: 'bounced_back',
      unclaimed: 'processing',
      pending: 'processing',
    });
    return c.json(wiBody(t));
  });
  app.route('/wise', wi);

  // ── NOWPayments ──
  const np = new Hono();
  np.post('/v1/auth', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { email?: string; password?: string };
    if (b.email !== creds.nowpayments.email || b.password !== creds.nowpayments.password)
      return c.json({ statusCode: 401, message: 'Invalid email or password' }, 401);
    const token = `np-${randomUUID()}`;
    state.tokens.add(token);
    return c.json({ token });
  });
  np.use('/v1/*', async (c, next) => {
    if (c.req.path.endsWith('/v1/auth')) return next();
    if (c.req.header('x-api-key') !== creds.nowpayments.apiKey)
      return c.json({ statusCode: 403, message: 'Invalid api key' }, 403);
    await next();
  });
  np.get('/v1/balance', (c) =>
    c.json({ usdttrc20: { amount: 25000, pendingAmount: 0 }, btc: { amount: 1.5, pendingAmount: 0 } }),
  );
  const npBody = (t: SimTransfer) => ({
    id: t.ref,
    withdrawals: [
      {
        id: `${t.ref}-1`,
        address: t.to,
        currency: t.currency,
        amount: t.amount,
        status: t.status,
        hash: t.status === 'FINISHED' ? `0x${t.ref.padStart(64, 'a').slice(-64)}` : null,
        error: t.status === 'FAILED' ? 'Address is not valid for this network' : null,
        unique_external_id: t.key,
      },
    ],
  });
  np.post('/v1/payout', async (c) => {
    if (!state.tokens.has(c.req.header('authorization')?.replace(/^Bearer /, '') ?? ''))
      return c.json({ statusCode: 401, message: 'Authorization required' }, 401);
    const err = sendError('nowpayments');
    if (err) return c.json({ statusCode: err, message: 'simulated error' }, err as 500);
    const b = (await c.req.json()) as {
      withdrawals?: { address?: string; currency?: string; amount?: number; unique_external_id?: string }[];
    };
    const w = b.withdrawals?.[0];
    if (!w?.address || !w.currency || !w.amount)
      return c.json({ statusCode: 400, message: 'Invalid payout' }, 400);
    // NOWPayments does not refuse a repeated external id: a second request pays again
    const t: SimTransfer = {
      provider: 'nowpayments',
      ref: String(5_000_000_000 + state.transfers.size + 1),
      key: w.unique_external_id ?? null,
      amount: String(w.amount),
      currency: w.currency,
      to: w.address,
      status: 'WAITING',
      checks: 0,
      verified: false,
      createdAt: new Date().toISOString(),
    };
    state.transfers.set(t.ref, t);
    return c.json(npBody(t));
  });
  np.post('/v1/payout/:id/verify', async (c) => {
    if (!state.tokens.has(c.req.header('authorization')?.replace(/^Bearer /, '') ?? ''))
      return c.json({ statusCode: 401, message: 'Authorization required' }, 401);
    const t = state.transfers.get(c.req.param('id'));
    if (!t || t.provider !== 'nowpayments')
      return c.json({ statusCode: 404, message: 'Payout not found' }, 404);
    const b = (await c.req.json().catch(() => ({}))) as { verification_code?: string };
    const now = Date.now();
    const ok = [-1, 0, 1].some(
      (d) => totp(creds.nowpayments.twoFactorSecret, now + d * 30_000) === b.verification_code,
    );
    if (!ok) return c.json({ statusCode: 400, message: 'Invalid verification code' }, 400);
    t.verified = true;
    t.status = 'SENDING';
    return c.text('OK');
  });
  np.get('/v1/payout/:id', (c) => {
    const t = state.transfers.get(c.req.param('id'));
    if (!t || t.provider !== 'nowpayments')
      return c.json({ statusCode: 404, message: 'Payout not found' }, 404);
    settle(t, { paid: 'FINISHED', failed: 'FAILED', unclaimed: 'SENDING', pending: 'SENDING' });
    return c.json(npBody(t).withdrawals);
  });
  app.route('/nowpayments', np);

  // ── Control ──
  app.get('/_sim/state', (c) => c.json({ mode: state.mode, transfers: [...state.transfers.values()] }));
  app.post('/_sim/reset', (c) => {
    reset();
    return c.json({ ok: true });
  });
  app.post('/_sim/mode', async (c) => {
    const b = (await c.req.json()) as {
      provider?: SimProvider;
      outcome?: SimOutcome;
      sendError?: number | null;
      balanceCents?: number;
    };
    if (!b.provider || !(b.provider in state.mode)) return c.json({ error: 'provider?' }, 400);
    const m = state.mode[b.provider] as {
      outcome: SimOutcome;
      sendError: number | null;
      balanceCents?: number;
    };
    if (b.outcome) m.outcome = b.outcome;
    if (b.sendError !== undefined) m.sendError = b.sendError;
    if (b.balanceCents !== undefined && b.provider === 'wise') m.balanceCents = b.balanceCents;
    return c.json(state.mode[b.provider]);
  });
  // Someone verified the payout with the 2FA code inside NOWPayments
  app.post('/_sim/nowpayments/:id/verify', (c) => {
    const t = state.transfers.get(c.req.param('id'));
    if (!t) return c.json({ error: 'not found' }, 404);
    t.verified = true;
    t.status = 'SENDING';
    return c.json(t);
  });

  return { app, state, reset };
}
