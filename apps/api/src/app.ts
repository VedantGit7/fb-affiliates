/**
 * The API service:
 *
 *   POST /v1/events                       Events API (EVT-1..3): the website or checkout sends
 *                                         events, signed with the connector's secret
 *   POST /webhooks/<platform>/<connector>  a trading platform's webhooks (MTR-2) or a payment
 *                                         provider's (EVT-8), checked by its adapter
 *   /friends/*                            the refer-a-friend widget (./friends, BEY-15)
 *   GET  /openapi.json, GET /health
 *
 * Both routes end in the same pipeline (@fb/ingest), so an event counts once however it arrives.
 *
 * Rate limits (SEC-6), when configured: requests per connector per minute, and failed requests
 * (unknown connector, bad signature) per caller IP per minute; over either, 429 with Retry-After.
 * IPs are hashed before they are counted (SEC-7).
 */

import { type Connector, hitRateLimit, type PrismaClient, peekRateLimit } from '@fb/db';
import {
  applyLeadStatus,
  connectorAttention,
  connectorContext,
  connectorRecovered,
  decryptCredentials,
  type IngestContext,
  ingestEvent,
  statusSecretOf,
} from '@fb/ingest';
import {
  type CanonicalEvent,
  EVENTS_CONNECTOR_HEADER,
  EVENTS_SIGNATURE_HEADER,
  findPlatform,
  isTraderPlatform,
  type PlatformAttention,
  parseAttributionValue,
  verifyEventsSignature,
} from '@fb/platforms';
import { type ClientIpSettings, clientIp, ipRateKey, parseCidrList } from '@fb/shared/ip';
import { advertiserTraderPlatform } from '@fb/shared/offers';
import { withSecurityHeaders } from '@fb/shared/security-headers';
import { logger } from '@fb/telemetry/log';
import type { HttpBindings } from '@hono/node-server';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { friendRoutes } from './friends';
import { ErrorSchema, type EventIn, EventsRequestSchema, EventsResponseSchema } from './schemas';

type Env = { Bindings: Partial<HttpBindings>; Variables: { connector: Connector } };

export interface ApiLimits {
  /** Requests per connector per minute (events API calls and webhooks) */
  perConnectorPerMinute: number;
  /** Failed requests (unknown connector, bad signature) per caller IP per minute */
  failuresPerIpPerMinute: number;
  clientIp: ClientIpSettings;
}

export interface ApiOptions {
  prisma: PrismaClient;
  now?: () => Date;
  log?: Pick<Console, 'warn' | 'error'>;
  /** Rate limits; none when not given (tests) */
  limits?: ApiLimits;
}

/** Limits from the environment (API_RATE_LIMIT_PER_MINUTE, API_FAILED_REQUESTS_PER_MINUTE). */
export function limitsFromEnv(env: NodeJS.ProcessEnv = process.env): ApiLimits {
  const list = (v: string | undefined) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  return {
    perConnectorPerMinute: Number(env.API_RATE_LIMIT_PER_MINUTE ?? 600) || 600,
    failuresPerIpPerMinute: Number(env.API_FAILED_REQUESTS_PER_MINUTE ?? 30) || 30,
    clientIp: {
      trustedHeaders: list(env.TRUSTED_IP_HEADERS),
      trustedProxies: parseCidrList(env.TRUSTED_PROXIES),
    },
  };
}

const MAX_BODY = 1024 * 1024;

/** Events API body → our event. The body itself is kept (redacted) for the event log. */
export function toCanonical(e: EventIn): CanonicalEvent {
  const fromKey = parseAttributionValue(e.attribution_key);
  const ta = e.trading_account;
  return {
    type: e.type,
    externalId: e.id,
    occurredAt: new Date(e.occurred_at),
    trader: {
      externalId: e.trader.id,
      email: e.trader.email,
      country: e.trader.country?.toUpperCase(),
      name: e.trader.name,
    },
    client: e.client
      ? {
          ip: e.client.ip,
          userAgent: e.client.user_agent,
          deviceId: e.client.device_id,
          country: e.client.country?.toUpperCase(),
          paymentFingerprint: e.client.payment_fingerprint,
          proxy: e.client.proxy,
        }
      : undefined,
    attribution: {
      clickId: e.click_id || fromKey.clickId,
      referralCode: e.referral_code || fromKey.referralCode,
      promoCode: e.promo_code,
      friendToken: e.friend_token || fromKey.friendToken,
      friendCode: e.friend_code,
    },
    product: e.product ? { externalId: e.product.id, name: e.product.name } : undefined,
    offer: e.offer ? { id: e.offer.id, goal: e.offer.goal } : undefined,
    tradingAccount: ta
      ? {
          externalId: ta.id,
          stage: ta.stage,
          status: ta.status,
          productExternalId: ta.product_id,
          openedAt: ta.opened_at ? new Date(ta.opened_at) : undefined,
        }
      : undefined,
    orderId: e.order_id,
    amountCents: e.amount_cents,
    discountCents: e.discount_cents,
    taxCents: e.tax_cents,
    feeCents: e.fee_cents,
    currency: e.currency,
    paymentMethod: e.payment_method,
    // The buyer's name and what was seen of them are kept only as hashes (payload.event)
    raw: { ...e, trader: { ...e.trader, name: undefined }, client: e.client ? '[hashed]' : undefined },
  };
}

const eventsRoute = createRoute({
  method: 'post',
  path: '/v1/events',
  summary: 'Send events (sign-ups, purchases, refunds...)',
  description:
    'Up to 100 events per request. Sign the raw body: X-FB-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + body)>, and name the connector in X-FB-Connector. Each event is stored once per (type, id), so retries are safe.',
  security: [{ signature: [] }],
  request: { body: { content: { 'application/json': { schema: EventsRequestSchema } }, required: true } },
  responses: {
    200: {
      description: 'Every event stored',
      content: { 'application/json': { schema: EventsResponseSchema } },
    },
    400: { description: 'Invalid body', content: { 'application/json': { schema: ErrorSchema } } },
    401: {
      description: 'Unknown connector or bad signature',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    403: { description: 'Connector not active', content: { 'application/json': { schema: ErrorSchema } } },
    429: {
      description: 'Too many requests (see the Retry-After header)',
      content: { 'application/json': { schema: ErrorSchema } },
    },
  },
});

/** Whose IDs the trader IDs of an Events API or payment-provider connector are. */
function configuredTraderPlatform(settings: unknown): string {
  const p = (settings as { traderPlatform?: unknown } | null)?.traderPlatform;
  return typeof p === 'string' && isTraderPlatform(p) ? p : 'events_api';
}

export function createApp(opts: ApiOptions) {
  const { prisma } = opts;
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? logger('api');

  const app = new OpenAPIHono<Env>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: 'invalid_request',
            message: 'The body does not match the schema',
            issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          },
          400,
        );
      }
    },
  });
  const fail = (
    status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500,
    error: string,
    message: string,
    headers: Record<string, string> = {},
  ) =>
    new Response(JSON.stringify({ error, message }), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const tooMany = (retryAfter: number, message: string) =>
    fail(429, 'rate_limited', message, { 'Retry-After': String(retryAfter) });

  const limits = opts.limits;
  const FAIL_RULE = { max: limits?.failuresPerIpPerMinute ?? 0, windowSeconds: 60 };
  /** Over the per-connector limit: a 429 response, else null. */
  async function connectorLimited(connectorId: string): Promise<Response | null> {
    if (!limits) return null;
    const r = await hitRateLimit(prisma, 'api_connector', connectorId, {
      max: limits.perConnectorPerMinute,
      windowSeconds: 60,
    });
    return r.allowed ? null : tooMany(r.retryAfter, `over ${r.limit} requests a minute for this connector`);
  }

  // nosniff and no framing on every answer (step 5.2)
  app.use('*', async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });
  app.use(
    '*',
    bodyLimit({
      maxSize: MAX_BODY,
      onError: () => fail(413, 'too_large', `The body is over ${MAX_BODY} bytes`),
    }),
  );

  app.onError((err, c) => {
    log.error(`${c.req.method} ${c.req.path}:`, err);
    return fail(500, 'internal', 'Something went wrong; retry later (events are idempotent)');
  });

  app.get('/health', async (c) => {
    await prisma.$queryRaw`SELECT 1`;
    return c.json({ ok: true });
  });

  // Callers that keep failing (unknown connector, bad signature) are turned away for a while
  if (limits)
    for (const path of ['/v1/events', '/webhooks/*', '/friends/view', '/friends/me'])
      app.use(path, async (c, next) => {
        const ip = clientIp(c.req.raw.headers, c.env?.incoming?.socket?.remoteAddress, limits.clientIp);
        const key = ipRateKey(ip);
        const peek = await peekRateLimit(prisma, 'api_failed', key, FAIL_RULE);
        if (!peek.allowed) return tooMany(peek.retryAfter, 'too many failed requests from this address');
        await next();
        if (c.res.status === 401 || c.res.status === 404)
          await hitRateLimit(prisma, 'api_failed', key, FAIL_RULE);
      });

  // ── Events API ──
  app.use('/v1/events', async (c, next) => {
    const id = c.req.header(EVENTS_CONNECTOR_HEADER);
    if (!id) return fail(401, 'unauthorized', `missing ${EVENTS_CONNECTOR_HEADER} header`);
    const connector = await prisma.connector.findUnique({ where: { id } });
    if (connector?.platform !== 'events_api') return fail(401, 'unauthorized', 'unknown connector');
    if (connector.status !== 'ACTIVE')
      return fail(403, 'forbidden', `the connector is ${connector.status.toLowerCase()}`);
    const secret = decryptCredentials(connector).signingSecret;
    if (!secret) return fail(403, 'forbidden', 'the connector has no signing secret yet');
    const body = await c.req.text();
    const check = verifyEventsSignature(c.req.header(EVENTS_SIGNATURE_HEADER), body, secret, now());
    if (!check.ok) return fail(401, 'unauthorized', check.reason);
    const limited = await connectorLimited(connector.id);
    if (limited) return limited;
    c.set('connector', connector);
    await next();
  });

  app.openapi(eventsRoute, async (c) => {
    const connector = c.get('connector');
    const ctx: IngestContext = {
      brandId: connector.brandId,
      source: 'events_api',
      connectorId: connector.id,
      // An advertiser's traders are its own: their IDs never meet the brand's (NET-1)
      traderPlatform: connector.advertiserId
        ? advertiserTraderPlatform(connector.advertiserId)
        : configuredTraderPlatform(connector.settings),
    };
    const results = [];
    for (const e of c.req.valid('json').events) {
      const r = await ingestEvent(prisma, toCanonical(e), ctx, { now: now() });
      results.push({
        id: e.id,
        event_id: r.eventId,
        duplicate: r.duplicate,
        status: r.status,
        affiliate_id: r.affiliateId,
        message: r.error,
      });
    }
    return c.json({ results }, 200);
  });

  // ── Platform webhooks ──
  app.post('/webhooks/:platform/:connectorId', async (c) => {
    const { platform, connectorId } = c.req.param();
    const adapter = findPlatform(platform);
    if (!adapter?.verifyWebhook || !adapter.normalize)
      return fail(404, 'not_found', 'no webhooks for this platform');
    const connector = await prisma.connector.findUnique({ where: { id: connectorId } });
    if (!connector || connector.platform !== platform) return fail(404, 'not_found', 'unknown connector');
    if (connector.status === 'DISABLED') return fail(403, 'forbidden', 'the connector is disabled');

    const rawBody = await c.req.text();
    const ctx = connectorContext(connector);
    if (!adapter.verifyWebhook({ headers: { get: (n) => c.req.header(n) ?? null }, rawBody }, ctx)) {
      log.warn(`webhook for ${connectorId}: bad signature`);
      return fail(401, 'unauthorized', 'bad signature');
    }
    const limited = await connectorLimited(connectorId);
    if (limited) return limited;
    let events: CanonicalEvent[];
    let attention: PlatformAttention | null;
    try {
      const payload: unknown = JSON.parse(rawBody);
      events = adapter.normalize(payload, ctx);
      attention = adapter.attention?.(payload, ctx) ?? null;
    } catch (e) {
      return fail(400, 'invalid_request', e instanceof Error ? e.message : 'unreadable body');
    }
    if (attention) {
      await connectorAttention(prisma, connector, attention);
      // Refused, so the platform keeps it and sends it again once the connector is corrected
      if (attention.retry) return fail(409, 'wrong_setup', attention.message);
    }
    // A paused connector still records webhooks (nothing is lost); processing is the same
    const ingest: IngestContext = {
      brandId: connector.brandId,
      source: platform,
      connectorId,
      traderPlatform:
        adapter.kind === 'payment_provider' ? configuredTraderPlatform(connector.settings) : platform,
    };
    const results = [];
    for (const e of events) {
      try {
        const r = await ingestEvent(prisma, e, ingest, { now: now() });
        results.push({ type: e.type, id: e.externalId, status: r.status, duplicate: r.duplicate });
      } catch (err) {
        // A malformed record would fail on every retry: record it here instead of returning 5xx
        if (err instanceof Error && err.message.startsWith('Invalid event')) {
          log.warn(`webhook for ${connectorId}: ${err.message}`);
          results.push({ type: e.type, id: e.externalId, status: 'REJECTED', error: err.message });
        } else throw err;
      }
    }
    if (adapter.attention && events.some((e) => e.type === 'PURCHASE' || e.type === 'RESET'))
      await connectorRecovered(prisma, connector);
    return c.json({ received: events.length, results, ...(attention && { message: attention.message }) });
  });

  // Status updates of leads from the advertiser's system (LEAD-2), signed with the offer's status
  // secret as the Events API is: { lead_id | external_id, status, note? }
  app.post('/leads/:offerId/status', async (c) => {
    const { offerId } = c.req.param();
    const product = await prisma.leadProduct.findUnique({
      where: { offerId },
      select: { id: true, offerId: true, statusSecret: true },
    });
    const secret = product ? statusSecretOf(product) : null;
    if (!product || !secret) return fail(404, 'not_found', 'This offer takes no status updates');
    const rawBody = await c.req.text();
    const sig = verifyEventsSignature(c.req.header(EVENTS_SIGNATURE_HEADER), rawBody, secret, now());
    if (!sig.ok) {
      log.warn(`lead status for ${offerId}: ${sig.reason}`);
      return fail(401, 'unauthorized', sig.reason);
    }
    const limited = await connectorLimited(`lead:${offerId}`);
    if (limited) return limited;
    let b: { lead_id?: unknown; external_id?: unknown; status?: unknown; note?: unknown };
    try {
      b = JSON.parse(rawBody);
    } catch {
      return fail(400, 'invalid_request', 'The body is not JSON');
    }
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const status = str(b.status);
    if (!status || (!str(b.lead_id) && !str(b.external_id)))
      return fail(400, 'invalid_request', 'Send status, and lead_id or external_id');
    const r = await applyLeadStatus(prisma, {
      offerId,
      leadId: str(b.lead_id),
      externalId: str(b.external_id),
      theirs: status,
      note: str(b.note),
      now: now(),
    });
    if (!r.ok) return fail(r.status, r.status === 404 ? 'not_found' : 'unknown_status', r.message);
    return c.json({ lead_id: r.leadId, status: r.status });
  });

  friendRoutes(app, {
    prisma,
    now,
    callerKey: limits
      ? (c) => ipRateKey(clientIp(c.req.raw.headers, c.env?.incoming?.socket?.remoteAddress, limits.clientIp))
      : null,
  });

  app.openAPIRegistry.registerComponent('securitySchemes', 'signature', {
    type: 'apiKey',
    in: 'header',
    name: 'X-FB-Signature',
    description: 'With X-FB-Connector: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>',
  });
  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Funded Beyond Partners: Events API',
      version: '1.0.0',
      description:
        'Send trader events (sign-ups, purchases, refunds...) for affiliate attribution and commissions.',
    },
  });

  return app;
}
