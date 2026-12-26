/**
 * Stripe simulator (SPEC EVT-8): sends the webhooks Stripe would, signed the way its docs say,
 * with the fields we use. We never call Stripe, so it has no API; a small page stands in for the
 * website's own checkout, which sets the metadata and sends the buyer to Stripe to pay.
 *
 * DEVELOPMENT AND TESTS ONLY: the /_sim control endpoints have no authentication. Served by the
 * Match-Trader simulator under /stripe:
 *
 *   /stripe/checkout   GET a payment page (?trader_id=&click_id=&referral_code=), POST pays
 *   /stripe/_sim       POST config {webhookUrl, webhookSecret, livemode}, GET state, POST reset,
 *                      POST sessions {trader_id, amount, currency, metadata, paid, mode, object},
 *                      POST sessions/:id/paid (a bank payment arrives), POST refunds
 *                      {payment_intent, amount, status}, POST refunds/:id {status},
 *                      POST disputes {payment_intent}, POST disputes/:id/won
 */
import { randomUUID } from 'node:crypto';
import { signStripeWebhook } from '@fb/platforms';
import { Hono } from 'hono';
import { html } from 'hono/html';

/** A test value for the simulator only; never a real secret. */
export const SIM_STRIPE_WEBHOOK_SECRET = 'whsec_simulator';

const PRODUCTS = [
  { id: 'challenge-10k', name: '10K Two-Step', cents: 9_900 },
  { id: 'challenge-50k', name: '50K Two-Step', cents: 29_900 },
  { id: 'challenge-100k', name: '100K One-Step', cents: 49_900 },
];

type Obj = Record<string, unknown> & { id: string };

export function createStripeSimulator(opts: { fetch?: typeof fetch; now?: () => Date } = {}) {
  const now = opts.now ?? (() => new Date());
  const send = opts.fetch ?? fetch;
  const state = {
    webhookUrl: null as string | null,
    webhookSecret: SIM_STRIPE_WEBHOOK_SECRET,
    livemode: false,
    sessions: new Map<string, Obj>(),
    refunds: new Map<string, Obj>(),
    disputes: new Map<string, Obj>(),
    deliveries: [] as { type: string; status: number | null; body: string }[],
  };
  const id = (prefix: string) => `${prefix}_sim_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const seconds = () => Math.floor(now().getTime() / 1000);

  async function emit(type: string, object: Obj) {
    const body = JSON.stringify({
      id: id('evt'),
      object: 'event',
      api_version: '2026-11-18.endive',
      created: seconds(),
      livemode: state.livemode,
      type,
      data: { object },
    });
    const d = { type, status: null as number | null, body: 'no webhook URL' };
    if (state.webhookUrl) {
      try {
        const res = await send(state.webhookUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'stripe-signature': signStripeWebhook(body, state.webhookSecret, now()),
          },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        d.status = res.status;
        d.body = (await res.text()).slice(0, 1000);
      } catch (e) {
        d.body = e instanceof Error ? e.message : String(e);
      }
    }
    state.deliveries = [...state.deliveries.slice(-99), d];
    return d;
  }

  function session(b: {
    trader_id?: string;
    client_reference_id?: string;
    amount?: number;
    discount?: number;
    tax?: number;
    currency?: string;
    email?: string;
    country?: string;
    metadata?: Record<string, string>;
    paid?: boolean;
    mode?: string;
  }): Obj {
    const s: Obj = {
      id: id('cs_test'),
      object: 'checkout.session',
      mode: b.mode ?? 'payment',
      status: 'complete',
      payment_status: b.amount === 0 ? 'no_payment_required' : b.paid === false ? 'unpaid' : 'paid',
      amount_subtotal: (b.amount ?? 9_900) + (b.discount ?? 0) - (b.tax ?? 0),
      amount_total: b.amount ?? 9_900,
      total_details: { amount_discount: b.discount ?? 0, amount_shipping: 0, amount_tax: b.tax ?? 0 },
      currency: (b.currency ?? 'usd').toLowerCase(),
      client_reference_id: b.client_reference_id ?? null,
      customer: null,
      customer_details: {
        email: b.email ?? 'sim.trader@example.com',
        name: 'Sim Trader',
        address: { country: b.country ?? 'GB', line1: '1 Test Street', city: 'London' },
      },
      discounts: [],
      payment_intent: b.amount === 0 ? null : id('pi'),
      payment_link: null,
      payment_method_types: ['card'],
      metadata: { ...(b.trader_id && { trader_id: b.trader_id }), ...b.metadata },
      created: seconds(),
      livemode: state.livemode,
    };
    state.sessions.set(s.id, s);
    return s;
  }
  const byIntent = (pi: unknown) => [...state.sessions.values()].find((s) => s.payment_intent === pi);

  const app = new Hono();
  const bad = (error: string, status: 400 | 404 = 400) =>
    new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });

  app.get('/_sim/state', (c) =>
    c.json({
      webhookUrl: state.webhookUrl,
      livemode: state.livemode,
      sessions: [...state.sessions.values()],
      refunds: [...state.refunds.values()],
      disputes: [...state.disputes.values()],
      deliveries: state.deliveries,
    }),
  );
  app.post('/_sim/reset', (c) => {
    for (const m of [state.sessions, state.refunds, state.disputes]) m.clear();
    Object.assign(state, { deliveries: [], livemode: false, webhookSecret: SIM_STRIPE_WEBHOOK_SECRET });
    return c.json({ ok: true });
  });
  app.post('/_sim/config', async (c) => {
    const b = await c.req.json<{ webhookUrl?: string | null; webhookSecret?: string; livemode?: boolean }>();
    if (b.webhookUrl !== undefined) state.webhookUrl = b.webhookUrl;
    if (b.webhookSecret) state.webhookSecret = b.webhookSecret;
    if (b.livemode !== undefined) state.livemode = b.livemode;
    return c.json({ ok: true });
  });
  app.post('/_sim/sessions', async (c) => {
    const s = session(await c.req.json());
    return c.json({ session: s, delivery: await emit('checkout.session.completed', s) }, 201);
  });
  app.post('/_sim/sessions/:id/paid', async (c) => {
    const s = state.sessions.get(c.req.param('id'));
    if (!s) return bad('unknown session', 404);
    s.payment_status = 'paid';
    return c.json({ session: s, delivery: await emit('checkout.session.async_payment_succeeded', s) });
  });
  app.post('/_sim/refunds', async (c) => {
    const b = await c.req.json<{ payment_intent: string; amount?: number; status?: string }>();
    const s = byIntent(b.payment_intent);
    const r: Obj = {
      id: id('re'),
      object: 'refund',
      amount: b.amount ?? s?.amount_total ?? 0,
      currency: s?.currency ?? 'usd',
      charge: id('ch'),
      payment_intent: b.payment_intent,
      status: b.status ?? 'succeeded',
      reason: 'requested_by_customer',
      metadata: {},
      created: seconds(),
    };
    state.refunds.set(r.id, r);
    return c.json({ refund: r, delivery: await emit('refund.created', r) }, 201);
  });
  app.post('/_sim/refunds/:id', async (c) => {
    const r = state.refunds.get(c.req.param('id'));
    if (!r) return bad('unknown refund', 404);
    r.status = (await c.req.json<{ status: string }>()).status;
    const type = r.status === 'failed' ? 'refund.failed' : 'refund.updated';
    return c.json({ refund: r, delivery: await emit(type, r) });
  });
  app.post('/_sim/disputes', async (c) => {
    const b = await c.req.json<{ payment_intent: string; inquiry?: boolean }>();
    const s = byIntent(b.payment_intent);
    if (!s) return bad('unknown payment_intent', 404);
    const d: Obj = {
      id: id('du'),
      object: 'dispute',
      amount: s.amount_total,
      currency: s.currency,
      charge: id('ch'),
      payment_intent: b.payment_intent,
      status: b.inquiry ? 'warning_needs_response' : 'needs_response',
      reason: 'fraudulent',
      livemode: state.livemode,
      created: seconds(),
    };
    state.disputes.set(d.id, d);
    const created = await emit('charge.dispute.created', d);
    // An inquiry takes no money
    const delivery = b.inquiry ? created : await emit('charge.dispute.funds_withdrawn', d);
    return c.json({ dispute: d, delivery }, 201);
  });
  app.post('/_sim/disputes/:id/won', async (c) => {
    const d = state.disputes.get(c.req.param('id'));
    if (!d) return bad('unknown dispute', 404);
    d.status = 'won';
    await emit('charge.dispute.closed', d);
    return c.json({ dispute: d, delivery: await emit('charge.dispute.funds_reinstated', d) });
  });

  // ── The website's checkout ──
  const page = (title: string, body: ReturnType<typeof html>) => html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title} · Stripe simulator</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}label{display:block;margin:.75rem 0 .25rem}
input,select,button{font:inherit;padding:.5rem;width:100%;box-sizing:border-box}button{margin-top:1rem;cursor:pointer}
.note{color:#666;font-size:.85rem}</style></head>
<body><p class="note">Stripe simulator: development only, no money moves</p><h1>${title}</h1>${body}</body></html>`;
  app.get('/checkout', (c) => {
    const q = (k: string) => c.req.query(k) ?? '';
    return c.html(
      page(
        'Buy a challenge',
        html`<form method="post">
  <input type="hidden" name="click_id" value="${q('click_id') || q('fbp_cid')}">
  <input type="hidden" name="referral_code" value="${q('referral_code') || q('fbp_ref')}">
  <label for="trader">Trader ID</label><input id="trader" name="trader_id" value="${q('trader_id')}">
  <label for="email">Email</label><input id="email" name="email" type="email" value="${q('email') || 'sim.trader@example.com'}">
  <label for="product">Challenge</label><select id="product" name="product">${PRODUCTS.map(
    (p) => html`<option value="${p.id}">${p.name}: $${p.cents / 100}</option>`,
  )}</select>
  <button type="submit">Pay</button>
</form>`,
      ),
    );
  });
  app.post('/checkout', async (c) => {
    const f = await c.req.parseBody();
    const text = (k: string) => String(f[k] ?? '').trim();
    const p = PRODUCTS.find((x) => x.id === text('product')) ?? PRODUCTS[0];
    const metadata: Record<string, string> = { product_id: p.id };
    for (const k of ['click_id', 'referral_code']) if (text(k)) metadata[k] = text(k);
    const s = session({
      trader_id: text('trader_id') || undefined,
      amount: p.cents,
      email: text('email') || undefined,
      metadata,
    });
    const d = await emit('checkout.session.completed', s);
    return c.html(
      page(
        'Thank you',
        html`<p>Payment <span data-testid="payment-id">${s.payment_intent as string}</span>: $${p.cents / 100} paid.</p>
<p class="note">Webhook answered: ${d.status ?? d.body}</p>`,
      ),
    );
  });
  return { app, state };
}
