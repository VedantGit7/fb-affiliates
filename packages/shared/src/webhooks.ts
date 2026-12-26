/**
 * Outgoing webhooks to Funded Beyond's own systems (SPEC API-4): the event types, what each one
 * carries, and sample bodies for tests and the docs. Amounts are in cents of the currency named.
 *
 * Every delivery is a POST with a JSON body { id, type, created_at, data } and these headers:
 *   X-FB-Event: the type          X-FB-Delivery: the delivery ID (the same on retries)
 *   X-FB-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.POST <url>\n<body>")>
 * (the same scheme as partner postbacks). Answer 2xx within 10 seconds; anything else is retried
 * after 1, 5, 30, 120, 360 and 1440 minutes. A delivery can arrive more than once: use its ID.
 */

export const WEBHOOK_EVENTS = {
  'partner.applied': 'A partner applied (or signed up, when applications are approved at once)',
  'partner.approved': 'A partner was approved',
  'partner.rejected': 'An application was rejected',
  'partner.suspended': 'A partner was suspended',
  'partner.reactivated': 'A suspended partner was made active again',
  'partner.terminated': 'A partner was closed for good',
  'trader.signed_up': 'A referred trader signed up',
  'commission.created': 'A partner earned a commission',
  'commission.reversed': 'A commission was taken back (refund or chargeback)',
  'payment.sent': 'A payment to a partner was sent',
  'payment.on_hold': 'A payment to a partner was put on hold',
  'payment.failed': 'A payment to a partner could not be delivered',
  'friend.joined': 'Refer a friend: a trader’s friend signed up',
  'friend_reward.given': 'Refer a friend: a trader or friend gets their reward (a code, credit or cash)',
  'friend_reward.taken_back': 'Refer a friend: a reward was taken back (refund or chargeback)',
} as const;

export type WebhookEventType = keyof typeof WEBHOOK_EVENTS;
export const WEBHOOK_EVENT_TYPES = Object.keys(WEBHOOK_EVENTS) as WebhookEventType[];
export const isWebhookEventType = (v: unknown): v is WebhookEventType =>
  typeof v === 'string' && Object.hasOwn(WEBHOOK_EVENTS, v);

export const webhookSecretContext = (endpointId: string) => `webhook:${endpointId}`;

const partner = {
  partner_id: 'cm0partner000000000000000',
  referral_code: 'JANE10',
  name: 'Jane Doe',
  email: 'jane@example.com',
  country: 'GB',
};

/** A sample `data` for each type ("Send test" and the docs). */
export function sampleWebhookData(type: WebhookEventType, now = new Date()): Record<string, unknown> {
  const at = now.toISOString();
  switch (type) {
    case 'partner.applied':
      return { ...partner, status: 'PENDING', at };
    case 'partner.approved':
      return { ...partner, status: 'ACTIVE', previous_status: 'PENDING', at };
    case 'partner.rejected':
      return { ...partner, status: 'REJECTED', previous_status: 'PENDING', at };
    case 'partner.suspended':
      return { ...partner, status: 'SUSPENDED', previous_status: 'ACTIVE', at };
    case 'partner.reactivated':
      return { ...partner, status: 'ACTIVE', previous_status: 'SUSPENDED', at };
    case 'partner.terminated':
      return { ...partner, status: 'TERMINATED', previous_status: 'ACTIVE', at };
    case 'trader.signed_up':
      return {
        trader_id: 'MT-100234',
        platform: 'match_trader',
        country: 'DE',
        partner_id: partner.partner_id,
        referral_code: partner.referral_code,
        at,
      };
    case 'commission.created':
      return {
        commission_id: 'cm0commission00000000000',
        partner_id: partner.partner_id,
        referral_code: partner.referral_code,
        trader_id: 'MT-100234',
        kind: 'CPA',
        amount_cents: 2500,
        currency: 'USD',
        status: 'PENDING',
        sale_cents: 29900,
        order_id: 'ORD-55120',
        at,
      };
    case 'commission.reversed':
      return {
        reversal_id: 'cm0reversal00000000000000',
        commission_id: 'cm0commission00000000000',
        partner_id: partner.partner_id,
        referral_code: partner.referral_code,
        amount_cents: 2500,
        currency: 'USD',
        reason: 'REFUND',
        at,
      };
    case 'friend.joined':
      return {
        trader_id: 'MT-100234',
        platform: 'match_trader',
        friend_trader_id: 'MT-100981',
        friend_number: 3,
        code: 'FRIEND-7KQ2M9',
        at,
      };
    case 'friend_reward.given':
    case 'friend_reward.taken_back':
      return {
        reward_id: 'cm0reward0000000000000000',
        trader_id: 'MT-100234',
        platform: 'match_trader',
        for: 'referrer',
        kind: 'CREDIT',
        percent: null,
        amount_cents: 2500,
        currency: 'USD',
        code: 'THANKS-7KQ2M9RA',
        code_expires_at: null,
        code_used: false,
        order_id: 'ORD-55120',
        ...(type === 'friend_reward.taken_back' && { was_given: true }),
        at,
      };
    case 'payment.sent':
    case 'payment.on_hold':
    case 'payment.failed':
      return {
        payment_id: 'cm0payment000000000000000',
        partner_id: partner.partner_id,
        referral_code: partner.referral_code,
        amount_cents: 125000,
        currency: 'USD',
        method: 'USDT (TRC20) …x8Kq',
        reference: type === 'payment.sent' ? '0x9f2c…' : null,
        status: { 'payment.sent': 'PAID', 'payment.on_hold': 'ON_HOLD', 'payment.failed': 'FAILED' }[type],
        at,
      };
  }
}

/** The JSON body of a delivery. */
export function webhookBody(
  id: string,
  type: string,
  data: Record<string, unknown>,
  createdAt: Date,
): string {
  return JSON.stringify({ id, type, created_at: createdAt.toISOString(), data });
}
