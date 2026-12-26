/**
 * Postbacks to affiliates (SPEC API-2, API-3): queueing and delivery.
 *
 *   queuePostbacks(tx, eventIds)   called by the pipeline in the event's transaction, after the
 *                                  commission engine: one delivery per matching postback, with
 *                                  the macros filled in (an outbox, so nothing is lost or sent
 *                                  for an event that rolled back). Unique per (postback, event).
 *   deliverDuePostbacks(prisma)    the connector worker: claims due deliveries (FOR NO KEY UPDATE SKIP
 *                                  LOCKED plus a lease) and sends them.
 *   sendTestPostback / resendDelivery   the portal and admin: send now and show the result.
 *
 * A try that times out, cannot connect, or gets 5xx, 408, 425 or 429 is retried after
 * POSTBACK_BACKOFF_MINUTES; any other answer, a redirect included, ends the delivery.
 */

import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { PostbackTrigger, Prisma, PrismaClient } from '@fb/db';
import { queueEmail } from '@fb/mail';
import {
  centsToDecimal,
  isBlockedAddress,
  POSTBACK_PORTS,
  type PostbackTriggerKey,
  type PostbackValues,
  postbackBody,
  postbacksAllowPrivateNetworks,
  renderPostbackUrl,
  samplePostbackValues,
  signPostback,
} from '@fb/shared/postbacks';
import { decryptSecret, encryptSecret } from '@fb/shared/secret-box';
import { logger } from '@fb/telemetry/log';

const logs = logger('postbacks');

type Tx = Prisma.TransactionClient;

export const POSTBACK_TIMEOUT_MS = 10_000;
/** Minutes to wait after each failed try; so at most 7 tries over about a day and a half. */
export const POSTBACK_BACKOFF_MINUTES = [1, 5, 30, 120, 360, 1440] as const;
export const POSTBACK_MAX_ATTEMPTS = POSTBACK_BACKOFF_MINUTES.length + 1;
/** A claimed delivery is not claimed again for this long (the try takes at most the timeout). */
export const LEASE_MS = 2 * 60_000;
const RESPONSE_KEEP = 1000;
export const LOG_KEEP = 20;

export const postbackSecretContext = (postbackId: string) => `postback:${postbackId}`;
export const encryptPostbackSecret = (postbackId: string, secret: string) =>
  encryptSecret(secret, postbackSecretContext(postbackId));

// ─── Queueing ────────────────────────────────────────────────────────

/** Which postback triggers a processed event fires. */
export function triggersFor(ev: { type: string; isFirstPurchase: boolean | null }): PostbackTriggerKey[] {
  switch (ev.type) {
    case 'SIGNUP':
      return ['SIGNUP'];
    case 'PURCHASE':
      return ev.isFirstPurchase ? ['FIRST_PURCHASE', 'PURCHASE'] : ['PURCHASE'];
    case 'RESET':
      return ['PURCHASE'];
    case 'REFUND':
    case 'CHARGEBACK':
      return ['REFUND'];
    default:
      return [];
  }
}

/** Queues the postbacks of processed events. Calling it again for the same events adds nothing. */
export async function queuePostbacks(tx: Tx, eventIds: string[], opts: { now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  let queued = 0;
  for (const eventId of eventIds) {
    const ev = await tx.platformEvent.findUnique({
      where: { id: eventId },
      include: {
        trader: { include: { click: true } },
        product: { select: { name: true } },
        brand: { select: { baseCurrency: true } },
        affiliate: { select: { postbackAmounts: true } },
      },
    });
    if (!ev || ev.status !== 'PROCESSED' || !ev.affiliateId || !ev.affiliate) continue;
    const triggers = triggersFor(ev);
    if (!triggers.length) continue;
    const postbacks = await tx.postback.findMany({
      where: { affiliateId: ev.affiliateId, isActive: true, trigger: { in: triggers } },
    });
    if (!postbacks.length) continue;

    // The click only counts if it was this affiliate's (a trader can be moved by staff)
    const click = ev.trader?.click?.affiliateId === ev.affiliateId ? ev.trader.click : null;
    const campaign = click?.campaignId
      ? await tx.campaign.findUnique({ where: { id: click.campaignId }, select: { key: true } })
      : null;
    const refund = ev.type === 'REFUND' || ev.type === 'CHARGEBACK';
    let commissionCents = 0;
    let orderRef = '';
    if (refund) {
      const r = await tx.commissionReversal.aggregate({
        where: { eventId: ev.id, commission: { affiliateId: ev.affiliateId } },
        _sum: { amountCents: true },
      });
      commissionCents = -(r._sum.amountCents ?? 0);
      const purchase = ev.orderId
        ? await tx.platformEvent.findFirst({
            where: {
              brandId: ev.brandId,
              source: ev.source,
              type: 'PURCHASE',
              OR: [{ orderId: ev.orderId }, { externalId: ev.orderId }],
            },
            orderBy: { receivedAt: 'asc' },
            select: { id: true },
          })
        : null;
      orderRef = purchase?.id ?? '';
    } else if (ev.type !== 'SIGNUP') {
      const c = await tx.commission.aggregate({
        where: { eventId: ev.id, affiliateId: ev.affiliateId, status: { notIn: ['REJECTED', 'CANCELLED'] } },
        _sum: { amountCents: true },
      });
      commissionCents = c._sum.amountCents ?? 0;
      orderRef = ev.id;
    }
    const base: PostbackValues = {
      click_id: click?.id ?? '',
      s1: click?.s1 ?? '',
      s2: click?.s2 ?? '',
      s3: click?.s3 ?? '',
      s4: click?.s4 ?? '',
      s5: click?.s5 ?? '',
      campaign: campaign?.key ?? '',
      event_id: ev.id,
      order_ref: orderRef,
      trader_ref: ev.traderId ?? '',
      product: ev.type === 'SIGNUP' ? '' : (ev.product?.name ?? ''),
      commission: centsToDecimal(commissionCents),
      currency: ev.brand.baseCurrency,
      amount:
        ev.affiliate.postbackAmounts && ev.type !== 'SIGNUP' && ev.netBaseCents != null
          ? centsToDecimal(refund ? -ev.netBaseCents : ev.netBaseCents)
          : '',
      timestamp: String(Math.floor(ev.occurredAt.getTime() / 1000)),
    };

    const rows: Prisma.PostbackDeliveryCreateManyInput[] = [];
    for (const pb of postbacks) {
      if (pb.campaignIds.length && !(click?.campaignId && pb.campaignIds.includes(click.campaignId)))
        continue;
      const values = { ...base, event: pb.trigger.toLowerCase() };
      rows.push({
        postbackId: pb.id,
        affiliateId: pb.affiliateId,
        eventId: ev.id,
        trigger: pb.trigger,
        method: pb.method,
        url: renderPostbackUrl(pb.urlTemplate, values).slice(0, 4096),
        body: pb.method === 'POST' ? postbackBody(values) : null,
        nextAttemptAt: now,
        createdAt: now,
      });
    }
    if (rows.length)
      queued += (await tx.postbackDelivery.createMany({ data: rows, skipDuplicates: true })).count;
  }
  return queued;
}

// ─── Sending ─────────────────────────────────────────────────────────

export interface SendResult {
  ok: boolean;
  code: number | null;
  ms: number;
  error: string | null;
  /** Worth trying again later */
  retryable: boolean;
  /** The start of the response body */
  body: string;
  /**
   * The whole request was handed to the server before it failed: it may have been acted on, so
   * a failure after this is not proof that nothing arrived (leads, LEAD-2)
   */
  written?: boolean;
}

export interface SendOptions {
  timeoutMs?: number;
  /** Development and tests only (POSTBACKS_ALLOW_PRIVATE_NETWORKS) */
  allowPrivateNetworks?: boolean;
  now?: Date;
}

class BlockedAddressError extends Error {}

const ERRORS: Record<string, string> = {
  ENOTFOUND: 'host not found',
  EAI_AGAIN: 'host name lookup failed (temporary)',
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset',
  EHOSTUNREACH: 'host unreachable',
  ENETUNREACH: 'network unreachable',
  ETIMEDOUT: 'connection timed out',
};

/**
 * One signed request to a partner's server (or, for webhooks, Funded Beyond's own), with the rules
 * of `sendSafeRequest`.
 */
export function sendPostbackRequest(
  req: {
    method: 'GET' | 'POST';
    url: string;
    body: string | null;
    secret: string;
    deliveryId: string;
    /** The X-FB-Event header: a postback trigger, or a webhook's event type */
    trigger?: PostbackTrigger;
    event?: string;
    userAgent?: string;
    isTest: boolean;
  },
  opts: SendOptions = {},
): Promise<SendResult> {
  const t = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  return sendSafeRequest(
    {
      method: req.method,
      url: req.url,
      body: req.body,
      headers: {
        'user-agent': req.userAgent ?? 'FundedBeyond-Postback/1.0',
        accept: '*/*',
        'x-fb-event': req.event ?? (req.trigger ?? '').toLowerCase(),
        'x-fb-delivery': req.deliveryId,
        'x-fb-signature': signPostback(req.secret, { method: req.method, url: req.url, body: req.body }, t),
        ...(req.isTest && { 'x-fb-test': '1' }),
        ...(req.body != null && { 'content-type': 'application/json' }),
      },
    },
    opts,
  );
}

/**
 * One request to a server somebody entered the address of. Never follows redirects; never reaches
 * private addresses.
 */
export function sendSafeRequest(
  req: { method: 'GET' | 'POST' | 'PUT'; url: string; body: string | null; headers: Record<string, string> },
  opts: SendOptions = {},
): Promise<SendResult> {
  const timeoutMs = opts.timeoutMs ?? POSTBACK_TIMEOUT_MS;
  const allowPrivate = opts.allowPrivateNetworks ?? postbacksAllowPrivateNetworks();
  const fail = (error: string, retryable = false): SendResult => ({
    ok: false,
    code: null,
    ms: 0,
    error,
    retryable,
    body: '',
  });
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return Promise.resolve(fail('not a valid URL'));
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return Promise.resolve(fail('not an http(s) URL'));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate) {
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    if (!(POSTBACK_PORTS as readonly number[]).includes(port))
      return Promise.resolve(fail(`port ${port} is not allowed`));
    // An IP literal skips the lookup below, so it is checked here
    if (/^[\d.]+$|:/.test(host) && isBlockedAddress(host))
      return Promise.resolve(fail('the address is private or reserved'));
  }

  // Every address the name resolves to must be public; the request then connects to a checked one
  const lookup: LookupFunction = (hostname, options, callback) => {
    dnsLookup(hostname, { all: true, family: options.family ?? 0 }, (err, addresses: LookupAddress[]) => {
      if (err) return callback(err, '', 0);
      if (!allowPrivate && (!addresses.length || addresses.some((a) => isBlockedAddress(a.address)))) {
        return callback(new BlockedAddressError('the host resolves to a private or reserved address'), '', 0);
      }
      if ((options as { all?: boolean }).all)
        return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
      const first = addresses[0] as LookupAddress;
      callback(null, first.address, first.family);
    });
  };

  const headers = {
    ...req.headers,
    ...(req.body != null && { 'content-length': String(Buffer.byteLength(req.body)) }),
  };

  return new Promise((resolve) => {
    const started = performance.now();
    let done = false;
    let written = false;
    const finish = (r: Omit<SendResult, 'ms'>) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      resolve({ ...r, ms: Math.round(performance.now() - started), written });
    };
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = send(
      url,
      { method: req.method, headers, lookup, agent: false },
      (res: IncomingMessage) => {
        const code = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let size = 0;
        const end = () => {
          const ok = code >= 200 && code < 300;
          finish({
            ok,
            code,
            error: ok
              ? null
              : code >= 300 && code < 400
                ? `HTTP ${code}: redirects are not followed`
                : `HTTP ${code}`,
            retryable: code >= 500 || code === 408 || code === 425 || code === 429,
            body: Buffer.concat(chunks).toString('utf8').slice(0, RESPONSE_KEEP),
          });
          res.destroy();
        };
        res.on('data', (chunk: Buffer) => {
          if (size < RESPONSE_KEEP * 2) chunks.push(chunk);
          size += chunk.length;
          if (size > 64 * 1024) end(); // enough: the body is not needed
        });
        res.on('end', end);
        res.on('close', end);
        res.on('error', end);
      },
    );
    const deadline = setTimeout(() => {
      request.destroy();
      finish({
        ok: false,
        code: null,
        error: `no answer within ${timeoutMs / 1000}s`,
        retryable: true,
        body: '',
      });
    }, timeoutMs);
    request.on('error', (e: NodeJS.ErrnoException) => {
      const blocked = e instanceof BlockedAddressError;
      finish({
        ok: false,
        code: null,
        error: (blocked ? e.message : (e.code && ERRORS[e.code]) || e.message || 'request failed').slice(
          0,
          300,
        ),
        retryable: !blocked,
        body: '',
      });
    });
    request.on('finish', () => {
      written = true;
    });
    if (req.body != null) request.write(req.body);
    request.end();
  });
}

// ─── Deliveries ──────────────────────────────────────────────────────

export interface DeliveryOutcome {
  id: string;
  status: 'SENT' | 'FAILED' | 'PENDING' | 'SKIPPED';
  responseCode: number | null;
  durationMs: number | null;
  error: string | null;
}

/**
 * One try of a claimed PENDING delivery (the caller holds the lease). Records the try, then
 * schedules the next one or ends the delivery.
 */
export async function attemptDelivery(
  prisma: PrismaClient,
  id: string,
  opts: SendOptions = {},
): Promise<DeliveryOutcome | null> {
  const now = opts.now ?? new Date();
  const d = await prisma.postbackDelivery.findUnique({
    where: { id },
    include: { postback: { select: { id: true, secretEnc: true, isActive: true, debugUntil: true } } },
  });
  if (!d || d.status !== 'PENDING') return null;
  const pb = d.postback;
  if (!pb || (!pb.isActive && !d.isTest)) {
    const error = pb ? 'not sent: the postback is paused' : 'not sent: the postback was deleted';
    await prisma.postbackDelivery.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'SKIPPED', nextAttemptAt: null, error },
    });
    return { id, status: 'SKIPPED', responseCode: null, durationMs: null, error };
  }

  const r = await sendPostbackRequest(
    {
      method: d.method,
      url: d.url,
      body: d.body,
      secret: decryptSecret(pb.secretEnc, postbackSecretContext(pb.id)),
      deliveryId: d.id,
      trigger: d.trigger,
      isTest: d.isTest,
    },
    { ...opts, now },
  );
  const attempts = d.attempts + 1;
  const status: DeliveryOutcome['status'] = r.ok
    ? 'SENT'
    : r.retryable && !d.isTest && attempts < POSTBACK_MAX_ATTEMPTS
      ? 'PENDING'
      : 'FAILED';
  const wait = POSTBACK_BACKOFF_MINUTES[attempts - 1] ?? 0;
  const log = [
    ...(Array.isArray(d.log) ? (d.log as Prisma.JsonArray) : []),
    { at: now.toISOString(), code: r.code, ms: r.ms, error: r.error },
  ].slice(-LOG_KEEP);
  const debug = pb.debugUntil != null && pb.debugUntil > now;
  await prisma.postbackDelivery.updateMany({
    where: { id, status: 'PENDING' },
    data: {
      status,
      attempts,
      lastAttemptAt: now,
      nextAttemptAt: status === 'PENDING' ? new Date(now.getTime() + wait * 60_000) : null,
      responseCode: r.code,
      durationMs: r.ms,
      error: r.error?.slice(0, 500) ?? null,
      responseBody: debug ? r.body.slice(0, RESPONSE_KEEP) : null,
      log,
    },
  });
  if (status === 'FAILED' && !d.isTest) await emailPostbackFailing(prisma, d, r, now);
  return { id, status, responseCode: r.code, durationMs: r.ms, error: r.error };
}

/** Tells the partner a postback gave up (COMM-1), at most once a day per postback. */
async function emailPostbackFailing(
  prisma: PrismaClient,
  d: { affiliateId: string; postbackId: string | null; trigger: string; url: string },
  r: { code: number | null; error?: string | null },
  now: Date,
) {
  try {
    const a = await prisma.affiliate.findUnique({
      where: { id: d.affiliateId },
      select: { userId: true, status: true, user: { select: { email: true } } },
    });
    if (!a || a.status !== 'ACTIVE') return;
    let host = '';
    try {
      host = new URL(d.url).host;
    } catch {
      /* not a URL */
    }
    await queueEmail(prisma, {
      kind: 'postback_failing',
      to: a.user.email,
      userId: a.userId,
      affiliateId: d.affiliateId,
      data: { trigger: d.trigger, host, code: r.code, error: r.error?.slice(0, 200) ?? null },
      dedupeKey: `postback_failing:${d.postbackId ?? d.affiliateId}:${now.toISOString().slice(0, 10)}`,
      now,
    });
  } catch (e) {
    logs.error('could not queue the failing-postback email', e);
  }
}

/** The connector worker: sends every delivery that is due, a few at a time. */
export async function deliverDuePostbacks(
  prisma: PrismaClient,
  opts: SendOptions & { limit?: number; concurrency?: number; affiliateIds?: string[] } = {},
): Promise<{ sent: number; retrying: number; failed: number; skipped: number }> {
  const out = { sent: 0, retrying: 0, failed: 0, skipped: 0 };
  const now = opts.now ?? new Date();
  const only = opts.affiliateIds ?? null;
  const claimed = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE postback_deliveries SET next_attempt_at = ${new Date(now.getTime() + LEASE_MS)}
    WHERE id IN (
      SELECT id FROM postback_deliveries
      WHERE status = 'PENDING' AND next_attempt_at <= ${now}
        AND (${only}::text[] IS NULL OR affiliate_id = ANY(${only}::text[]))
      ORDER BY next_attempt_at LIMIT ${opts.limit ?? 100} FOR NO KEY UPDATE SKIP LOCKED)
    RETURNING id`;
  const queue = claimed.map((c) => c.id);
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const r = await attemptDelivery(prisma, id, opts).catch(() => null);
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

/** "Send test": a delivery with sample values, sent now and not retried. */
export async function sendTestPostback(
  prisma: PrismaClient,
  postbackId: string,
  opts: SendOptions = {},
): Promise<DeliveryOutcome & { url: string }> {
  const now = opts.now ?? new Date();
  const pb = await prisma.postback.findUniqueOrThrow({
    where: { id: postbackId },
    include: { brand: { select: { baseCurrency: true } }, affiliate: { select: { postbackAmounts: true } } },
  });
  const values = samplePostbackValues(pb.trigger, {
    currency: pb.brand.baseCurrency,
    amounts: pb.affiliate.postbackAmounts,
    now,
  });
  const d = await prisma.postbackDelivery.create({
    data: {
      postbackId: pb.id,
      affiliateId: pb.affiliateId,
      trigger: pb.trigger,
      isTest: true,
      method: pb.method,
      url: renderPostbackUrl(pb.urlTemplate, values).slice(0, 4096),
      body: pb.method === 'POST' ? postbackBody(values) : null,
      nextAttemptAt: new Date(now.getTime() + LEASE_MS),
      createdAt: now,
    },
  });
  const r = await attemptDelivery(prisma, d.id, { ...opts, now });
  return {
    ...(r ?? { id: d.id, status: 'FAILED', responseCode: null, durationMs: null, error: 'not sent' }),
    url: d.url,
  };
}

/** "Resend" a delivery that failed or was skipped: fresh tries, sent now. Tests are not resent. */
export async function resendDelivery(
  prisma: PrismaClient,
  id: string,
  opts: SendOptions = {},
): Promise<DeliveryOutcome | null> {
  const now = opts.now ?? new Date();
  const claimed = await prisma.postbackDelivery.updateMany({
    where: { id, isTest: false, status: { in: ['FAILED', 'SKIPPED'] }, postbackId: { not: null } },
    data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(now.getTime() + LEASE_MS), error: null },
  });
  if (!claimed.count) return null;
  return attemptDelivery(prisma, id, { ...opts, now });
}
