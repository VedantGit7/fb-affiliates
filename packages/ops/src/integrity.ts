/**
 * The nightly check (BEY-4): does the money add up, and do the report totals say what the source
 * rows say? It only reads, except that a wrong report total is built again (report totals are
 * worked out from the rows, so that is always safe); money is never changed by it. A difference is
 * stored with the rows behind it, shown on System health, and staff are told (incidents.ts).
 */
import { Prisma, type PrismaClient } from '@fb/db';
import { BASE_MEASURES, type BaseMeasureKey } from '@fb/shared/reports';
import { addDays, localDay } from '@fb/shared/time-zone';
import { reconcile, refreshDailyStats, reportTimeZone } from '@fb/stats';
import { logger } from '@fb/telemetry';

const log = logger('integrity');
const MAX_ROWS = 50;

export const INTEGRITY_CHECKS = {
  two_sides: 'Every money movement has two sides that add up to zero, and none was changed since',
  balances: 'Every partner’s balance equals what the books say we owe them',
  commissions: 'Every approved or paid commission is in the ledger for exactly its amount',
  payments: 'Every payment sent or cancelled equals its ledger entries and its invoice',
  daily_totals: 'The daily report totals equal the clicks, sales and commissions they are made from',
} as const;
export type IntegrityKey = keyof typeof INTEGRITY_CHECKS;

export interface DifferenceRow {
  /** What is different, in plain words */
  what: string;
  partner?: string | null;
  partnerId?: string | null;
  /** The record: a ledger entry, commission, payment or day */
  ref?: string | null;
  /** In cents, or a count when `unit` is "count" */
  expected?: number | null;
  found?: number | null;
  unit?: 'money' | 'count';
  /** Corrected by this check (report totals only) */
  fixed?: boolean;
}

export interface IntegrityResult {
  key: IntegrityKey;
  ok: boolean;
  /** Rows looked at */
  checked: number;
  found: number;
  rows: DifferenceRow[];
}

type Tx = Prisma.TransactionClient;
const num = (v: unknown) => (v == null ? null : Number(v));
interface Named {
  ref: string;
  partner_id: string | null;
  partner: string | null;
}
const who = (r: Named) => ({ ref: r.ref, partnerId: r.partner_id, partner: r.partner });
const result = (
  key: IntegrityKey,
  checked: number,
  found: number,
  rows: DifferenceRow[],
): IntegrityResult => ({ key, ok: found === 0, checked, found, rows: rows.slice(0, MAX_ROWS) });
const PARTNER = Prisma.sql`(SELECT a.referral_code FROM affiliates a WHERE a.id = x.affiliate_id) AS partner`;

async function twoSides(tx: Tx, brandId: string): Promise<IntegrityResult> {
  const [{ n }] = await tx.$queryRaw<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM ledger_entries WHERE brand_id = ${brandId}`;
  type Row = Named & {
    problem: 'missing' | 'unequal' | 'amount' | 'changed' | 'orphan';
    amount: number | null;
    other: bigint | null;
    total: number;
  };
  const rows = await tx.$queryRaw<Row[]>`
    WITH sides AS (
      SELECT entry_id, SUM(amount_base_cents) AS total,
             SUM(amount_base_cents) FILTER (WHERE account = 'OWED_TO_PARTNERS') AS owed,
             MAX(entry_fingerprint) AS fingerprint, MIN(affiliate_id) AS affiliate_id, MIN(brand_id) AS brand_id
      FROM ledger_postings GROUP BY entry_id),
    x AS (
      SELECT e.id AS ref, e.affiliate_id, e.created_at,
        CASE WHEN s.entry_id IS NULL THEN 'missing'
             WHEN s.owed IS DISTINCT FROM -e.amount_base_cents THEN 'amount'
             WHEN s.total <> 0 THEN 'unequal'
             WHEN s.fingerprint IS DISTINCT FROM ledger_entry_fingerprint(e) THEN 'changed' END AS problem,
        e.amount_base_cents AS amount,
        CASE WHEN s.owed IS DISTINCT FROM -e.amount_base_cents THEN -s.owed ELSE s.total END AS other
      FROM ledger_entries e LEFT JOIN sides s ON s.entry_id = e.id
      WHERE e.brand_id = ${brandId} OR s.brand_id = ${brandId}
      UNION ALL
      SELECT s.entry_id, s.affiliate_id, NULL, 'orphan', NULL, -s.owed FROM sides s
      WHERE s.brand_id = ${brandId} AND NOT EXISTS (SELECT 1 FROM ledger_entries e WHERE e.id = s.entry_id))
    SELECT x.ref, x.affiliate_id AS partner_id, ${PARTNER}, x.problem, x.amount, x.other,
           COUNT(*) OVER ()::int AS total
    FROM x WHERE x.problem IS NOT NULL ORDER BY x.created_at DESC NULLS FIRST LIMIT ${MAX_ROWS}`;
  const say: Record<Row['problem'], (r: Row) => DifferenceRow> = {
    missing: (r) => ({ what: 'This movement has no second side', expected: r.amount, found: 0 }),
    amount: (r) => ({
      what: 'The amount of this movement was changed after it was written',
      expected: num(r.other),
      found: r.amount,
    }),
    unequal: (r) => ({
      what: 'The two sides of this movement do not add up to zero',
      expected: 0,
      found: num(r.other),
    }),
    changed: (r) => ({
      what: 'This movement was changed after it was written (its partner, kind, date, note or what it is for)',
      expected: r.amount,
      found: r.amount,
    }),
    orphan: (r) => ({ what: 'This movement was deleted from the ledger', expected: num(r.other), found: 0 }),
  };
  return result(
    'two_sides',
    n,
    rows[0]?.total ?? 0,
    rows.map((r) => ({ ...say[r.problem](r), ...who(r) })),
  );
}

async function balances(tx: Tx, brandId: string): Promise<IntegrityResult> {
  const rows = await tx.$queryRaw<(Named & { books: bigint; balance: bigint; total: number })[]>`
    WITH x AS (
      SELECT COALESCE(e.affiliate_id, p.affiliate_id) AS affiliate_id,
             COALESCE(e.balance, 0) AS balance, COALESCE(p.books, 0) AS books
      FROM (SELECT affiliate_id, SUM(amount_base_cents) AS balance FROM ledger_entries
            WHERE brand_id = ${brandId} GROUP BY 1) e
      FULL JOIN (SELECT affiliate_id, -SUM(amount_base_cents) AS books FROM ledger_postings
            WHERE brand_id = ${brandId} AND account = 'OWED_TO_PARTNERS' GROUP BY 1) p
        ON p.affiliate_id = e.affiliate_id)
    SELECT x.affiliate_id AS ref, x.affiliate_id AS partner_id, ${PARTNER}, x.books, x.balance,
           COUNT(*) OVER ()::int AS total
    FROM x WHERE x.balance <> x.books ORDER BY ABS(x.balance - x.books) DESC LIMIT ${MAX_ROWS}`;
  const [{ n }] = await tx.$queryRaw<{ n: number }[]>`
    SELECT COUNT(DISTINCT affiliate_id)::int AS n FROM ledger_entries WHERE brand_id = ${brandId}`;
  return result(
    'balances',
    n,
    rows[0]?.total ?? 0,
    rows.map((r) => ({
      what: 'The partner’s balance differs from what the books say we owe',
      expected: num(r.books),
      found: num(r.balance),
      ...who(r),
    })),
  );
}

async function commissions(tx: Tx, brandId: string): Promise<IntegrityResult> {
  const rows = await tx.$queryRaw<
    (Named & { status: string; expected: bigint; found: bigint; total: number })[]
  >`
    WITH x AS (
      SELECT c.id, c.affiliate_id, c.status::text, c.created_at,
             CASE WHEN c.status IN ('APPROVED', 'PAID') THEN c.amount_cents - c.reversed_cents ELSE 0 END AS expected,
             COALESCE(l.found, 0) AS found
      FROM commissions c
      LEFT JOIN (SELECT commission_id, SUM(amount_base_cents) AS found FROM ledger_entries
                 WHERE commission_id IS NOT NULL GROUP BY 1) l ON l.commission_id = c.id
      WHERE c.brand_id = ${brandId})
    SELECT x.id AS ref, x.affiliate_id AS partner_id, ${PARTNER}, x.status, x.expected, x.found,
           COUNT(*) OVER ()::int AS total
    FROM x WHERE x.expected <> x.found ORDER BY x.created_at DESC LIMIT ${MAX_ROWS}`;
  const n = await tx.commission.count({ where: { brandId } });
  return result(
    'commissions',
    n,
    rows[0]?.total ?? 0,
    rows.map((r) => ({
      what: `A commission that is ${r.status.toLowerCase().replaceAll('_', ' ')} has a different amount in the ledger`,
      expected: num(r.expected),
      found: num(r.found),
      ...who(r),
    })),
  );
}

async function payments(tx: Tx, brandId: string): Promise<IntegrityResult> {
  const rows = await tx.$queryRaw<
    (Named & {
      problem: 'ledger' | 'parts' | 'invoice';
      expected: bigint | null;
      found: bigint;
      total: number;
    })[]
  >`
    WITH p AS (
      SELECT p.id, p.affiliate_id, p.status::text, p.amount_base_cents, p.created_at,
        (SELECT COUNT(*) FROM payment_parts x WHERE x.payment_id = p.id) AS parts,
        (SELECT COALESCE(SUM(x.amount_base_cents), 0) FROM payment_parts x WHERE x.payment_id = p.id) AS planned,
        (SELECT COALESCE(SUM(x.amount_base_cents), 0) FROM payment_parts x
          WHERE x.payment_id = p.id AND x.status = 'PAID') AS sent,
        (SELECT -COALESCE(SUM(e.amount_base_cents), 0) FROM ledger_entries e
          WHERE e.payment_id = p.id AND e.type IN ('PAYMENT', 'PAYMENT_CANCELLED')) AS ledger,
        (SELECT SUM(i.amount_base_cents) FROM invoices i
          WHERE i.payment_id = p.id AND i.status = 'ISSUED') AS invoiced
      FROM payments p WHERE p.brand_id = ${brandId}),
    x AS (
      SELECT id, affiliate_id, created_at, 'ledger' AS problem, sent AS expected, ledger AS found FROM p
        WHERE parts > 0 AND sent <> ledger
      UNION ALL
      SELECT id, affiliate_id, created_at, 'ledger', amount_base_cents, ledger FROM p
        WHERE parts = 0 AND status = 'PAID' AND COALESCE(amount_base_cents, 0) <> ledger
      UNION ALL
      SELECT id, affiliate_id, created_at, 'parts', amount_base_cents, planned FROM p
        WHERE parts > 0 AND status IN ('APPROVED', 'PAID', 'FAILED') AND amount_base_cents <> planned
      UNION ALL
      SELECT id, affiliate_id, created_at, 'invoice', sent, invoiced FROM p
        WHERE parts > 0 AND invoiced IS NOT NULL AND invoiced <> sent)
    SELECT x.id AS ref, x.affiliate_id AS partner_id, ${PARTNER}, x.problem, x.expected, x.found,
           COUNT(*) OVER ()::int AS total
    FROM x ORDER BY x.created_at DESC LIMIT ${MAX_ROWS}`;
  const n = await tx.payment.count({ where: { brandId } });
  const say = {
    ledger: 'What was sent differs from what the ledger took off the balance',
    parts: 'The parts of this payment do not add up to its amount',
    invoice: 'The invoice differs from what was sent',
  };
  return result(
    'payments',
    n,
    rows[0]?.total ?? 0,
    rows.map((r) => ({ what: say[r.problem], expected: num(r.expected), found: num(r.found), ...who(r) })),
  );
}

// ─── Report totals ────────────────────────────────────────────────

const day = (d: Date) => d.toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const measure = new Map(BASE_MEASURES.map((m) => [m.key, m]));

/** The days on which the totals differ: halves the period until single days are left. */
async function wrongDays(prisma: PrismaClient, brandId: string, from: string, to: string, max: number) {
  const out: string[] = [];
  const look = async (a: string, b: string): Promise<void> => {
    if (out.length >= max || (await reconcile(prisma, { from: a, to: b, brandId })).ok) return;
    const n = daysBetween(a, b);
    if (n <= 1) {
      out.push(a);
      return;
    }
    const mid = addDays(a, Math.floor(n / 2));
    await look(a, mid);
    await look(mid, b);
  };
  await look(from, to);
  return out;
}

async function dailyTotals(prisma: PrismaClient, brandId: string, now: Date): Promise<IntegrityResult> {
  // What changed since the last refresh first, so only real differences are left
  await refreshDailyStats(prisma, { now });
  const [span] = await prisma.$queryRaw<{ lo: Date | null }[]>`
    SELECT LEAST((SELECT MIN(day)::timestamp FROM daily_stats WHERE brand_id = ${brandId}),
                 (SELECT MIN(created_at) FROM clicks WHERE brand_id = ${brandId}),
                 (SELECT MIN(occurred_at) FROM events WHERE brand_id = ${brandId}),
                 (SELECT MIN(signed_up_at) FROM traders WHERE brand_id = ${brandId})) AS lo`;
  // Today is still changing while it is read
  const to = localDay(now, await reportTimeZone(prisma, brandId));
  // The first row's UTC day; in the brand's zone it may be the day before
  const from = span?.lo ? addDays(day(span.lo), -1) : to;
  if (from >= to) return result('daily_totals', 0, 0, []);
  const checked = daysBetween(from, to);

  // Differences that cancel out between days would hide in one big total, so month by month
  const bad: string[] = [];
  for (let a = from; a < to && bad.length < MAX_ROWS; ) {
    let b = addDays(a, 31);
    if (b > to) b = to;
    bad.push(...(await wrongDays(prisma, brandId, a, b, MAX_ROWS - bad.length)));
    a = b;
  }
  const rows: DifferenceRow[] = [];
  for (const d of bad) {
    const range = { from: d, to: addDays(d, 1) };
    const { aggregate, raw, differences } = await reconcile(prisma, { ...range, brandId });
    const keys = Object.keys(differences) as BaseMeasureKey[];
    if (!keys.length) continue; // a row arrived in between
    await refreshDailyStats(prisma, { now, range });
    const fixed = (await reconcile(prisma, { ...range, brandId })).ok;
    for (const k of keys.slice(0, 5))
      rows.push({
        what: `${measure.get(k)?.label ?? k} on ${d}`,
        ref: d,
        expected: raw[k],
        found: aggregate[k],
        unit: measure.get(k)?.kind ?? 'count',
        fixed,
      });
  }
  return result('daily_totals', checked, rows.length, rows);
}

// ─── Runs ─────────────────────────────────────────────────────────

export interface IntegrityRun {
  id: string;
  status: 'OK' | 'DIFFERENT' | 'FAILED';
  differences: number;
  results: IntegrityResult[];
}

/** Runs every check for one brand now and stores the result. */
export async function runIntegrityCheck(
  prisma: PrismaClient,
  brandId: string,
  opts: { by?: string; now?: Date; id?: string; only?: IntegrityKey[] } = {},
): Promise<IntegrityRun> {
  const now = opts.now ?? new Date();
  const id =
    opts.id ??
    (
      await prisma.integrityCheck.create({
        data: { brandId, triggeredBy: opts.by ?? 'schedule', startedAt: now },
        select: { id: true },
      })
    ).id;
  const wants = (k: IntegrityKey) => !opts.only || opts.only.includes(k);
  try {
    // One moment in time for all money checks, so a payment made meanwhile is not a difference
    const results = await prisma.$transaction(
      async (tx) => {
        const out: IntegrityResult[] = [];
        if (wants('two_sides')) out.push(await twoSides(tx, brandId));
        if (wants('balances')) out.push(await balances(tx, brandId));
        if (wants('commissions')) out.push(await commissions(tx, brandId));
        if (wants('payments')) out.push(await payments(tx, brandId));
        return out;
      },
      { isolationLevel: 'RepeatableRead', timeout: 10 * 60_000, maxWait: 60_000 },
    );
    if (wants('daily_totals')) results.push(await dailyTotals(prisma, brandId, now));
    const differences = results.reduce((n, r) => n + r.found, 0);
    const status = differences ? 'DIFFERENT' : 'OK';
    await prisma.integrityCheck.update({
      where: { id },
      data: {
        status,
        differences,
        results: results as unknown as Prisma.InputJsonValue,
        finishedAt: new Date(),
      },
    });
    if (differences)
      log.error('the check found differences', {
        brandId,
        differences,
        checks: results.filter((r) => !r.ok).map((r) => r.key),
      });
    return { id, status, differences, results };
  } catch (e) {
    log.error('the check could not finish', e);
    await prisma.integrityCheck.update({
      where: { id },
      data: {
        status: 'FAILED',
        error: (e instanceof Error ? e.message : String(e)).trim().split('\n').at(-1)?.slice(0, 500),
        finishedAt: new Date(),
      },
    });
    return { id, status: 'FAILED', differences: 0, results: [] };
  }
}

/** One at a time, so two workers do not both start the night's check */
const LOCK = 41_040;

/**
 * Claims a run, or null when one is running. With `notSince` (the schedule) also null when tonight's
 * was already made; a night's check that failed is tried again after an hour.
 */
/** How long a check may run before it counts as stopped (its program was stopped or restored) */
const STOPPED_AFTER_MS = 3_600_000;

/**
 * Marks checks still "running" after an hour as stopped. Run when a check is claimed and when
 * System health is read: a check whose program was stopped, or brought back from a backup, would
 * otherwise show as running and keep "Check now" waiting until the next night (step 5.4).
 */
export function endStoppedIntegrityChecks(
  prisma: Pick<PrismaClient, 'integrityCheck'>,
  brandId: string,
  now = new Date(),
) {
  return prisma.integrityCheck.updateMany({
    where: { brandId, status: 'RUNNING', startedAt: { lt: new Date(now.getTime() - STOPPED_AFTER_MS) } },
    data: { status: 'FAILED', error: 'stopped (the program was restarted?)', finishedAt: now },
  });
}

export async function claimIntegrityRun(
  prisma: PrismaClient,
  brandId: string,
  opts: { by: string; now: Date; notSince?: Date },
): Promise<string | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK})`;
    const hourAgo = new Date(opts.now.getTime() - STOPPED_AFTER_MS);
    await endStoppedIntegrityChecks(tx, brandId, opts.now);
    const taken = await tx.integrityCheck.count({
      where: {
        brandId,
        OR: [
          { status: 'RUNNING' },
          ...(opts.notSince
            ? [
                {
                  triggeredBy: 'schedule',
                  status: { not: 'FAILED' as const },
                  startedAt: { gte: opts.notSince },
                },
                { triggeredBy: 'schedule', status: 'FAILED' as const, startedAt: { gte: hourAgo } },
              ]
            : []),
        ],
      },
    });
    if (taken) return null;
    const row = await tx.integrityCheck.create({
      data: { brandId, triggeredBy: opts.by, startedAt: opts.now },
      select: { id: true },
    });
    return row.id;
  });
}

/** The worker: once a night, from this UTC hour, for every brand. */
export async function runDueIntegrityChecks(
  prisma: PrismaClient,
  opts: { hourUtc: number; now?: Date },
): Promise<IntegrityRun[]> {
  const now = opts.now ?? new Date();
  const due = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), opts.hourUtc));
  if (now < due) return [];
  const out: IntegrityRun[] = [];
  for (const b of await prisma.brand.findMany({ select: { id: true } })) {
    const id = await claimIntegrityRun(prisma, b.id, { by: 'schedule', now, notSince: due });
    if (id) out.push(await runIntegrityCheck(prisma, b.id, { id, now }));
  }
  if (out.length)
    await prisma.integrityCheck.deleteMany({
      where: { status: 'OK', startedAt: { lt: new Date(now.getTime() - 400 * 86_400_000) } },
    });
  return out;
}

/** What each account of the books adds up to. All accounts together are always 0. */
export async function ledgerAccounts(prisma: PrismaClient, brandId: string) {
  const rows = await prisma.ledgerPosting.groupBy({
    by: ['account'],
    where: { brandId },
    _sum: { amountBaseCents: true },
  });
  return Object.fromEntries(rows.map((r) => [r.account, r._sum.amountBaseCents ?? 0])) as Partial<
    Record<(typeof rows)[number]['account'], number>
  >;
}
