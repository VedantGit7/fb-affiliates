/**
 * TradeLocker (SPEC MTR-8): traders and their closed trades, from the Brand API.
 *
 * TradeLocker runs the trading accounts; it does not sell challenges. So this connector gives
 * sign-ups and trading volume (IB plans, the no-trading quality rule), and the purchases come
 * from the checkout: the Events API or Stripe, with "Trader IDs are from: TradeLocker".
 *
 * - The website creates the TradeLocker user, and can put the click in the user's `comment`
 *   ("fbp_cid=…&fbp_ref=…"); that is where the sync reads it.
 * - Users and accounts cannot be asked for by change date, only listed newest first, so a sync
 *   reads back to its start date and stops.
 * - Closed positions are asked for in weeks: the report has no pages, only a time range (at most
 *   90 days) and a row limit.
 * - There are no webhooks (TradeLocker offers a socket on request). The challenge stage of an
 *   account is not in the API either: each prop firm keeps its own groups for that.
 */
import { connectorAttributionFields, extractAttribution } from '../../attribution';
import { httpSettings, requestJson } from '../../http';
import type {
  CanonicalEvent,
  CanonicalTrade,
  ConnectorContext,
  PlatformAdapter,
  PlatformSync,
} from '../../types';
import type { TlAccount, TlAccountType, TlClosedPosition, TlPage, TlUser } from './records';

export const TL_API_KEY_HEADER = 'brand-api-key';
export const TL_ATTRIBUTION_FIELDS = ['comment'];
export const TL_ACCOUNT_TYPES = ['LIVE', 'DEMO'] as const;

const WINDOW_MS = 7 * 86_400_000;

export class TradeLockerError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'TradeLockerError';
  }
}

/** "2026-11-01T10:00:00" without a zone is read as UTC, whatever this server's zone is. */
export function tlDate(s: string): Date {
  return new Date(/(z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : `${s}Z`);
}

const cents = (s: string | null | undefined) => {
  const n = Number(s);
  return s == null || s === '' || !Number.isFinite(n) ? undefined : Math.round(n * 100);
};

export function mapTlUser(u: TlUser, fields: readonly string[] = TL_ATTRIBUTION_FIELDS): CanonicalEvent {
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ');
  return {
    type: 'SIGNUP',
    externalId: u.id,
    occurredAt: tlDate(u.createdDateTime),
    trader: {
      externalId: u.id,
      email: u.email,
      country: u.country ?? undefined,
      name: name || undefined,
    },
    attribution: extractAttribution(u, fields),
    raw: { id: u.id, country: u.country ?? null, comment: u.comment ?? null, created: u.createdDateTime },
  };
}

export function mapTlPosition(p: TlClosedPosition, userId: string): CanonicalTrade {
  const lots = Number(p.amount);
  const toCurrency = Number(p.closeTradeCrossPrice) || 1;
  const fee = cents(p.commission);
  return {
    externalId: `${p.positionId}:${p.closeTradeId}`,
    trader: { externalId: userId },
    tradingAccount: { externalId: p.accountId },
    symbol: p.instrument.slice(0, 32),
    side: p.side === 'SELL' ? 'SELL' : 'BUY',
    lots,
    notionalCents: Math.round(lots * Number(p.lotSize) * Number(p.closePrice) * toCurrency * 100),
    profitCents: cents(p.profit) ?? 0,
    // A cost: kept positive whatever sign the platform uses
    feeCents: fee === undefined ? undefined : Math.abs(fee),
    currency: p.currency.toUpperCase(),
    openedAt: tlDate(p.openDateTime),
    closedAt: tlDate(p.closeDateTime),
  };
}

/** Which accounts count: many prop firms run challenges on demo accounts. */
export function tlAccountTypes(settings: unknown): TlAccountType[] {
  const own = (settings as { accountTypes?: unknown } | null)?.accountTypes;
  const list = Array.isArray(own) ? TL_ACCOUNT_TYPES.filter((t) => own.includes(t)) : [];
  return list.length ? list : ['LIVE'];
}

export class TradeLockerClient {
  private readonly base: string;
  private readonly opt;
  private readonly key: string;

  constructor(ctx: ConnectorContext) {
    if (!ctx.baseUrl) throw new TradeLockerError('The connector has no base URL');
    if (!ctx.credentials.apiKey) throw new TradeLockerError('The connector has no API key');
    this.base = ctx.baseUrl.replace(/\/+$/, '');
    this.key = ctx.credentials.apiKey;
    this.opt = {
      ...httpSettings(ctx.settings, { pageSize: 1000 }),
      fetch: ctx.fetch ?? fetch,
      error: (m: string, status?: number) => new TradeLockerError(m, status),
    };
  }

  /** Every call we make is a read, though the API takes them as POST: safe to retry. */
  post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return requestJson<T>(
      new URL(`${this.base}/brand-api${path}`),
      { method: 'POST', headers: { [TL_API_KEY_HEADER]: this.key }, body },
      this.opt,
    );
  }

  async *pages<T>(path: string, orderBy: string): AsyncIterable<T[]> {
    for (let offset = 0; ; ) {
      const res = await this.post<TlPage<T>>(path, { offset, limit: this.opt.pageSize, orderBy });
      if (res.data.length) yield res.data;
      if (!res.hasMore || !res.data.length) return;
      offset += res.data.length;
    }
  }
}

export function createTradeLockerSync(ctx: ConnectorContext): PlatformSync {
  const client = new TradeLockerClient(ctx);
  const fields = connectorAttributionFields(ctx.settings, TL_ATTRIBUTION_FIELDS);
  return {
    async products() {
      return []; // TradeLocker has no challenge catalogue
    },
    async *changes({ from, to }) {
      for await (const page of client.pages<TlUser>('/v1/users/all', 'createdDateTime:DESC')) {
        const wanted = page.filter((u) => {
          const created = tlDate(u.createdDateTime);
          return created <= to && (!from || created >= from);
        });
        if (wanted.length) yield wanted.map((u) => mapTlUser(u, fields));
        // Newest first: from here on everything is older than the range
        if (from && tlDate((page[page.length - 1] as TlUser).createdDateTime) < from) return;
      }
    },
    async *trades({ from, to }) {
      // A position names its account, not its user
      const owner = new Map<string, string>();
      let oldest: Date | null = null;
      for await (const page of client.pages<TlAccount>('/v1/accounts/brand', 'createdDateTime:ASC'))
        for (const a of page) {
          owner.set(a.accountId, a.userId);
          const created = tlDate(a.createdDateTime);
          if (!oldest || created < oldest) oldest = created;
        }
      if (!oldest) return;
      const start = from && from > oldest ? from : oldest;
      for (const type of tlAccountTypes(ctx.settings)) {
        for (let t = start.getTime(); t <= to.getTime(); t += WINDOW_MS) {
          const res = await client.post<{ data: TlClosedPosition[] }>(
            '/v1/reports/closed-positions-history-report',
            {
              type,
              startDateTime: new Date(t).toISOString(),
              endDateTime: new Date(Math.min(t + WINDOW_MS, to.getTime())).toISOString(),
            },
          );
          const trades = res.data.flatMap((p) => {
            const userId = owner.get(p.accountId);
            return userId ? [mapTlPosition(p, userId)] : [];
          });
          if (trades.length) yield trades;
        }
      }
    },
  };
}

export const tradeLocker: PlatformAdapter = {
  key: 'tradelocker',
  name: 'TradeLocker',
  description:
    'TradeLocker sign-ups and closed trades. Your website puts the click in the user’s comment; purchases come from Stripe or the Events API.',
  kind: 'trading_platform',
  ingestion: ['poll'],
  // The website's own registration page: it creates the TradeLocker user and passes these on
  defaultHandoff: { hosts: [], params: { fbp_cid: '{click_id}', fbp_ref: '{ref}' } },
  attributionFields: TL_ATTRIBUTION_FIELDS,
  verified: false,
  credentialFields: ['apiKey'],
  accountTypes: TL_ACCOUNT_TYPES,
  createSync: createTradeLockerSync,
};
