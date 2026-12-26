/**
 * REST client for the Match-Trader Broker API (or our simulator): bearer token, timeouts,
 * retries with back-off on 429 / 5xx / network errors, and paging.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { connectorAttributionFields } from '../../attribution';
import { type HttpSettings, httpSettings, requestJson } from '../../http';
import type { ConnectorContext, PlatformPromoCodes, PlatformSync, WebhookRequest } from '../../types';
import {
  MT_ATTRIBUTION_FIELDS,
  mapAccount,
  mapOffer,
  mapOrder,
  mapPropAccount,
  mapTrade,
  mapWithdrawal,
  toDiscountCode,
} from './map';
import type {
  MtAccount,
  MtDiscountCode,
  MtOffer,
  MtOrder,
  MtPage,
  MtPropAccount,
  MtTrade,
  MtWithdrawal,
} from './records';
import { SIGNATURE_HEADER } from './records';

export class MatchTraderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'MatchTraderError';
  }
}

export class MatchTraderClient {
  private readonly base: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly opt: Required<HttpSettings>;

  constructor(ctx: ConnectorContext) {
    if (!ctx.baseUrl) throw new MatchTraderError('The connector has no base URL');
    if (!ctx.credentials.apiToken) throw new MatchTraderError('The connector has no API token');
    this.base = ctx.baseUrl.replace(/\/+$/, '');
    this.token = ctx.credentials.apiToken;
    this.fetchFn = ctx.fetch ?? fetch;
    this.opt = httpSettings(ctx.settings, { pageSize: 100 });
  }

  get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
    return this.request<T>('GET', path, query);
  }

  /**
   * A write (promo codes). Retried like a read: the body names the code, so sending it twice
   * updates the same code rather than making a second one.
   */
  send<T>(method: 'POST' | 'PUT', path: string, body: unknown): Promise<T> {
    return this.request<T>(method, path, {}, body);
  }

  private request<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    query: Record<string, string | number | undefined>,
    body?: unknown,
  ): Promise<T> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    return requestJson<T>(
      url,
      { method, headers: { Authorization: `Bearer ${this.token}` }, body },
      { ...this.opt, fetch: this.fetchFn, error: (m, status) => new MatchTraderError(m, status) },
    );
  }

  async *pages<T>(path: string, query: Record<string, string | undefined>): AsyncIterable<T[]> {
    for (let page = 0; ; page++) {
      const res = await this.get<MtPage<T>>(path, { ...query, page, size: this.opt.pageSize });
      if (res.content.length) yield res.content;
      if (res.last || !res.content.length) return;
    }
  }
}

export function createMatchTraderSync(ctx: ConnectorContext): PlatformSync {
  const client = new MatchTraderClient(ctx);
  const fields = connectorAttributionFields(ctx.settings, MT_ATTRIBUTION_FIELDS);
  return {
    async products() {
      const offers = await client.get<MtOffer[]>('/v1/offers');
      return offers.map(mapOffer);
    },
    async *changes({ from, to }) {
      const q = { updatedFrom: from?.toISOString(), updatedTo: to.toISOString() };
      // Accounts first, so sign-ups (which carry the click) bind traders before their purchases
      for await (const page of client.pages<MtAccount>('/v1/accounts', q))
        yield page.map((a) => mapAccount(a, fields));
      for await (const page of client.pages<MtOrder>('/v1/prop/orders', q)) yield page.flatMap(mapOrder);
      for await (const page of client.pages<MtPropAccount>('/v1/prop/trading-accounts', q))
        yield page.flatMap(mapPropAccount);
      for await (const page of client.pages<MtWithdrawal>('/v1/withdrawals', q))
        yield page.flatMap(mapWithdrawal);
    },
    async *trades({ from, to }) {
      const q = { updatedFrom: from?.toISOString(), updatedTo: to.toISOString() };
      for await (const page of client.pages<MtTrade>('/v1/prop/trades', q)) yield page.map(mapTrade);
    },
  };
}

export function createMatchTraderPromoCodes(ctx: ConnectorContext): PlatformPromoCodes {
  const client = new MatchTraderClient(ctx);
  return {
    async upsert(spec, platformId) {
      const body = toDiscountCode(spec);
      const saved = platformId
        ? await client.send<MtDiscountCode>(
            'PUT',
            `/v1/prop/discount-codes/${encodeURIComponent(platformId)}`,
            body,
          )
        : await client.send<MtDiscountCode>('POST', '/v1/prop/discount-codes', body);
      return { id: saved.uuid };
    },
  };
}

export function signMatchTraderWebhook(rawBody: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

export function verifyMatchTraderWebhook(req: WebhookRequest, ctx: ConnectorContext): boolean {
  const secret = ctx.credentials.webhookSecret;
  const got = req.headers.get(SIGNATURE_HEADER);
  if (!secret || !got) return false;
  const want = signMatchTraderWebhook(req.rawBody, secret);
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}
