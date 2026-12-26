/**
 * Live dashboards (SPEC BEY-2): an open dashboard is told, over server-sent events, that its
 * numbers changed, and then asks its normal API for them. The stream itself carries no numbers,
 * so permissions, data scope and hidden columns are decided in one place, the dashboard's API.
 *
 * One hub per web process looks, only while somebody is connected, every two seconds for rows
 * written in the last minute, per partner. When such a row belongs in the daily totals the hub
 * first brings the totals up to date (the worker does so every few minutes), then tells the
 * dashboards that may see that partner. After a slow refresh of the totals it waits longer, so a
 * large programme spends at most about a sixth of the time on them.
 */
import { Prisma } from '@fb/db';
import { refreshDailyStats, statsFreshness } from '@fb/stats';
import { logger } from '@fb/telemetry/log';
import { NextResponse } from 'next/server';
import { withoutBrand } from '@/lib/brand-context';
import { prisma } from '@/lib/prisma';

const log = logger('live');

const TICK_MS = 2_000;
/** How far back a row counts as new; also covers rows committed late and small clock differences */
const WINDOW_S = 60;
/** A dashboard opened just after a change hears of it, in case its numbers were read before */
const JUST_NOW_MS = 10_000;
const KEEP_ALIVE_MS = 25_000;
/** Then the browser connects again, which checks the session, role and data scope anew */
const MAX_STREAM_MS = 10 * 60_000;
/** Open dashboards per person; more fall back to refreshing every minute */
export const MAX_STREAMS_PER_USER = 6;

interface Listener {
  userId: string;
  brandId: string;
  /** The partners this dashboard shows; null = all, and what has no partner yet */
  ids: ReadonlySet<string> | null;
  changed: () => void;
}

interface Hub {
  listeners: Set<Listener>;
  timer: NodeJS.Timeout | null;
  busy: boolean;
  /** Newest row and number of rows in the window, per source and partner, at the last look */
  seen: Map<string, { at: number; n: number }>;
  /** Partners whose totals must be refreshed before their dashboards are told, and since when */
  waiting: Map<string, number>;
  /** When each partner last changed */
  recent: Map<string, number>;
  refreshNotBefore: number;
}

// Next bundles each route on its own; the hub must be one for the process
const g = globalThis as unknown as { fbLiveHub?: Hub };
g.fbLiveHub ??= {
  listeners: new Set(),
  timer: null,
  busy: false,
  seen: new Map(),
  waiting: new Map(),
  recent: new Map(),
  refreshNotBefore: 0,
};
const hub: Hub = g.fbLiveHub;

/** "brand|partner"; the partner is empty for what has none (a purchase waiting for attribution). */
const keyOf = (brandId: string, affiliateId: string | null) => `${brandId}|${affiliateId ?? ''}`;

export function concerns(l: Pick<Listener, 'brandId' | 'ids'>, key: string): boolean {
  const cut = key.indexOf('|');
  if (key.slice(0, cut) !== l.brandId) return false;
  return l.ids === null || l.ids.has(key.slice(cut + 1));
}

interface Row {
  source: string;
  totals: boolean;
  brand_id: string;
  affiliate_id: string | null;
  at: Date;
  n: number;
}

/** Rows written in the window, per source and partner, for the partners somebody is looking at. */
async function look(): Promise<Row[]> {
  const all = [...hub.listeners].some((l) => l.ids === null);
  const ids = all ? null : [...new Set([...hub.listeners].flatMap((l) => [...(l.ids ?? [])]))];
  if (ids && !ids.length) return [];
  const mine = (c: string) => (ids ? Prisma.sql`AND ${Prisma.raw(c)} = ANY(${ids}::text[])` : Prisma.empty);
  const since = Prisma.sql`(now() AT TIME ZONE 'UTC') - make_interval(secs => ${WINDOW_S}::int)`;
  return prisma.$queryRaw<Row[]>`
    SELECT 'click' AS source, true AS totals, brand_id, affiliate_id, MAX(created_at) AS at, COUNT(*)::int AS n
      FROM clicks WHERE created_at >= ${since} ${mine('affiliate_id')} GROUP BY brand_id, affiliate_id
    UNION ALL SELECT 'trader', true, brand_id, affiliate_id, MAX(updated_at), COUNT(*)::int
      FROM traders WHERE updated_at >= ${since} ${mine('affiliate_id')} GROUP BY brand_id, affiliate_id
    UNION ALL SELECT 'event', true, brand_id, affiliate_id, MAX(processed_at), COUNT(*)::int
      FROM events WHERE processed_at >= ${since} ${mine('affiliate_id')} GROUP BY brand_id, affiliate_id
    UNION ALL SELECT 'commission', true, brand_id, affiliate_id, MAX(updated_at), COUNT(*)::int
      FROM commissions WHERE updated_at >= ${since} ${mine('affiliate_id')} GROUP BY brand_id, affiliate_id
    UNION ALL SELECT 'trading', true, d.brand_id, t.affiliate_id, MAX(d.updated_at), COUNT(*)::int
      FROM trading_days d JOIN traders t ON t.id = d.trader_id
      WHERE d.updated_at >= ${since} ${mine('t.affiliate_id')} GROUP BY d.brand_id, t.affiliate_id
    UNION ALL SELECT 'payment', false, brand_id, affiliate_id, MAX(updated_at), COUNT(*)::int
      FROM payments WHERE updated_at >= ${since} ${mine('affiliate_id')} GROUP BY brand_id, affiliate_id
    UNION ALL SELECT 'ledger', false, brand_id, affiliate_id, MAX(created_at), COUNT(*)::int
      FROM ledger_entries WHERE created_at >= ${since} ${mine('affiliate_id')} GROUP BY brand_id, affiliate_id
    UNION ALL SELECT 'waiting', false, brand_id, affiliate_id, MAX(received_at), COUNT(*)::int
      FROM events WHERE status IN ('RECEIVED', 'FAILED', 'UNATTRIBUTED') AND received_at >= ${since}
        ${mine('affiliate_id')} GROUP BY brand_id, affiliate_id
    UNION ALL SELECT 'partner', false, brand_id, id, MAX(updated_at), COUNT(*)::int
      FROM affiliates WHERE updated_at >= ${since} ${mine('id')} GROUP BY brand_id, id`;
}

async function tick() {
  if (hub.busy || !hub.listeners.size) return;
  hub.busy = true;
  try {
    const started = Date.now();
    const rows = await look();
    const tell = new Set<string>();
    const seen: Hub['seen'] = new Map();
    for (const r of rows) {
      const key = keyOf(r.brand_id, r.affiliate_id);
      const id = `${r.source}|${key}`;
      const now = { at: r.at.getTime(), n: r.n };
      const before = hub.seen.get(id);
      seen.set(id, now);
      // Fewer rows only means old ones left the window
      if (before && now.at <= before.at && now.n <= before.n) continue;
      if (r.totals) hub.waiting.set(key, started);
      else tell.add(key);
    }
    hub.seen = seen;
    if (hub.waiting.size) {
      const newest = Math.max(...hub.waiting.values());
      // The worker or another web process may have refreshed the totals meanwhile
      let asOf = (await statsFreshness(prisma)).asOf?.getTime() ?? 0;
      if (asOf < newest && Date.now() >= hub.refreshNotBefore) {
        const r = await refreshDailyStats(prisma, { wait: false });
        if (!r.skipped) {
          hub.refreshNotBefore = Date.now() + 5 * r.ms;
          asOf = r.asOf?.getTime() ?? 0;
        }
      }
      for (const [key, at] of hub.waiting)
        if (at <= asOf) {
          tell.add(key);
          hub.waiting.delete(key);
        }
    }
    const now = Date.now();
    for (const [key, at] of hub.recent) if (now - at > JUST_NOW_MS) hub.recent.delete(key);
    for (const key of tell) hub.recent.set(key, now);
    if (tell.size) for (const l of [...hub.listeners]) if ([...tell].some((k) => concerns(l, k))) l.changed();
  } catch (e) {
    log.warn('could not look for changes', { error: e instanceof Error ? e.message : String(e) });
    hub.refreshNotBefore = Date.now() + 30_000;
  } finally {
    hub.busy = false;
  }
}

function subscribe(l: Listener): () => void {
  hub.listeners.add(l);
  if (!hub.timer) {
    hub.seen.clear();
    hub.waiting.clear();
    // Across brands: listeners of every brand share one look (ROL-4); not the brand of whoever came first
    hub.timer = setInterval(() => withoutBrand(tick), TICK_MS);
    hub.timer.unref();
    void withoutBrand(tick);
  } else if ([...hub.recent.keys()].some((k) => concerns(l, k))) l.changed();
  return () => {
    hub.listeners.delete(l);
    if (!hub.listeners.size && hub.timer) {
      clearInterval(hub.timer);
      hub.timer = null;
    }
  };
}

/** The event stream for one open dashboard. `signal` ends it when the browser leaves. */
export function liveStream(
  who: { userId: string; brandId: string; affiliateIds: string[] | null },
  signal: AbortSignal,
): Response {
  if ([...hub.listeners].filter((l) => l.userId === who.userId).length >= MAX_STREAMS_PER_USER)
    return NextResponse.json({ error: 'Too many live pages open' }, { status: 429 });
  const text = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (s: string) => {
        try {
          controller.enqueue(text.encode(s));
        } catch {
          stop();
        }
      };
      // The browser waits this long before it connects again
      send('retry: 2000\nevent: ready\ndata: {}\n\n');
      const off = subscribe({
        userId: who.userId,
        brandId: who.brandId,
        ids: who.affiliateIds && new Set(who.affiliateIds),
        changed: () => send('event: change\ndata: {}\n\n'),
      });
      const alive = setInterval(() => send(': still here\n\n'), KEEP_ALIVE_MS);
      const end = setTimeout(() => stop(), MAX_STREAM_MS);
      stop = () => {
        stop = () => {};
        off();
        clearInterval(alive);
        clearTimeout(end);
        try {
          controller.close();
        } catch {
          // Already closed by the browser
        }
      };
      if (signal.aborted) stop();
      else signal.addEventListener('abort', () => stop(), { once: true });
    },
    cancel: () => stop(),
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      // no-transform: compression would hold events back; the last one tells nginx the same
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
