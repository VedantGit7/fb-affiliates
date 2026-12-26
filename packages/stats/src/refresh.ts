/**
 * Keeps daily_stats up to date (SPEC REP-6, REP-7).
 *
 * A refresh finds the days whose source rows changed since the last one (new clicks, events
 * processed, traders and commissions updated, reversals made; a commission or reversal belongs
 * to the day of its event), deletes those days and sums them
 * again from the sources. The first refresh builds every day. A day is always rebuilt whole, in
 * one transaction, so its totals match its rows.
 *
 * A refresh plans its days in one short transaction, rebuilds them a month at a time, each month
 * in its own transaction (step 5.3: a year in one transaction outran every limit on a full
 * database), and records "data as of" in a last one. While a long rebuild runs, a month not yet
 * reached keeps its earlier totals; a refresh that runs in between only rebuilds days again.
 * Should a rebuild stop half way, every month it finished is right, and the next refresh starts
 * from the earlier "data as of", so nothing is missed.
 *
 * "Data as of" is the time the last refresh started: rows written before it are in the totals.
 * Each refresh looks back an extra OVERLAP_MINUTES so rows committed late by a slow transaction
 * are not missed.
 *
 * What a refresh cannot see (an earlier purchase arriving late takes "first purchase" from an
 * event on another day; a campaign or trader deleted) is put right by `recentDays`, which the
 * worker runs once a night for the last 35 days.
 *
 * Days are the brand's (SET-1). When staff choose another time zone, the next refresh builds all of
 * the brand's days again and only then says so (`Brand.statsTimeZone`), so what reads the totals
 * counts days the way they were built (while that rebuild runs, its months already done are in
 * the new zone's days).
 */
import { Prisma, type PrismaClient, workingBrand } from '@fb/db';
import { BASE_MEASURES, dayRanges } from '@fb/shared/reports';
import { addDays, localDay } from '@fb/shared/time-zone';
import { allSourcesSql, type DayRange, KEY_COLUMNS, type SourceRange } from './sources';

export const STATS_ID = 'daily_stats';
export const OVERLAP_MINUTES = 10;
/**
 * A rebuild goes a month at a time (step 5.3): a year at once is one grouping of tens of millions of
 * rows, which spilled to disk and outran the transaction on a full database
 */
export const REBUILD_CHUNK_DAYS = 31;
/** One month's rebuild; System health counts the whole refresh stuck after an hour */
const CHUNK_TIMEOUT_MS = 30 * 60_000;
/** Memory each grouping may use before it spills to disk (Postgres's default is 4 MB) */
const WORK_MEM = /^\d{1,6}(kB|MB|GB)$/.test(process.env.REPORT_TOTALS_WORK_MEM ?? '')
  ? (process.env.REPORT_TOTALS_WORK_MEM as string)
  : '128MB';

/** A day range cut into pieces of at most `days` days. */
export function chunkRange(r: DayRange, days = REBUILD_CHUNK_DAYS): DayRange[] {
  const out: DayRange[] = [];
  for (let from = r.from; from < r.to; ) {
    const end = addDays(from, days);
    // Days are YYYY-MM-DD strings: compared as text, not as numbers
    const to = end.localeCompare(r.to) < 0 ? end : r.to;
    out.push({ from, to });
    from = to;
  }
  return out;
}
const LOCK = Prisma.sql`hashtext('fb.daily_stats')`;

export interface RefreshOptions {
  now?: Date;
  /** Rebuild every day from the first source row (also done when nothing was built yet). */
  all?: boolean;
  /** Also rebuild the last N days (the nightly safety net). */
  recentDays?: number;
  /** Also rebuild these days (tests, staff "rebuild"). */
  range?: DayRange;
  /** Wait for a refresh already running (default); false skips this one instead. */
  wait?: boolean;
}

export interface RefreshResult {
  skipped: boolean;
  days: number;
  rows: number;
  full: boolean;
  asOf: Date | null;
  ms: number;
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

const keys = Prisma.raw(KEY_COLUMNS.map((c) => `"${c}"`).join(', '));
const measureCols = Prisma.raw(BASE_MEASURES.map((m) => `"${m.column}"`).join(', '));
const measureSums = Prisma.raw(BASE_MEASURES.map((m) => `SUM("${m.column}")`).join(', '));

/** Rebuilds the days in the range from the sources. Returns the rows written. */
async function rebuild(tx: Prisma.TransactionClient, r: SourceRange & { brandId: string }): Promise<number> {
  await tx.$executeRaw`DELETE FROM daily_stats WHERE brand_id = ${r.brandId} AND day >= ${r.from}::date AND day < ${r.to}::date`;
  return tx.$executeRaw`
    INSERT INTO daily_stats (${keys}, ${measureCols})
    SELECT day, MIN(brand_id), affiliate_id, campaign_id, s1, country, product_id, ${measureSums}
    FROM (${allSourcesSql(r)}) src
    GROUP BY day, affiliate_id, campaign_id, s1, country, product_id`;
}

/** The days touched by a brand's rows written since `since`. */
async function changedDays(
  tx: Prisma.TransactionClient,
  since: Date,
  brand: { id: string; tz: string },
): Promise<string[]> {
  // A moment's calendar day, and for trading_days (UTC) the days around it too
  const day = (c: string) =>
    brand.tz === 'UTC'
      ? Prisma.sql`${Prisma.raw(c)}::date`
      : Prisma.sql`(${Prisma.raw(c)} AT TIME ZONE 'UTC' AT TIME ZONE ${brand.tz}::text)::date`;
  const around = brand.tz === 'UTC' ? Prisma.sql`(0)` : Prisma.sql`(-1), (0), (1)`;
  const rows = await tx.$queryRaw<{ d: Date | null }[]>`
    SELECT DISTINCT d FROM (
      SELECT ${day('created_at')} AS d FROM clicks WHERE created_at >= ${since} AND brand_id = ${brand.id}
      UNION SELECT day FROM impression_days WHERE updated_at >= ${since} AND brand_id = ${brand.id}
      UNION SELECT ${day('signed_up_at')} FROM traders WHERE updated_at >= ${since} AND brand_id = ${brand.id}
      UNION SELECT ${day('occurred_at')} FROM events WHERE processed_at >= ${since} AND brand_id = ${brand.id}
      UNION SELECT ${day('e.occurred_at')} FROM commissions m JOIN events e ON e.id = m.event_id
        WHERE m.updated_at >= ${since} AND m.brand_id = ${brand.id}
      UNION SELECT ${day('m.earned_at')} FROM commissions m
        WHERE m.updated_at >= ${since} AND m.brand_id = ${brand.id} AND m.event_id IS NULL AND m.earned_at IS NOT NULL
      UNION SELECT ${day('e.occurred_at')} FROM commission_reversals x JOIN events e ON e.id = x.event_id
        WHERE x.created_at >= ${since} AND e.brand_id = ${brand.id}
      UNION SELECT day + n FROM trading_days, (VALUES ${around}) AS near(n)
        WHERE updated_at >= ${since} AND brand_id = ${brand.id}
      -- a trader moved to another partner takes their trading days along
      UNION SELECT d.day + n FROM trading_days d JOIN traders t ON t.id = d.trader_id, (VALUES ${around}) AS near(n)
        WHERE t.updated_at >= ${since} AND t.brand_id = ${brand.id}
    ) x WHERE d IS NOT NULL`;
  return rows.flatMap((r) => (r.d ? [dayOf(r.d)] : []));
}

/** First and last day with any source row of the brand's. */
async function dataSpan(
  tx: Prisma.TransactionClient,
  brand: { id: string; tz: string },
): Promise<DayRange | null> {
  const at = await tx.$queryRaw<{ lo: Date | null; hi: Date | null }[]>`
      SELECT MIN(lo) AS lo, MAX(hi) AS hi FROM (
        SELECT MIN(created_at) lo, MAX(created_at) hi FROM clicks WHERE brand_id = ${brand.id}
        UNION ALL SELECT MIN(signed_up_at), MAX(signed_up_at) FROM traders WHERE brand_id = ${brand.id}
        UNION ALL SELECT MIN(occurred_at), MAX(occurred_at) FROM events WHERE brand_id = ${brand.id}
        UNION ALL SELECT MIN(earned_at), MAX(earned_at) FROM commissions WHERE brand_id = ${brand.id}
        UNION ALL SELECT MIN(closed_at), MAX(closed_at) FROM trades WHERE brand_id = ${brand.id}
      ) x`;
  const day = await tx.$queryRaw<{ lo: Date | null; hi: Date | null }[]>`
      SELECT MIN(day) AS lo, MAX(day) AS hi FROM impression_days WHERE brand_id = ${brand.id}`;
  const from = [at[0]?.lo && localDay(at[0].lo, brand.tz), day[0]?.lo && dayOf(day[0].lo)].filter(Boolean);
  const to = [at[0]?.hi && localDay(at[0].hi, brand.tz), day[0]?.hi && dayOf(day[0].hi)].filter(Boolean);
  if (!from.length) return null;
  return { from: from.sort()[0] as string, to: addDays(to.sort().at(-1) as string, 1) };
}

export async function refreshDailyStats(
  prisma: PrismaClient,
  opts: RefreshOptions = {},
): Promise<RefreshResult> {
  const started = opts.now ?? new Date();
  const t0 = Date.now();
  try {
    // 1. What to rebuild: a short transaction holding the lock
    const plan = await prisma.$transaction(
      async (tx) => {
        if (opts.wait === false) {
          const [{ ok }] = await tx.$queryRaw<
            { ok: boolean }[]
          >`SELECT pg_try_advisory_xact_lock(${LOCK}) AS ok`;
          if (!ok) return null;
        } else await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK})`;
        const state = await tx.statsState.upsert({
          where: { id: STATS_ID },
          create: { id: STATS_ID },
          update: {},
        });
        const full = !!opts.all || !state.asOf;
        const brands = await tx.brand.findMany({
          select: { id: true, timeZone: true, statsTimeZone: true },
          orderBy: { id: 'asc' },
        });
        const work: (DayRange & { tz: string; brandId: string })[] = [];
        const rezoned: { id: string; tz: string }[] = [];
        for (const b of brands) {
          const brand = { id: b.id, tz: b.timeZone };
          let ranges: DayRange[];
          if (full || b.timeZone !== b.statsTimeZone) {
            const span = await dataSpan(tx, brand);
            // Days outside the data go now; the others are replaced month by month
            if (span)
              await tx.$executeRaw`DELETE FROM daily_stats WHERE brand_id = ${b.id} AND (day < ${span.from}::date OR day >= ${span.to}::date)`;
            else await tx.$executeRaw`DELETE FROM daily_stats WHERE brand_id = ${b.id}`;
            ranges = span ? [span] : [];
            if (b.timeZone !== b.statsTimeZone) rezoned.push(brand);
          } else {
            const since = new Date((state.asOf as Date).getTime() - OVERLAP_MINUTES * 60_000);
            const days = new Set(await changedDays(tx, since, brand));
            const extra: DayRange[] = [];
            const today = localDay(started, b.timeZone);
            if (opts.recentDays)
              extra.push({ from: addDays(today, 1 - opts.recentDays), to: addDays(today, 1) });
            if (opts.range) extra.push(opts.range);
            for (const r of extra) for (let d = r.from; d < r.to; d = addDays(d, 1)) days.add(d);
            ranges = dayRanges(days);
          }
          for (const r of ranges.flatMap((x) => chunkRange(x)))
            work.push({ ...r, tz: b.timeZone, brandId: b.id });
        }
        return { full, work, rezoned };
      },
      { timeout: 5 * 60_000, maxWait: 15 * 60_000 },
    );
    if (!plan) return { skipped: true, days: 0, rows: 0, full: false, asOf: null, ms: Date.now() - t0 };

    // 2. A month at a time, each in its own transaction
    let rows = 0;
    const touched = new Set<string>();
    for (const r of plan.work) {
      rows += await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK})`;
          await tx.$executeRawUnsafe(`SET LOCAL work_mem = '${WORK_MEM}'`);
          return rebuild(tx, r);
        },
        { timeout: CHUNK_TIMEOUT_MS, maxWait: 15 * 60_000 },
      );
      for (let d = r.from; d < r.to; d = addDays(d, 1)) touched.add(d);
    }

    // 3. Done: what reads the totals may now count the new time zone, and the new "data as of".
    // Little to do, but the lock may be held by the worker's ordinary refresh (half a minute on a
    // full database): with Prisma's 5 seconds a night's rebuild was thrown away (step 5.3)
    const days = touched.size;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK})`;
        for (const b of plan.rezoned)
          await tx.brand.updateMany({ where: { id: b.id, timeZone: b.tz }, data: { statsTimeZone: b.tz } });
        await tx.statsState.update({
          where: { id: STATS_ID },
          data: {
            asOf: started,
            lastRunAt: new Date(),
            lastDays: days,
            lastMs: Date.now() - t0,
            lastError: null,
            ...((plan.full || opts.recentDays) && { lastFullAt: started }),
          },
        });
      },
      { timeout: CHUNK_TIMEOUT_MS, maxWait: 15 * 60_000 },
    );
    return { skipped: false, days, rows, full: plan.full, asOf: started, ms: Date.now() - t0 };
  } catch (e) {
    // Keep the error for the freshness line; months already rebuilt stay right
    await prisma.statsState
      .upsert({
        where: { id: STATS_ID },
        create: { id: STATS_ID, lastError: String(e instanceof Error ? e.message : e).slice(0, 500) },
        update: {
          lastError: String(e instanceof Error ? e.message : e).slice(0, 500),
          lastRunAt: new Date(),
        },
      })
      .catch(() => {});
    throw e;
  }
}

export interface Freshness {
  /** Rows written before this time are in the report totals; null = not built yet */
  asOf: Date | null;
  lastRunAt: Date | null;
  lastFullAt: Date | null;
  lastError: string | null;
}

export async function statsFreshness(prisma: PrismaClient): Promise<Freshness> {
  const s = await prisma.statsState.findUnique({ where: { id: STATS_ID } });
  return {
    asOf: s?.asOf ?? null,
    lastRunAt: s?.lastRunAt ?? null,
    lastFullAt: s?.lastFullAt ?? null,
    lastError: s?.lastError ?? null,
  };
}

/** The time zone the totals count days in: what every page and report that shows days must use. */
export async function reportTimeZone(
  db: PrismaClient | Prisma.TransactionClient,
  brandId = workingBrand(),
): Promise<string> {
  const b = await db.brand.findUnique({ where: { id: brandId }, select: { statsTimeZone: true } });
  return b?.statsTimeZone ?? 'UTC';
}
