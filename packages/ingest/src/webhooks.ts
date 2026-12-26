/**
 * Outgoing webhooks to Funded Beyond's own systems (SPEC API-4), through an outbox like postbacks.
 *
 *   queueWebhook(db, type, key, data)    one delivery per active endpoint that takes the type, in
 *                                        the caller's transaction (nothing is sent for work that
 *                                        rolled back). Unique per (endpoint, key).
 *   queueWebhookEvents(tx, eventIds)     the pipeline: trader signups and commissions earned or
 *                                        reversed by these platform events
 *   deliverDueWebhooks(prisma)           the connector worker
 *   sendTestWebhook / resendWebhookDelivery   Admin → Webhooks
 *
 * Signed and sent like postbacks (see @fb/shared/webhooks for the format and headers).
 */

import { randomUUID } from 'node:crypto';
import { type Prisma, type PrismaClient, workingBrand } from '@fb/db';
import { notifyStaff } from '@fb/mail';
import { decryptSecret, encryptSecret } from '@fb/shared/secret-box';
import {
  sampleWebhookData,
  type WebhookEventType,
  webhookBody,
  webhookSecretContext,
} from '@fb/shared/webhooks';
import { logger } from '@fb/telemetry/log';
import {
  LEASE_MS,
  LOG_KEEP,
  POSTBACK_BACKOFF_MINUTES,
  POSTBACK_MAX_ATTEMPTS,
  type SendOptions,
  sendPostbackRequest,
} from './postbacks';

const logs = logger('webhooks');

type Db = PrismaClient | Prisma.TransactionClient;

export const WEBHOOK_USER_AGENT = 'FundedBeyond-Webhooks/1.0';
/** Events older than this (a history import) send nothing */
export const WEBHOOK_EVENT_MAX_AGE_DAYS = 7;

export const encryptWebhookSecret = (endpointId: string, secret: string) =>
  encryptSecret(secret, webhookSecretContext(endpointId));

/** Queues one event for every active endpoint that takes it. Returns how many deliveries were made. */
export async function queueWebhook(
  db: Db,
  type: WebhookEventType,
  key: string,
  data: Record<string, unknown>,
  opts: { now?: Date; brandId?: string } = {},
): Promise<number> {
  const now = opts.now ?? new Date();
  const endpoints = await db.webhookEndpoint.findMany({
    where: { brandId: opts.brandId ?? workingBrand(), isActive: true, events: { has: type } },
    select: { id: true, brandId: true },
  });
  if (!endpoints.length) return 0;
  // One event ID for every endpoint, so systems that get it twice can tell
  const eventId = `evt_${randomUUID().replace(/-/g, '')}`;
  const body = webhookBody(eventId, type, data, now);
  const made = await db.webhookDelivery.createMany({
    data: endpoints.map((e) => ({
      brandId: e.brandId,
      endpointId: e.id,
      eventType: type,
      eventKey: key.slice(0, 200),
      body,
      nextAttemptAt: now,
      createdAt: now,
    })),
    skipDuplicates: true,
  });
  return made.count;
}

/** The partner fields every partner-related event carries. */
export async function partnerWebhookData(
  db: Db,
  affiliateId: string,
): Promise<Record<string, unknown> | null> {
  const a = await db.affiliate.findUnique({
    where: { id: affiliateId },
    select: {
      id: true,
      referralCode: true,
      country: true,
      user: { select: { name: true, email: true } },
    },
  });
  if (!a) return null;
  return {
    partner_id: a.id,
    referral_code: a.referralCode,
    name: a.user.name,
    email: a.user.email,
    country: a.country,
  };
}

const STATUS_EVENTS: Record<string, WebhookEventType> = {
  PENDING: 'partner.applied',
  ACTIVE: 'partner.approved',
  REJECTED: 'partner.rejected',
  SUSPENDED: 'partner.suspended',
  TERMINATED: 'partner.terminated',
};

/** A partner's status changed (or they applied). */
export async function queuePartnerWebhook(
  db: Db,
  affiliateId: string,
  status: string,
  previous: string | null,
  opts: { now?: Date } = {},
): Promise<number> {
  const now = opts.now ?? new Date();
  const type: WebhookEventType | undefined =
    status === 'ACTIVE' && previous === 'SUSPENDED' ? 'partner.reactivated' : STATUS_EVENTS[status];
  if (!type) return 0;
  const partner = await partnerWebhookData(db, affiliateId);
  if (!partner) return 0;
  return queueWebhook(
    db,
    type,
    `partner:${affiliateId}:${type}:${now.getTime()}`,
    { ...partner, status, previous_status: previous, at: now.toISOString() },
    { now },
  );
}

/** A payment was sent, put on hold or failed. */
export async function queuePaymentWebhook(
  db: Db,
  paymentId: string,
  kind: 'sent' | 'on_hold' | 'failed',
  opts: { now?: Date } = {},
): Promise<number> {
  const now = opts.now ?? new Date();
  const p = await db.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      brandId: true,
      affiliateId: true,
      amountBaseCents: true,
      commissionCents: true,
      adjustmentCents: true,
      payoutCurrency: true,
      amountPayoutCents: true,
      status: true,
      methodKey: true,
      accountPreview: true,
      reference: true,
      holdReason: true,
    },
  });
  if (!p) return 0;
  const partner = await partnerWebhookData(db, p.affiliateId);
  return queueWebhook(
    db,
    `payment.${kind}`,
    `payment:${p.id}:${kind}:${now.getTime()}`,
    {
      payment_id: p.id,
      partner_id: p.affiliateId,
      referral_code: partner?.referral_code ?? null,
      amount_cents: p.amountBaseCents ?? p.commissionCents + p.adjustmentCents,
      currency: 'USD',
      payout_currency: p.payoutCurrency,
      payout_amount_cents: p.amountPayoutCents,
      method: p.methodKey,
      account: p.accountPreview,
      reference: p.reference,
      hold_reason: kind === 'on_hold' ? p.holdReason : null,
      status: p.status,
      at: now.toISOString(),
    },
    { now, brandId: p.brandId },
  );
}

/** The pipeline: what these processed platform events did, for the endpoints that want it. */
export async function queueWebhookEvents(
  tx: Prisma.TransactionClient,
  eventIds: string[],
  opts: { now?: Date } = {},
): Promise<number> {
  if (!eventIds.length) return 0;
  const has = await tx.webhookEndpoint.count({ where: { isActive: true } });
  if (!has) return 0;
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - WEBHOOK_EVENT_MAX_AGE_DAYS * 86_400_000);
  const partnerSel = { select: { referralCode: true } } as const;
  let queued = 0;

  const signups = await tx.platformEvent.findMany({
    where: {
      id: { in: eventIds },
      type: 'SIGNUP',
      status: 'PROCESSED',
      affiliateId: { not: null },
      occurredAt: { gte: since },
    },
    select: {
      brandId: true,
      occurredAt: true,
      affiliateId: true,
      affiliate: partnerSel,
      trader: { select: { id: true, externalId: true, platform: true, country: true } },
    },
  });
  for (const e of signups) {
    if (!e.trader || !e.affiliateId) continue;
    queued += await queueWebhook(
      tx,
      'trader.signed_up',
      `trader:${e.trader.id}:${e.affiliateId}`,
      {
        trader_id: e.trader.externalId,
        platform: e.trader.platform,
        country: e.trader.country,
        partner_id: e.affiliateId,
        referral_code: e.affiliate?.referralCode ?? null,
        at: e.occurredAt.toISOString(),
      },
      { now, brandId: e.brandId },
    );
  }

  const commissions = await tx.commission.findMany({
    where: {
      eventId: { in: eventIds },
      amountCents: { gt: 0 },
      status: { notIn: ['REJECTED', 'CANCELLED'] },
      event: { occurredAt: { gte: since } },
    },
    select: {
      id: true,
      brandId: true,
      affiliateId: true,
      affiliate: partnerSel,
      amountCents: true,
      kind: true,
      status: true,
      tierLevel: true,
      event: {
        select: { occurredAt: true, netBaseCents: true, orderId: true, traderExternalId: true },
      },
    },
  });
  for (const c of commissions)
    queued += await queueWebhook(
      tx,
      'commission.created',
      `commission:${c.id}:created`,
      {
        commission_id: c.id,
        partner_id: c.affiliateId,
        referral_code: c.affiliate.referralCode,
        trader_id: c.event?.traderExternalId ?? null,
        kind: c.kind,
        tier_level: c.tierLevel,
        amount_cents: c.amountCents,
        currency: 'USD',
        status: c.status,
        sale_cents: c.event?.netBaseCents ?? null,
        order_id: c.event?.orderId ?? null,
        at: (c.event?.occurredAt ?? now).toISOString(),
      },
      { now, brandId: c.brandId },
    );

  const reversals = await tx.commissionReversal.findMany({
    where: { eventId: { in: eventIds }, amountCents: { gt: 0 }, event: { occurredAt: { gte: since } } },
    select: {
      id: true,
      amountCents: true,
      commissionId: true,
      event: { select: { type: true, occurredAt: true } },
      commission: { select: { brandId: true, affiliateId: true, affiliate: partnerSel } },
    },
  });
  for (const x of reversals)
    queued += await queueWebhook(
      tx,
      'commission.reversed',
      `reversal:${x.id}`,
      {
        reversal_id: x.id,
        commission_id: x.commissionId,
        partner_id: x.commission.affiliateId,
        referral_code: x.commission.affiliate.referralCode,
        amount_cents: x.amountCents,
        currency: 'USD',
        reason: x.event.type,
        at: x.event.occurredAt.toISOString(),
      },
      { now, brandId: x.commission.brandId },
    );
  return queued;
}

// ─── Delivery ────────────────────────────────────────────────────────

export interface WebhookOutcome {
  id: string;
  status: 'SENT' | 'FAILED' | 'PENDING' | 'SKIPPED';
  responseCode: number | null;
  durationMs: number | null;
  error: string | null;
}

/** One try of a claimed PENDING delivery. */
export async function attemptWebhookDelivery(
  prisma: PrismaClient,
  id: string,
  opts: SendOptions = {},
): Promise<WebhookOutcome | null> {
  const now = opts.now ?? new Date();
  const d = await prisma.webhookDelivery.findUnique({
    where: { id },
    include: { endpoint: { select: { id: true, name: true, url: true, secretEnc: true, isActive: true } } },
  });
  if (!d || d.status !== 'PENDING') return null;
  const ep = d.endpoint;
  if (!ep || (!ep.isActive && !d.isTest)) {
    const error = ep ? 'not sent: the webhook is paused' : 'not sent: the webhook was deleted';
    await prisma.webhookDelivery.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'SKIPPED', nextAttemptAt: null, error },
    });
    return { id, status: 'SKIPPED', responseCode: null, durationMs: null, error };
  }
  const r = await sendPostbackRequest(
    {
      method: 'POST',
      url: ep.url,
      body: d.body,
      secret: decryptSecret(ep.secretEnc, webhookSecretContext(ep.id)),
      deliveryId: d.id,
      event: d.eventType,
      userAgent: WEBHOOK_USER_AGENT,
      isTest: d.isTest,
    },
    { ...opts, now },
  );
  const attempts = d.attempts + 1;
  const status: WebhookOutcome['status'] = r.ok
    ? 'SENT'
    : r.retryable && !d.isTest && attempts < POSTBACK_MAX_ATTEMPTS
      ? 'PENDING'
      : 'FAILED';
  const wait = POSTBACK_BACKOFF_MINUTES[attempts - 1] ?? 0;
  const log = [
    ...(Array.isArray(d.log) ? (d.log as Prisma.JsonArray) : []),
    { at: now.toISOString(), code: r.code, ms: r.ms, error: r.error },
  ].slice(-LOG_KEEP);
  await prisma.webhookDelivery.updateMany({
    where: { id, status: 'PENDING' },
    data: {
      status,
      attempts,
      lastAttemptAt: now,
      nextAttemptAt: status === 'PENDING' ? new Date(now.getTime() + wait * 60_000) : null,
      responseCode: r.code,
      durationMs: r.ms,
      error: r.error?.slice(0, 500) ?? null,
      log,
    },
  });
  if (status === 'FAILED' && !d.isTest)
    await notifyStaff(prisma, {
      permission: 'integrations.manage',
      affiliateId: null,
      category: 'webhooks',
      kind: 'staff.webhook_failing',
      title: `Webhook “${ep.name}” is failing`,
      body: `${d.eventType}: ${r.error ?? 'not delivered'}`,
      url: '/admin/webhooks',
      // At most once a day per endpoint
      dedupeKey: `webhook_failing:${ep.id}:${now.toISOString().slice(0, 10)}`,
      now,
    }).catch((e) => logs.error('could not notify staff', e));
  return { id, status, responseCode: r.code, durationMs: r.ms, error: r.error };
}

/** The connector worker: sends every delivery that is due. */
export async function deliverDueWebhooks(
  prisma: PrismaClient,
  opts: SendOptions & { limit?: number; concurrency?: number; endpointIds?: string[] } = {},
): Promise<{ sent: number; retrying: number; failed: number; skipped: number }> {
  const out = { sent: 0, retrying: 0, failed: 0, skipped: 0 };
  const now = opts.now ?? new Date();
  const only = opts.endpointIds ?? null;
  const claimed = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE webhook_deliveries SET next_attempt_at = ${new Date(now.getTime() + LEASE_MS)}
    WHERE id IN (
      SELECT id FROM webhook_deliveries
      WHERE status = 'PENDING' AND next_attempt_at <= ${now}
        AND (${only}::text[] IS NULL OR endpoint_id = ANY(${only}::text[]))
      ORDER BY next_attempt_at LIMIT ${opts.limit ?? 100} FOR NO KEY UPDATE SKIP LOCKED)
    RETURNING id`;
  const queue = claimed.map((c) => c.id);
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const r = await attemptWebhookDelivery(prisma, id, opts).catch(() => null);
      if (!r) continue;
      if (r.status === 'SENT') out.sent++;
      else if (r.status === 'PENDING') out.retrying++;
      else if (r.status === 'SKIPPED') out.skipped++;
      else out.failed++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 5, queue.length) }, worker));
  return out;
}

/** "Send test": a sample event, sent now and not retried. */
export async function sendTestWebhook(
  prisma: PrismaClient,
  endpointId: string,
  type: WebhookEventType,
  opts: SendOptions = {},
): Promise<WebhookOutcome> {
  const now = opts.now ?? new Date();
  const body = webhookBody(
    `evt_test_${randomUUID().replace(/-/g, '')}`,
    type,
    sampleWebhookData(type, now),
    now,
  );
  const d = await prisma.webhookDelivery.create({
    data: {
      endpointId,
      eventType: type,
      eventKey: `test:${randomUUID()}`,
      isTest: true,
      body,
      nextAttemptAt: new Date(now.getTime() + LEASE_MS),
      createdAt: now,
    },
  });
  const r = await attemptWebhookDelivery(prisma, d.id, { ...opts, now });
  return r ?? { id: d.id, status: 'FAILED', responseCode: null, durationMs: null, error: 'not sent' };
}

/** "Resend" a delivery that failed or was skipped: fresh tries, sent now. */
export async function resendWebhookDelivery(
  prisma: PrismaClient,
  id: string,
  opts: SendOptions = {},
): Promise<WebhookOutcome | null> {
  const now = opts.now ?? new Date();
  const claimed = await prisma.webhookDelivery.updateMany({
    where: { id, isTest: false, status: { in: ['FAILED', 'SKIPPED'] }, endpointId: { not: null } },
    data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(now.getTime() + LEASE_MS), error: null },
  });
  if (!claimed.count) return null;
  return attemptWebhookDelivery(prisma, id, { ...opts, now });
}
