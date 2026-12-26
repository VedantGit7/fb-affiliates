/**
 * Stripe (SPEC EVT-8): challenge payments straight from the payment provider, for when neither
 * the trading platform nor the checkout can tell us about them.
 *
 * Checked against docs.stripe.com on 2026-12-12; not yet tried with a Stripe account.
 *
 * - The checkout sets metadata on the Checkout Session (or, with `purchaseFrom: payment_intent`,
 *   on the PaymentIntent): trader_id, and click_id or referral_code when it knows them. Also
 *   read: product_id, promo_code, and type=reset for a challenge reset. A payment link can carry
 *   the trader's ID as client_reference_id.
 * - Those trader IDs belong to a trading platform or to the website: the connector's
 *   `traderPlatform` says which.
 * - A purchase is keyed by its PaymentIntent, because that is what refunds and disputes name.
 *   They do not name the trader, so the pipeline takes the purchase's.
 * - A refund counts once Stripe says it succeeded; a dispute when the money is taken
 *   (funds_withdrawn), so an inquiry that costs nothing reverses nothing.
 * - Only what the rest of the system uses is kept of a payment (`raw`): no names or addresses.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  connectorAttributionFields,
  extractAttribution,
  isClickId,
  parseAttributionValue,
} from '../../attribution';
import type {
  Attribution,
  CanonicalEvent,
  ConnectorContext,
  PlatformAdapter,
  PlatformAttention,
  WebhookRequest,
} from '../../types';

export const STRIPE_SIGNATURE_HEADER = 'stripe-signature';
/** Stripe's own libraries allow five minutes */
export const STRIPE_SIGNATURE_TOLERANCE = 300;

export const STRIPE_ATTRIBUTION_FIELDS = [
  'metadata.click_id',
  'metadata.fbp_cid',
  'metadata.attribution_key',
  'client_reference_id',
];

/** Which Stripe object is a purchase. Only one, or a payment through Checkout would come twice. */
export type StripePurchaseFrom = 'checkout' | 'payment_intent';

export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  livemode: boolean;
  data: { object: Record<string, unknown> };
}

// ── Money ──
// Stripe sends the currency's smallest unit; we keep hundredths for every currency.
const ZERO_DECIMAL = new Set(
  'BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF'.split(' '), // UGX and ISK are sent × 100
);
const THREE_DECIMAL = new Set('BHD JOD KWD OMR TND'.split(' '));

export function stripeCents(amount: unknown, currency: string): number | undefined {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return undefined;
  if (ZERO_DECIMAL.has(currency)) return amount * 100;
  if (THREE_DECIMAL.has(currency)) return Math.round(amount / 10);
  return amount;
}

// ── Signature ──
/** For the simulator and the tests */
export function signStripeWebhook(rawBody: string, secret: string, at: Date = new Date()): string {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;
}

/** Any of the v1 signatures may match: Stripe sends one per secret while a secret is rolled. */
export function verifyStripeWebhook(
  req: WebhookRequest,
  ctx: ConnectorContext,
  now: Date = new Date(),
): boolean {
  const secret = ctx.credentials.webhookSecret;
  const header = req.headers.get(STRIPE_SIGNATURE_HEADER);
  if (!secret || !header) return false;
  let t = Number.NaN;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === 't') t = Number(value);
    else if (key === 'v1' && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }
  if (!Number.isInteger(t) || Math.abs(now.getTime() / 1000 - t) > STRIPE_SIGNATURE_TOLERANCE) return false;
  const want = createHmac('sha256', secret).update(`${t}.${req.rawBody}`).digest();
  return signatures.some((s) => timingSafeEqual(want, Buffer.from(s, 'hex')));
}

// ── Events ──
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
/** An expandable field: its ID, whether Stripe sent the ID or the whole object */
const idOf = (v: unknown) => str(v) ?? str(obj(v).id);
const at = (seconds: unknown) => new Date(Number(seconds) * 1000);

export const stripePurchaseFrom = (settings: unknown): StripePurchaseFrom =>
  (settings as { purchaseFrom?: unknown } | null)?.purchaseFrom === 'payment_intent'
    ? 'payment_intent'
    : 'checkout';

function parse(payload: unknown): StripeEvent {
  const e = payload as StripeEvent;
  if (!e || typeof e !== 'object' || !str(e.id) || !str(e.type) || !obj(obj(e.data).object).object)
    throw new Error('Not a Stripe event (expected id, type and data.object)');
  return e;
}

const isLiveMismatch = (e: StripeEvent, ctx?: ConnectorContext) =>
  ctx !== undefined && e.livemode !== (ctx.environment === 'LIVE');

/** The paid checkout or payment in this event, or null when it is something else. */
function paid(e: StripeEvent, ctx?: ConnectorContext): Record<string, unknown> | null {
  const o = e.data.object;
  if (stripePurchaseFrom(ctx?.settings) === 'payment_intent')
    return e.type === 'payment_intent.succeeded' ? o : null;
  const done =
    e.type === 'checkout.session.completed' || e.type === 'checkout.session.async_payment_succeeded';
  // Unpaid: a bank payment still on its way (async_payment_succeeded follows). A checkout that
  // cost nothing (a 100% code) is not a sale. Subscriptions are not challenge purchases.
  return done && o.mode === 'payment' && o.payment_status === 'paid' ? o : null;
}

/** The trader's ID as the checkout gave it; a click ID in client_reference_id is not one. */
function traderId(o: Record<string, unknown>): string | undefined {
  const ref = str(o.client_reference_id);
  return str(obj(o.metadata).trader_id) ?? (ref && !isClickId(ref) ? ref : undefined);
}

function attributionOf(o: Record<string, unknown>, ctx?: ConnectorContext): Attribution {
  const meta = obj(o.metadata);
  const found = extractAttribution(o, connectorAttributionFields(ctx?.settings, STRIPE_ATTRIBUTION_FIELDS));
  // Stripe sends a promotion code as an ID unless the checkout asked for the whole object
  const discounts = Array.isArray(o.discounts) ? o.discounts : [];
  const typed = discounts.map((d) => str(obj(obj(d).promotion_code).code)).find(Boolean);
  return {
    clickId: found.clickId,
    referralCode: str(meta.referral_code) ?? str(meta.fbp_ref) ?? found.referralCode,
    promoCode: str(meta.promo_code) ?? typed,
    friendToken: parseAttributionValue(meta.fbp_friend).friendToken ?? found.friendToken,
    friendCode: str(meta.friend_code),
  };
}

function purchase(e: StripeEvent, o: Record<string, unknown>, ctx?: ConnectorContext): CanonicalEvent | null {
  const trader = traderId(o);
  if (!trader) return null; // see attention()
  const meta = obj(o.metadata);
  const customer = obj(o.customer_details);
  const country = str(obj(customer.address).country);
  const currency = (str(o.currency) ?? '').toUpperCase();
  const totals = obj(o.total_details);
  const isIntent = o.object === 'payment_intent';
  const id = isIntent ? (o.id as string) : (idOf(o.payment_intent) ?? (o.id as string));
  const methods = Array.isArray(o.payment_method_types) ? o.payment_method_types : [];
  const productId = str(meta.product_id);
  return {
    type: str(meta.type)?.toLowerCase() === 'reset' ? 'RESET' : 'PURCHASE',
    externalId: id,
    orderId: id,
    // When it was paid: the event's own time (a bank payment succeeds days after the checkout)
    occurredAt: at(e.created),
    trader: {
      externalId: trader,
      email: str(customer.email) ?? str(o.customer_email) ?? str(o.receipt_email),
      country,
      name: str(customer.name),
    },
    client: country ? { country } : undefined,
    attribution: attributionOf(o, ctx),
    product: productId ? { externalId: productId } : undefined,
    amountCents: stripeCents(isIntent ? (o.amount_received ?? o.amount) : o.amount_total, currency),
    discountCents: stripeCents(totals.amount_discount, currency),
    taxCents: stripeCents(totals.amount_tax, currency),
    currency,
    // Several methods offered: the session does not say which one was used
    paymentMethod: methods.length === 1 ? str(methods[0]) : undefined,
    raw: {
      event: e.id,
      type: e.type,
      object: o.id,
      payment_intent: idOf(o.payment_intent),
      payment_link: idOf(o.payment_link),
      metadata: o.metadata ?? null,
    },
  };
}

/** A refund or dispute: the purchase it belongs to says which trader. */
function reversal(e: StripeEvent, type: 'REFUND' | 'CHARGEBACK'): CanonicalEvent[] {
  const o = e.data.object;
  const orderId = idOf(o.payment_intent);
  if (!orderId) return []; // a payment without a PaymentIntent never came in as a purchase
  const currency = (str(o.currency) ?? '').toUpperCase();
  return [
    {
      type,
      externalId: o.id as string,
      occurredAt: at(type === 'REFUND' ? o.created : e.created),
      trader: { externalId: '' },
      orderId,
      amountCents: stripeCents(o.amount, currency),
      currency,
      raw: { event: e.id, type: e.type, object: o.id, payment_intent: orderId, reason: o.reason ?? null },
    },
  ];
}

export function mapStripeEvent(payload: unknown, ctx?: ConnectorContext): CanonicalEvent[] {
  const e = parse(payload);
  if (isLiveMismatch(e, ctx)) return [];
  switch (e.type) {
    case 'refund.created':
    case 'refund.updated':
      return e.data.object.status === 'succeeded' ? reversal(e, 'REFUND') : [];
    case 'charge.dispute.funds_withdrawn':
      return reversal(e, 'CHARGEBACK');
    default: {
      const o = paid(e, ctx);
      const p = o && purchase(e, o, ctx);
      return p ? [p] : [];
    }
  }
}

/** What staff must hear about, because no event can say it. */
export function stripeAttention(payload: unknown, ctx: ConnectorContext): PlatformAttention | null {
  const e = parse(payload);
  if (isLiveMismatch(e, ctx))
    return {
      key: 'mode',
      setup: true,
      retry: true,
      message: `Stripe sends ${e.livemode ? 'live' : 'test'} payments, but this connector is set to ${ctx.environment.toLowerCase()}. They are refused until the environment is changed.`,
    };
  const o = e.data.object;
  const payment = paid(e, ctx);
  if (payment && !traderId(payment))
    return {
      key: `trader:${payment.id}`,
      setup: true,
      message: `A payment (${idOf(payment.payment_intent) ?? payment.id}) came without a trader ID, so it was not recorded. The checkout must set the metadata "trader_id".`,
    };
  if (e.type === 'charge.dispute.funds_reinstated')
    return {
      key: `reinstated:${o.id}`,
      message: `Stripe returned the money of a dispute (payment ${idOf(o.payment_intent) ?? '—'}). Its commissions stay reversed: correct them by hand if the partner should keep them.`,
    };
  if (e.type === 'refund.failed')
    return {
      key: `refund-failed:${o.id}`,
      message: `A refund failed at Stripe (payment ${idOf(o.payment_intent) ?? '—'}). If it was recorded here, its commissions stay reversed: correct them by hand.`,
    };
  return null;
}

export const stripe: PlatformAdapter = {
  key: 'stripe',
  name: 'Stripe',
  description: 'Challenge payments, refunds and disputes straight from Stripe (webhooks)',
  kind: 'payment_provider',
  ingestion: ['webhook'],
  defaultHandoff: { hosts: [], params: {} },
  attributionFields: STRIPE_ATTRIBUTION_FIELDS,
  verified: false,
  credentialFields: ['webhookSecret'],
  webhookEvents: (settings) => [
    ...(stripePurchaseFrom(settings) === 'payment_intent'
      ? ['payment_intent.succeeded']
      : ['checkout.session.completed', 'checkout.session.async_payment_succeeded']),
    'refund.created',
    'refund.updated',
    'refund.failed',
    'charge.dispute.funds_withdrawn',
    'charge.dispute.funds_reinstated',
  ],
  normalize: mapStripeEvent,
  attention: stripeAttention,
  verifyWebhook: (req, ctx) => verifyStripeWebhook(req, ctx),
};
