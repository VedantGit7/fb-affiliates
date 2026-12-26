import { describe, expect, it } from 'vitest';
import type { ConnectorContext } from '../../types';
import {
  mapStripeEvent,
  STRIPE_SIGNATURE_HEADER,
  signStripeWebhook,
  stripe,
  stripeAttention,
  stripeCents,
  verifyStripeWebhook,
} from './index';

const CID = 'c0123456789abcdefghijklmn';
const ctx = (over: Partial<ConnectorContext> = {}): ConnectorContext => ({
  connectorId: 'x',
  environment: 'SANDBOX',
  baseUrl: null,
  credentials: { webhookSecret: 'whsec_a' },
  settings: {},
  ...over,
});
const event = (type: string, object: Record<string, unknown>, over = {}) => ({
  id: 'evt_1',
  type,
  created: 1_796_000_000,
  livemode: false,
  data: { object },
  ...over,
});
const session = (over: Record<string, unknown> = {}) => ({
  id: 'cs_1',
  object: 'checkout.session',
  mode: 'payment',
  payment_status: 'paid',
  amount_total: 26_910,
  total_details: { amount_discount: 2_990, amount_shipping: 0, amount_tax: 0 },
  currency: 'usd',
  client_reference_id: null,
  customer_details: {
    email: 'jane@example.com',
    name: 'Jane Roe',
    address: { country: 'GB', line1: '1 Secret Street' },
  },
  payment_intent: 'pi_1',
  payment_method_types: ['card'],
  metadata: { trader_id: 'T-1', click_id: CID, promo_code: 'JANE10', product_id: 'p50' },
  ...over,
});

describe('Stripe signatures', () => {
  const body = '{"a":1}';
  const now = new Date('2026-12-12T10:00:00Z');
  const check = (header: string | null, b = body) =>
    verifyStripeWebhook(
      { rawBody: b, headers: { get: (n) => (n === STRIPE_SIGNATURE_HEADER ? header : null) } },
      ctx(),
      now,
    );

  it('accepts only the raw body signed with the secret, within five minutes', () => {
    const good = signStripeWebhook(body, 'whsec_a', now);
    expect(check(good)).toBe(true);
    expect(check(good, `${body} `)).toBe(false);
    expect(check(signStripeWebhook(body, 'whsec_b', now))).toBe(false);
    expect(check(signStripeWebhook(body, 'whsec_a', new Date(now.getTime() - 301_000)))).toBe(false);
    expect(check(signStripeWebhook(body, 'whsec_a', new Date(now.getTime() + 301_000)))).toBe(false);
    expect(check(null)).toBe(false);
    expect(check('t=abc,v1=00')).toBe(false);
  });

  it('accepts either signature while a secret is rolled, and ignores other schemes', () => {
    const good = signStripeWebhook(body, 'whsec_a', now);
    const [t, v1] = good.split(',');
    const other = signStripeWebhook(body, 'whsec_old', now).split(',')[1];
    expect(check(`${t},${other},${v1}`)).toBe(true);
    expect(check(`${t},${v1.replace('v1=', 'v0=')}`)).toBe(false);
  });
});

describe('Stripe money', () => {
  it('keeps hundredths whatever the currency’s smallest unit is', () => {
    expect(stripeCents(9_900, 'USD')).toBe(9_900);
    expect(stripeCents(9_900, 'JPY')).toBe(990_000); // ¥9,900
    expect(stripeCents(500, 'ISK')).toBe(500); // sent × 100 already
    expect(stripeCents(12_340, 'KWD')).toBe(1_234); // 12.340 KWD
    expect(stripeCents(undefined, 'USD')).toBeUndefined();
  });
});

describe('Stripe events', () => {
  it('turns a paid checkout into a purchase keyed by its payment', () => {
    const [p] = mapStripeEvent(event('checkout.session.completed', session()), ctx());
    expect(p).toMatchObject({
      type: 'PURCHASE',
      externalId: 'pi_1',
      orderId: 'pi_1',
      trader: { externalId: 'T-1', email: 'jane@example.com', country: 'GB', name: 'Jane Roe' },
      attribution: { clickId: CID, promoCode: 'JANE10' },
      product: { externalId: 'p50' },
      amountCents: 26_910,
      discountCents: 2_990,
      currency: 'USD',
      paymentMethod: 'card',
    });
    // No name, email or address is kept with the event
    expect(JSON.stringify(p.raw)).not.toMatch(/jane@|Roe|Secret Street/);
  });

  it('waits for a bank payment, and skips free checkouts and subscriptions', () => {
    const unpaid = session({ payment_status: 'unpaid' });
    expect(mapStripeEvent(event('checkout.session.completed', unpaid), ctx())).toEqual([]);
    expect(mapStripeEvent(event('checkout.session.async_payment_succeeded', session()), ctx())).toHaveLength(
      1,
    );
    const free = session({ payment_status: 'no_payment_required', amount_total: 0, payment_intent: null });
    expect(mapStripeEvent(event('checkout.session.completed', free), ctx())).toEqual([]);
    expect(
      mapStripeEvent(event('checkout.session.completed', session({ mode: 'subscription' })), ctx()),
    ).toEqual([]);
  });

  it('reads the trader from client_reference_id, but not when that is a click', () => {
    const ref = session({ metadata: {}, client_reference_id: 'T-9' });
    expect(mapStripeEvent(event('checkout.session.completed', ref), ctx())[0].trader.externalId).toBe('T-9');
    const click = session({ metadata: { trader_id: 'T-1' }, client_reference_id: CID });
    expect(mapStripeEvent(event('checkout.session.completed', click), ctx())[0]).toMatchObject({
      trader: { externalId: 'T-1' },
      attribution: { clickId: CID },
    });
    const none = event('checkout.session.completed', session({ metadata: {}, client_reference_id: CID }));
    expect(mapStripeEvent(none, ctx())).toEqual([]);
    expect(stripeAttention(none, ctx())).toMatchObject({ setup: true, message: /without a trader ID/ });
  });

  it('counts a payment once: from Checkout, or from the PaymentIntent when set so', () => {
    const intent = event('payment_intent.succeeded', {
      id: 'pi_2',
      object: 'payment_intent',
      amount: 9_900,
      amount_received: 9_900,
      currency: 'usd',
      receipt_email: 'jane@example.com',
      metadata: { trader_id: 'T-1', type: 'reset', referral_code: 'JANE' },
    });
    expect(mapStripeEvent(intent, ctx())).toEqual([]);
    const own = ctx({ settings: { purchaseFrom: 'payment_intent' } });
    expect(mapStripeEvent(intent, own)).toMatchObject([
      { type: 'RESET', externalId: 'pi_2', amountCents: 9_900, attribution: { referralCode: 'JANE' } },
    ]);
    expect(mapStripeEvent(event('checkout.session.completed', session()), own)).toEqual([]);
    expect(stripe.webhookEvents?.({ purchaseFrom: 'payment_intent' })).toContain('payment_intent.succeeded');
    expect(stripe.webhookEvents?.({})).not.toContain('payment_intent.succeeded');
  });

  it('reverses only money that moved', () => {
    const refund = (status: string) => ({
      id: 're_1',
      object: 'refund',
      amount: 5_000,
      currency: 'usd',
      payment_intent: { id: 'pi_1', object: 'payment_intent' }, // expanded
      status,
      created: 1_796_000_100,
    });
    expect(mapStripeEvent(event('refund.created', refund('pending')), ctx())).toEqual([]);
    expect(mapStripeEvent(event('refund.updated', refund('succeeded')), ctx())).toMatchObject([
      { type: 'REFUND', externalId: 're_1', orderId: 'pi_1', amountCents: 5_000, trader: { externalId: '' } },
    ]);
    const dispute = {
      id: 'du_1',
      object: 'dispute',
      amount: 26_910,
      currency: 'usd',
      payment_intent: 'pi_1',
    };
    expect(mapStripeEvent(event('charge.dispute.created', dispute), ctx())).toEqual([]);
    expect(mapStripeEvent(event('charge.dispute.funds_withdrawn', dispute), ctx())).toMatchObject([
      { type: 'CHARGEBACK', externalId: 'du_1', orderId: 'pi_1' },
    ]);
    expect(stripeAttention(event('charge.dispute.funds_reinstated', dispute), ctx())?.message).toMatch(
      /returned the money/,
    );
  });

  it('refuses test payments on a live connector, and the reverse', () => {
    const e = event('checkout.session.completed', session());
    expect(mapStripeEvent(e, ctx({ environment: 'LIVE' }))).toEqual([]);
    expect(stripeAttention(e, ctx({ environment: 'LIVE' }))).toMatchObject({ retry: true, setup: true });
    expect(stripeAttention({ ...e, livemode: true }, ctx())).toMatchObject({ retry: true });
    expect(stripeAttention({ ...e, livemode: true }, ctx({ environment: 'LIVE' }))).toBeNull();
    expect(() => mapStripeEvent({ hello: 'world' })).toThrow(/Not a Stripe event/);
  });
});
