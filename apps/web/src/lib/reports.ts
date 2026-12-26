/**
 * The report engine (SPEC REP-1..3, REP-6, REP-7, PRT-6): one engine for the back office and the
 * partner portal. Totals come from daily_stats; "drill down" lists the rows behind a number from
 * the same source queries the totals are built from (@fb/stats), so they always agree.
 *
 * A partner's reports are the same queries limited to their own rows, with only the measures and
 * groupings the catalogue marks for partners; partners open the rows behind their own numbers too
 * (step 2.13), without other partners' names, bot details or anything hidden from them.
 *
 * Column permissions (REP-5): `scope.hidden` holds the measures this audience may not see; they
 * are left out of the columns, values, sorting, rows and exports.
 *
 * Formula KPIs from the KPI dictionary (COM-16) are columns like any measure: worked out per row
 * from its totals, and sorted on in SQL (the formula's parsed tree is turned into SQL; the text is
 * never pasted in).
 */

import { Prisma, type PrismaClient } from '@fb/db';
import { isCountry, normaliseCountry } from '@fb/shared/countries';
import {
  BUILTIN_KPI_KEYS,
  type CheckedKpis,
  computeKpis,
  type FormulaNode,
  KPI_KEY_PATTERN,
  type KpiKind,
} from '@fb/shared/kpi';
import {
  BASE_MEASURES,
  type BaseMeasureKey,
  type BaseTotals,
  COHORT_METRIC_KEYS,
  COMMISSION_KIND_LABELS,
  type CohortMetricKey,
  DIMENSION_KEYS,
  type DimensionKey,
  type DrillSource,
  drillSource,
  emptyTotals,
  MEASURE_KEYS,
  type MeasureKey,
  measure,
  type NamedReport,
  namedReport,
  PARTNER_DIMENSION_KEYS,
  PARTNER_MEASURE_KEYS,
  REPORT_LISTS,
  type ReportList,
  type Totals,
  withDerived,
} from '@fb/shared/reports';
import { addDays, dayBounds, zonedNow } from '@fb/shared/time-zone';
import { type Freshness, reportTimeZone, sourceSql, statsFreshness, tradingDaysSql } from '@fb/stats';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { toCsv } from './csv';
import { activeFormulaKpis, presentKpi } from './kpi-dictionary';
import { resolvePeriod } from './kpis';
import { hideKpis } from './report-columns';

type Db = PrismaClient;

/** In a filter, this value means "none" (no campaign, no sub-ID, no country, no manager). */
export const NONE = '~';

export interface ReportScope {
  /** A partner's own reports */
  affiliateId?: string;
  /** A partner's team member limited to some campaigns (PRT-13) */
  campaignIds?: string[];
  /** Staff limited to some partners (data scope, ROL-3) */
  affiliateIds?: string[];
  /** Measures and KPIs this audience may not see (REP-5) */
  hidden?: ReadonlySet<string>;
}

/** A report this caller may not run, or a question it cannot answer (shown as a 400). */
export class ReportError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const csvList = (v: unknown) =>
  typeof v === 'string'
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : v;
const filterValue = z.string().trim().max(255).optional();
const id = z.string().trim().max(40).optional();

export const reportQuery = z.object({
  report: z.string().max(40).optional(),
  groupBy: z.preprocess(
    csvList,
    z
      .array(z.enum(DIMENSION_KEYS as [DimensionKey, ...DimensionKey[]]))
      .max(2)
      .optional(),
  ),
  // Built-in measures and formula KPIs (checked against the dictionary in resolveReport)
  measures: z.preprocess(csvList, z.array(z.string().regex(KPI_KEY_PATTERN)).max(30).optional()),
  period: z.string().max(20).optional(),
  from: z.string().max(20).optional(),
  to: z.string().max(20).optional(),
  affiliate: z.preprocess(csvList, z.array(z.string().max(40)).max(50).optional()),
  campaign: id,
  s1: filterValue,
  country: z
    .string()
    .trim()
    .refine((s) => s === NONE || isCountry(s), 'Choose a country from the list')
    .transform((s) => (s === NONE ? s : (normaliseCountry(s) as string)))
    .optional(),
  product: id,
  manager: id,
  group: id,
  tag: z.string().trim().toLowerCase().max(32).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
  // Drill down
  measure: z.enum(MEASURE_KEYS as [MeasureKey, ...MeasureKey[]]).optional(),
  list: z.enum(REPORT_LISTS as [ReportList, ...ReportList[]]).optional(),
  // Cohorts (REP-4)
  metric: z.enum(COHORT_METRIC_KEYS as [CohortMetricKey, ...CohortMetricKey[]]).optional(),
  cumulative: z.enum(['0', '1']).optional(),
});
export type ReportQuery = z.infer<typeof reportQuery>;

export function parseReportQuery(sp: URLSearchParams) {
  return reportQuery.safeParse(Object.fromEntries(sp));
}

/** A formula KPI as a report column. */
export interface ReportKpi {
  key: string;
  label: string;
  kind: KpiKind;
  help: string;
  partner: boolean;
}

export interface ResolvedReport {
  report: NamedReport | null;
  groupBy: DimensionKey[];
  /** Built-in measure keys and formula KPI keys */
  measures: string[];
  /** Calendar days in `tz`, `to` not included */
  range: { from: string; to: string; tz: string };
  /** The moments the range starts and ends */
  at: { from: Date; to: Date };
  period: { key: string; label: string; from: string; to: string; timeZone: string };
  sort: { by: string; dir: 'asc' | 'desc' };
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Fills the named report's defaults and keeps only what the scope may see. */
export function resolveReport(
  q: ReportQuery,
  scope: ReportScope,
  now = new Date(),
  kpis: readonly ReportKpi[] = [],
  /** The zone the totals count days in (`reportTimeZone`) */
  tz = 'UTC',
): ResolvedReport {
  const partner = !!scope.affiliateId;
  const named = namedReport(q.report);
  const report = named && (!partner || named.partner) ? named : null;
  const dims = partner ? PARTNER_DIMENSION_KEYS : DIMENSION_KEYS;
  const allowedMeasures: string[] = [
    ...(partner ? PARTNER_MEASURE_KEYS : MEASURE_KEYS),
    ...kpis.filter((k) => !partner || k.partner).map((k) => k.key),
  ].filter((m) => !scope.hidden?.has(m));
  const groupBy = (q.groupBy ?? report?.groupBy ?? ['day']).filter((d) => dims.includes(d));
  const measures = [
    ...new Set<string>(
      q.measures?.length ? q.measures : report?.measures.length ? report.measures : DEFAULT_MEASURES,
    ),
  ].filter((m) => allowedMeasures.includes(m));
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries({ period: q.period, from: q.from, to: q.to })) if (v) sp.set(k, v);
  const p = resolvePeriod(sp, zonedNow(now, tz));
  const range = { from: dayOf(p.period.from), to: dayOf(p.period.to) };
  const sortKeys = new Set<string>([...groupBy, ...measures]);
  const fallback = report?.sort ?? { by: groupBy[0] ?? 'clicks', dir: 'desc' as const };
  const sort =
    q.sort && sortKeys.has(q.sort)
      ? { by: q.sort, dir: q.dir ?? 'desc' }
      : sortKeys.has(fallback.by)
        ? fallback
        : { by: groupBy[0] ?? measures[0] ?? 'clicks', dir: 'desc' as const };
  return {
    report,
    groupBy: groupBy.length ? groupBy : ['day'],
    measures: measures.length ? measures : DEFAULT_MEASURES.filter((m) => allowedMeasures.includes(m)),
    range: { ...range, tz },
    at: dayBounds(range.from, range.to, tz),
    period: { key: p.key, label: p.label, ...range, timeZone: tz },
    sort,
  };
}

export const DEFAULT_MEASURES: MeasureKey[] = [
  'clicks',
  'signups',
  'firstPurchases',
  'purchases',
  'netRevenueCents',
  'commissionCents',
];

// ── SQL pieces ──

const raw = (s: string) => Prisma.raw(s);

/** How each grouping reads a daily_stats row (alias d) joined to its partner (alias a). */
function groupExpr(dim: DimensionKey, alias = 'd'): Prisma.Sql {
  switch (dim) {
    case 'day':
      return raw(`to_char(${alias}.day, 'YYYY-MM-DD')`);
    case 'week':
      return raw(`to_char(date_trunc('week', ${alias}.day), 'YYYY-MM-DD')`);
    case 'month':
      return raw(`to_char(date_trunc('month', ${alias}.day), 'YYYY-MM')`);
    case 'affiliate':
      return raw(`${alias}.affiliate_id`);
    case 'campaign':
      return raw(`${alias}.campaign_id`);
    case 's1':
      return raw(`${alias}.s1`);
    case 'country':
      return raw(`${alias}.country`);
    case 'product':
      return raw(`${alias}.product_id`);
    case 'manager':
      return raw(`COALESCE(a.manager_id, '')`);
  }
}

const sumOf = (m: (typeof BASE_MEASURES)[number]) =>
  raw(`COALESCE(SUM(d."${m.column}"), 0)::bigint AS "${m.key}"`);

/** Derived measures as SQL over the summed columns (for sorting). */
const c = (k: BaseMeasureKey) => `"${k}"`;
const div = (a: string, b: string) => `COALESCE((${a})::float8 / NULLIF(${b}, 0), 0)`;
const DERIVED_SQL: Record<string, string> = {
  netRevenueCents: `(${c('revenueCents')} - ${c('refundCents')})`,
  commissionCents: `(${c('earnedCents')} - ${c('reversedCents')})`,
  clickRate: div(c('bannerClicks'), c('impressions')),
  conversionRate: div(c('signups'), c('uniqueClicks')),
  firstPurchaseRate: div(c('firstPurchases'), c('signups')),
  epcCents: div(`${c('earnedCents')} - ${c('reversedCents')}`, c('clicks')),
  averageOrderCents: div(c('revenueCents'), c('purchases')),
  refundRate: div(`${c('refunds')} + ${c('chargebacks')}`, c('purchases')),
  passRate: div(c('passes'), `${c('passes')} + ${c('fails')}`),
  fundedRate: div(c('funded'), c('firstPurchases')),
  netAfterCostsCents: `(${c('revenueCents')} - ${c('refundCents')} - ${c('traderPayoutCents')} - ${c('paymentFeeCents')})`,
};

/** A formula KPI as SQL over the summed columns, built from its parsed tree (never its text). */
function formulaSql(n: FormulaNode, ref: (key: string) => string): string {
  switch (n.k) {
    case 'num':
      return Number.isFinite(n.v) ? `(${n.v})::float8` : '0::float8';
    case 'ref':
      return ref(n.name);
    case 'neg':
      return `(-${formulaSql(n.a, ref)})`;
    case 'bin': {
      const a = formulaSql(n.a, ref);
      const b = formulaSql(n.b, ref);
      return n.op === '/' ? div(a, b) : `((${a})::float8 ${n.op} (${b})::float8)`;
    }
    case 'call': {
      const args = n.args.map((a) => formulaSql(a, ref));
      switch (n.fn) {
        case 'min':
          return `LEAST(${args.join(', ')})`;
        case 'max':
          return `GREATEST(${args.join(', ')})`;
        case 'abs':
          return `ABS(${args[0]})`;
        case 'round':
          return `ROUND((${args[0]})::numeric)::float8`;
        case 'floor':
          return `FLOOR(${args[0]})`;
        case 'ceil':
          return `CEIL(${args[0]})`;
      }
    }
  }
  return '0::float8';
}

function sortExpr(key: string, checked?: CheckedKpis): Prisma.Sql | null {
  const sql = (k: string, depth: number): string | null => {
    if (DERIVED_SQL[k]) return DERIVED_SQL[k] as string;
    if (BASE_MEASURES.some((m) => m.key === k)) return `"${k}"::float8`;
    const f = checked?.order.find((o) => o.key === k);
    if (!f || depth > 20) return null;
    return formulaSql(f.ast, (r) => sql(r, depth + 1) ?? '0::float8');
  };
  const s = sql(key, 0);
  return s ? raw(s) : null;
}

/** The WHERE conditions for the filters, on a row set with the daily_stats key columns. */
function filters(q: ReportQuery, scope: ReportScope, alias: string): Prisma.Sql[] {
  const col = (c: string) => raw(`${alias}.${c}`);
  const value = (v: string) => (v === NONE ? '' : v);
  // Only the brand being worked in (ROL-4); every report joins the partner as `a`
  const out: Prisma.Sql[] = [Prisma.sql`a.brand_id = ${brandNow()}`];
  // Staff data scope and a team member's campaigns narrow every report and drill-down
  if (scope.affiliateIds) out.push(Prisma.sql`${col('affiliate_id')} = ANY(${scope.affiliateIds}::text[])`);
  if (scope.campaignIds) out.push(Prisma.sql`${col('campaign_id')} = ANY(${scope.campaignIds}::text[])`);
  if (scope.affiliateId) out.push(Prisma.sql`${col('affiliate_id')} = ${scope.affiliateId}`);
  else if (q.affiliate?.length) out.push(Prisma.sql`${col('affiliate_id')} = ANY(${q.affiliate}::text[])`);
  if (q.campaign) out.push(Prisma.sql`${col('campaign_id')} = ${value(q.campaign)}`);
  if (q.s1) out.push(Prisma.sql`${col('s1')} = ${value(q.s1)}`);
  if (q.country) out.push(Prisma.sql`${col('country')} = ${value(q.country)}`);
  if (q.product) out.push(Prisma.sql`${col('product_id')} = ${value(q.product)}`);
  if (!scope.affiliateId) {
    if (q.manager)
      out.push(
        q.manager === NONE ? Prisma.sql`a.manager_id IS NULL` : Prisma.sql`a.manager_id = ${q.manager}`,
      );
    if (q.group) out.push(Prisma.sql`a.partner_group_id = ${q.group}`);
    if (q.tag) out.push(Prisma.sql`${q.tag} = ANY(a.tags)`);
  }
  return out;
}

const and = (conds: Prisma.Sql[]) =>
  conds.length ? Prisma.sql`AND ${Prisma.join(conds, ' AND ')}` : Prisma.empty;

function toTotals(row: Record<string, unknown> | undefined): BaseTotals {
  const t = emptyTotals();
  for (const m of BASE_MEASURES) t[m.key] = Number(row?.[m.key] ?? 0);
  return t;
}

// ── Grouped reports ──

/** A row's values: the built-in measures, plus formula KPIs (null when a formula is broken). */
export type ReportValues = Totals & Record<string, number | null>;

export interface ReportRow {
  keys: Partial<Record<DimensionKey, string>>;
  labels: Partial<Record<DimensionKey, string>>;
  values: ReportValues;
}

export interface ReportResult {
  report: string | null;
  groupBy: DimensionKey[];
  measures: string[];
  /** The formula KPIs this scope may add as columns (COM-16) */
  kpis: ReportKpi[];
  period: ResolvedReport['period'];
  sort: ResolvedReport['sort'];
  rows: ReportRow[];
  totals: ReportValues;
  total: number;
  page: number;
  pageSize: number;
  freshness: Freshness;
}

export async function runReport(
  db: Db,
  q: ReportQuery,
  scope: ReportScope,
  now = new Date(),
): Promise<ReportResult> {
  const { rows: kpiRows, checked } = await activeFormulaKpis(db);
  const hidden = hideKpis(new Set(scope.hidden ?? []), checked);
  const kpis: ReportKpi[] = kpiRows
    .filter((k) => !checked.errors[k.key] && !BUILTIN_KPI_KEYS.has(k.key))
    .filter((k) => !scope.affiliateId || k.partner)
    .filter((k) => !hidden.has(k.key))
    .map((k) => {
      const { key, label, kind, help, partner } = presentKpi(k);
      return { key, label, kind, help, partner };
    });
  const r = resolveReport(q, { ...scope, hidden }, now, kpis, await reportTimeZone(db));
  // Only the values this audience may see: partners get partner measures and partner KPIs, and
  // nobody gets a hidden measure (REP-5)
  const visible = scope.affiliateId
    ? new Set<string>([...PARTNER_MEASURE_KEYS, ...kpis.map((k) => k.key)])
    : null;
  const valuesOf = (t: BaseTotals) => {
    const all = computeKpis(withDerived(t), checked);
    return Object.fromEntries(
      Object.entries(all).filter(([key]) => (!visible || visible.has(key)) && !hidden.has(key)),
    ) as ReportValues;
  };
  const where = Prisma.sql`d.day >= ${r.range.from}::date AND d.day < ${r.range.to}::date ${and(filters(q, scope, 'd'))}`;
  const sums = Prisma.join(BASE_MEASURES.map(sumOf), ', ');
  const groups = Prisma.join(
    r.groupBy.map((g, i) => Prisma.sql`${groupExpr(g)} AS ${raw(`g${i}`)}`),
    ', ',
  );
  const groupCols = raw(r.groupBy.map((_, i) => `g${i}`).join(', '));
  const dir = raw(r.sort.dir === 'asc' ? 'ASC' : 'DESC');
  const gi = r.groupBy.indexOf(r.sort.by as DimensionKey);
  const order =
    gi >= 0
      ? Prisma.sql`${raw(`g${gi}`)} ${dir}`
      : Prisma.sql`${sortExpr(r.sort.by, checked) ?? raw('"clicks"')} ${dir} NULLS LAST, ${raw('g0')} ASC`;
  const page = q.page;
  const [rows, [sum], freshness] = await Promise.all([
    db.$queryRaw<Record<string, unknown>[]>`
      SELECT *, COUNT(*) OVER () AS total_rows FROM (
        SELECT ${groups}, ${sums}
        FROM daily_stats d JOIN affiliates a ON a.id = d.affiliate_id
        WHERE ${where}
        GROUP BY ${groupCols}
      ) x
      ORDER BY ${order}
      LIMIT ${q.pageSize} OFFSET ${(page - 1) * q.pageSize}`,
    db.$queryRaw<Record<string, unknown>[]>`
      SELECT ${sums} FROM daily_stats d JOIN affiliates a ON a.id = d.affiliate_id WHERE ${where}`,
    statsFreshness(db),
  ]);
  const keyed = rows.map((row) => ({
    keys: Object.fromEntries(r.groupBy.map((g, i) => [g, String(row[`g${i}`] ?? '')])) as ReportRow['keys'],
    values: valuesOf(toTotals(row)),
  }));
  const labels = await labelsFor(db, r.groupBy, keyed, scope);
  return {
    report: r.report?.key ?? null,
    groupBy: r.groupBy,
    measures: r.measures,
    kpis,
    period: r.period,
    sort: r.sort,
    rows: keyed.map((k) => ({
      ...k,
      labels: Object.fromEntries(r.groupBy.map((g) => [g, labels(g, k.keys[g] ?? '')])),
    })),
    totals: valuesOf(toTotals(sum)),
    total: Number(rows[0]?.total_rows ?? 0),
    page,
    pageSize: q.pageSize,
    freshness,
  };
}

/** Names for the keys on the page: partners, campaigns, products and managers. */
async function labelsFor(
  db: Db,
  groupBy: DimensionKey[],
  rows: { keys: ReportRow['keys'] }[],
  scope: ReportScope,
): Promise<(dim: DimensionKey, key: string) => string> {
  const ids = (dim: DimensionKey) => [
    ...new Set(rows.map((r) => r.keys[dim]).filter((v): v is string => !!v)),
  ];
  const names = new Map<string, string>();
  const has = (d: DimensionKey) => groupBy.includes(d);
  await Promise.all([
    has('affiliate') &&
      db.affiliate
        .findMany({
          where: { id: { in: ids('affiliate') } },
          select: { id: true, referralCode: true, user: { select: { name: true, email: true } } },
        })
        .then((list) => {
          for (const a of list)
            names.set(`affiliate:${a.id}`, `${a.user.name || a.user.email} (${a.referralCode})`);
        }),
    has('campaign') &&
      db.campaign
        .findMany({
          where: { id: { in: ids('campaign') } },
          select: {
            id: true,
            key: true,
            name: true,
            affiliate: { select: { user: { select: { name: true } } } },
          },
        })
        .then((list) => {
          for (const c of list) {
            const label = c.name && c.name !== c.key ? `${c.name} (${c.key})` : c.key;
            names.set(`campaign:${c.id}`, scope.affiliateId ? label : `${label} · ${c.affiliate.user.name}`);
          }
        }),
    has('product') &&
      db.product
        .findMany({ where: { id: { in: ids('product') } }, select: { id: true, name: true } })
        .then((list) => {
          for (const p of list) names.set(`product:${p.id}`, p.name);
        }),
    has('manager') &&
      db.user
        .findMany({ where: { id: { in: ids('manager') } }, select: { id: true, name: true, email: true } })
        .then((list) => {
          for (const u of list) names.set(`manager:${u.id}`, u.name || u.email);
        }),
  ]);
  const none: Partial<Record<DimensionKey, string>> = {
    campaign: 'No campaign',
    s1: 'No sub-ID',
    country: 'Unknown',
    product: 'No product',
    manager: 'No manager',
  };
  return (dim, key) => {
    if (!key) return none[dim] ?? '';
    return (
      names.get(`${dim}:${key}`) ??
      (['campaign', 'product', 'affiliate', 'manager'].includes(dim) ? 'Deleted' : key)
    );
  };
}

// ── Drill down and lists ──

export interface DrillColumn {
  key: string;
  label: string;
  kind: 'text' | 'count' | 'money' | 'date' | 'flag';
  /** Hidden with this measure (REP-5) */
  measure?: string;
  /** Staff only */
  staff?: boolean;
}

export interface DrillResult {
  source: DrillSource | ReportList;
  columns: DrillColumn[];
  rows: Record<string, string | number | boolean | null>[];
  /** Rows counted, up to DRILL_COUNT_CAP; `more` says there are more than that */
  total: number;
  more?: boolean;
  page: number;
  pageSize: number;
  period: ResolvedReport['period'];
  freshness: Freshness;
}

/** A list counts its rows up to this many; past it, pages say "more than" (step 5.3) */
export const DRILL_COUNT_CAP = 10_000;

/** Which rows of a source make up a measure. */
function measureCondition(key: MeasureKey, alias: string): Prisma.Sql {
  const col = (k: BaseMeasureKey) => {
    const m = BASE_MEASURES.find((x) => x.key === k);
    return raw(`${alias}."${m?.column}"`);
  };
  switch (key) {
    case 'netRevenueCents':
      return Prisma.sql`(${col('revenueCents')} <> 0 OR ${col('refundCents')} <> 0)`;
    case 'averageOrderCents':
      return Prisma.sql`${col('purchases')} <> 0`;
    case 'commissionCents':
      return Prisma.sql`${col('earnedCents')} <> 0`;
    case 'lots':
      return Prisma.sql`${col('lotsHundredths')} <> 0`;
    default:
      return BASE_MEASURES.some((m) => m.key === key)
        ? Prisma.sql`${col(key as BaseMeasureKey)} <> 0`
        : Prisma.sql`false`;
  }
}

/** The daily-totals source behind each list of rows. */
const LIST_SOURCE: Partial<Record<ReportList, DrillSource>> = {
  clicks: 'clicks',
  signups: 'signups',
  transactions: 'events',
  commissions: 'commissions',
};

/**
 * The rows behind a measure (REP-1 drill down), or a named list (Clicks, Traders, Transactions,
 * Commissions, Postback log, Payments). Filters and the period are the report's; a time grouping
 * value narrows the period.
 */
export async function drillDown(
  db: Db,
  q: ReportQuery,
  scope: ReportScope,
  now = new Date(),
): Promise<DrillResult> {
  const r = resolveReport(q, scope, now, [], await reportTimeZone(db));
  const partner = !!scope.affiliateId;
  const list = q.measure ? undefined : (q.list ?? namedReport(q.report)?.list);
  if (list === 'postbacks' || list === 'payments') return tableList(db, list, q, scope, r);
  const key: MeasureKey = q.measure ?? (list === 'signups' ? 'signups' : 'clicks');
  if (q.measure && (scope.hidden?.has(key) || (partner && !PARTNER_MEASURE_KEYS.includes(key))))
    throw new ReportError('This number is not shown to you', 403);
  const source = (list && LIST_SOURCE[list]) ?? drillSource(key);
  if (!source) throw new ReportError('This measure has no rows to list');
  const cond =
    list === 'clicks'
      ? partner
        ? Prisma.sql`s.clicks <> 0`
        : Prisma.sql`(s.clicks <> 0 OR s.bot_clicks <> 0)`
      : list === 'transactions'
        ? Prisma.sql`(s.purchases <> 0 OR s.refunds <> 0 OR s.chargebacks <> 0)`
        : list === 'commissions'
          ? Prisma.sql`true`
          : partner && key === 'clicks'
            ? Prisma.sql`s.clicks <> 0`
            : measureCondition(key, 's');
  const page = q.page;
  const rowsOf = Prisma.sql`
    FROM (${sourceSql(source, r.range, scope.affiliateId)}) s JOIN affiliates a ON a.id = s.affiliate_id
    WHERE ${cond} ${and(filters(q, scope, 's'))}`;
  // The page on its own, newest first (an index walk), and the rows counted only up to a cap:
  // numbering every row of a busy month took minutes on a full database (step 5.3)
  const [found, [counted]] = await Promise.all([
    db.$queryRaw<{ ref_id: string }[]>`
      SELECT s.ref_id ${rowsOf}
      ORDER BY s.at DESC, s.ref_id
      LIMIT ${q.pageSize} OFFSET ${(page - 1) * q.pageSize}`,
    db.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*) AS n FROM (SELECT 1 ${rowsOf} LIMIT ${DRILL_COUNT_CAP + 1}) x`,
  ]);
  const ids = found.map((f) => f.ref_id);
  const total = Number(counted?.n ?? 0);
  const { columns, rows } = shownTo(await hydrate(db, source, ids, r.range.tz), scope);
  return {
    source: list ?? source,
    columns,
    rows,
    total: Math.min(total, DRILL_COUNT_CAP),
    more: total > DRILL_COUNT_CAP,
    page,
    pageSize: q.pageSize,
    period: r.period,
    freshness: await statsFreshness(db),
  };
}

/** A commission's type as shown in lists; overrides on a sub-affiliate's commission say so. */
export function commissionKind(kind: string | null, tierLevel: number): string {
  const k = kind ? (COMMISSION_KIND_LABELS[kind] ?? kind.toLowerCase()) : '';
  return tierLevel > 0 ? `Override, level ${tierLevel}${k ? ` (${k})` : ''}` : k;
}

const partnerName = (a: { referralCode: string; user: { name: string | null; email: string } } | null) =>
  a ? `${a.user.name || a.user.email} (${a.referralCode})` : '';
const PARTNER = { select: { referralCode: true, user: { select: { name: true, email: true } } } } as const;
const order = <T extends { id: string }>(ids: string[], list: T[]) => {
  const by = new Map(list.map((x) => [x.id, x]));
  return ids.flatMap((i) => by.get(i) ?? []);
};

async function hydrate(
  db: Db,
  source: DrillSource,
  ids: string[],
  tz: string,
): Promise<{ columns: DrillColumn[]; rows: DrillResult['rows'] }> {
  switch (source) {
    case 'impressions': {
      // A row is a day's count: "<day>|<partner>|<creative>|<campaign>|<country>|<s1>"
      const keys = ids.map((id) => {
        const [day, affiliateId, creativeId, campaignId, country, ...rest] = id.split('|') as [
          string,
          string,
          string,
          string,
          string,
          ...string[],
        ];
        const s1 = rest.join('|');
        return {
          id,
          campaignId,
          where: { day: new Date(`${day}T00:00:00Z`), affiliateId, creativeId, campaignId, country, s1 },
        };
      });
      const [found, campaigns] = await Promise.all([
        db.impressionDay.findMany({
          where: { OR: keys.map((k) => k.where) },
          include: { affiliate: PARTNER, creative: { select: { name: true } } },
        }),
        db.campaign.findMany({
          where: { id: { in: keys.map((k) => k.campaignId).filter(Boolean) } },
          select: { id: true, key: true },
        }),
      ]);
      const campaignKey = new Map(campaigns.map((x) => [x.id, x.key]));
      const day = (d: Date) => d.toISOString().slice(0, 10);
      const list = order(
        ids,
        found.map((r) => ({
          ...r,
          id: [day(r.day), r.affiliateId, r.creativeId, r.campaignId, r.country, r.s1].join('|'),
        })),
      );
      return {
        columns: [
          { key: 'at', label: 'Day', kind: 'date' },
          { key: 'partner', label: 'Partner', kind: 'text' },
          { key: 'creative', label: 'Banner', kind: 'text' },
          { key: 'campaign', label: 'Campaign', kind: 'text' },
          { key: 's1', label: 's1', kind: 'text' },
          { key: 'country', label: 'Country', kind: 'text' },
          { key: 'impressions', label: 'Impressions', kind: 'count', measure: 'impressions' },
        ],
        rows: list.map((r) => ({
          id: r.id,
          at: r.day.toISOString(),
          partner: partnerName(r.affiliate),
          creative: r.creative.name,
          campaign: campaignKey.get(r.campaignId) ?? '',
          s1: r.s1,
          country: r.country,
          impressions: r.impressions,
        })),
      };
    }
    case 'clicks': {
      const list = order(
        ids,
        await db.click.findMany({
          where: { id: { in: ids } },
          include: { affiliate: PARTNER, campaign: { select: { key: true } } },
        }),
      );
      return {
        columns: [
          { key: 'at', label: 'Time', kind: 'date' },
          { key: 'partner', label: 'Partner', kind: 'text' },
          { key: 'campaign', label: 'Campaign', kind: 'text' },
          { key: 's1', label: 's1', kind: 'text' },
          { key: 's2', label: 's2', kind: 'text' },
          { key: 'country', label: 'Country', kind: 'text' },
          { key: 'device', label: 'Device', kind: 'text' },
          { key: 'browser', label: 'Browser', kind: 'text' },
          { key: 'unique', label: 'Unique', kind: 'flag' },
          { key: 'bot', label: 'Bot', kind: 'text', staff: true },
          { key: 'landing', label: 'Landing page', kind: 'text' },
        ],
        rows: list.map((c) => ({
          id: c.id,
          at: c.createdAt.toISOString(),
          partner: partnerName(c.affiliate),
          campaign: c.campaign?.key ?? '',
          s1: c.s1 ?? '',
          s2: c.s2 ?? '',
          country: c.country ?? '',
          device: c.device ?? '',
          browser: c.browser ?? '',
          unique: c.isUnique && !c.isBot,
          bot: c.isBot ? c.botReason || 'yes' : '',
          landing: c.landingUrl ?? '',
        })),
      };
    }
    case 'signups': {
      const [list, money, commission] = await Promise.all([
        db.trader.findMany({
          where: { id: { in: ids } },
          include: {
            affiliate: PARTNER,
            click: { select: { affiliateId: true, s1: true, campaign: { select: { key: true } } } },
          },
        }),
        db.platformEvent.groupBy({
          by: ['traderId', 'type'],
          where: {
            traderId: { in: ids },
            status: 'PROCESSED',
            type: { in: ['PURCHASE', 'RESET', 'REFUND', 'CHARGEBACK'] },
          },
          _count: { _all: true },
          _sum: { netBaseCents: true },
        }),
        db.commission.groupBy({
          by: ['traderId'],
          where: {
            traderId: { in: ids },
            eventId: { not: null },
            status: { notIn: ['REJECTED', 'CANCELLED'] },
          },
          _sum: { amountCents: true, reversedCents: true },
        }),
      ]);
      const of = (traderId: string, types: string[]) =>
        money.filter((m) => m.traderId === traderId && types.includes(m.type));
      return {
        columns: [
          { key: 'at', label: 'Signed up', kind: 'date' },
          { key: 'trader', label: 'Trader', kind: 'text' },
          { key: 'partner', label: 'Partner', kind: 'text' },
          { key: 'how', label: 'How', kind: 'text' },
          { key: 'campaign', label: 'Campaign', kind: 'text' },
          { key: 's1', label: 's1', kind: 'text' },
          { key: 'country', label: 'Country', kind: 'text' },
          { key: 'firstPurchase', label: 'First purchase', kind: 'date' },
          { key: 'purchases', label: 'Purchases', kind: 'count', measure: 'purchases' },
          { key: 'netRevenueCents', label: 'Net sales', kind: 'money', measure: 'netRevenueCents' },
          { key: 'commissionCents', label: 'Commission', kind: 'money', measure: 'commissionCents' },
        ],
        rows: order(ids, list).map((t) => {
          const buys = of(t.id, ['PURCHASE', 'RESET']);
          const back = of(t.id, ['REFUND', 'CHARGEBACK']);
          const c = commission.find((x) => x.traderId === t.id)?._sum;
          // Campaign and sub-ID only while the trader still belongs to the click's partner
          const sameClick = !!t.click && t.click.affiliateId === t.affiliateId;
          return {
            id: t.id,
            at: t.signedUpAt?.toISOString() ?? null,
            trader: `${t.platform} ${t.externalId}`,
            partner: partnerName(t.affiliate),
            how: t.attributionMethod ? t.attributionMethod.toLowerCase().replace('_', ' ') : '',
            campaign: sameClick ? (t.click?.campaign?.key ?? '') : '',
            s1: sameClick ? (t.click?.s1 ?? '') : '',
            country: t.country ?? '',
            firstPurchase: t.firstPurchaseAt?.toISOString() ?? null,
            purchases: buys.reduce((s, m) => s + m._count._all, 0),
            netRevenueCents:
              buys.reduce((s, m) => s + (m._sum.netBaseCents ?? 0), 0) -
              back.reduce((s, m) => s + (m._sum.netBaseCents ?? 0), 0),
            commissionCents: (c?.amountCents ?? 0) - (c?.reversedCents ?? 0),
          };
        }),
      };
    }
    case 'events': {
      const list = order(
        ids,
        await db.platformEvent.findMany({
          where: { id: { in: ids } },
          include: { affiliate: PARTNER, product: { select: { name: true } } },
        }),
      );
      return {
        columns: [
          { key: 'at', label: 'Time', kind: 'date' },
          { key: 'type', label: 'Event', kind: 'text' },
          { key: 'partner', label: 'Partner', kind: 'text' },
          { key: 'trader', label: 'Trader', kind: 'text' },
          { key: 'product', label: 'Product', kind: 'text' },
          { key: 'order', label: 'Order', kind: 'text' },
          { key: 'amount', label: 'Amount', kind: 'text', measure: 'revenueCents' },
          { key: 'netBaseCents', label: 'Net (base)', kind: 'money', measure: 'revenueCents' },
          { key: 'first', label: 'First purchase', kind: 'flag' },
        ],
        rows: list.map((e) => ({
          id: e.id,
          traderId: e.traderId,
          at: e.occurredAt.toISOString(),
          type: e.type.toLowerCase().replace('_', ' '),
          partner: partnerName(e.affiliate),
          trader: e.traderExternalId ?? '',
          product: e.product?.name ?? '',
          order: e.orderId ?? '',
          amount:
            e.amountCents != null ? `${(e.amountCents / 100).toFixed(2)} ${e.currency ?? ''}`.trim() : '',
          netBaseCents: e.netBaseCents,
          first: !!e.isFirstPurchase,
        })),
      };
    }
    case 'commissions':
    case 'reversals': {
      const reversals =
        source === 'reversals'
          ? await db.commissionReversal.findMany({
              where: { id: { in: ids } },
              include: { event: { select: { occurredAt: true, type: true } } },
            })
          : [];
      const commissionIds = source === 'reversals' ? reversals.map((x) => x.commissionId) : ids;
      const list = await db.commission.findMany({
        where: { id: { in: commissionIds } },
        include: {
          affiliate: PARTNER,
          event: { select: { occurredAt: true, type: true, product: { select: { name: true } } } },
          trader: { select: { platform: true, externalId: true } },
        },
      });
      const byId = new Map(list.map((c) => [c.id, c]));
      const columns: DrillColumn[] = [
        { key: 'at', label: source === 'reversals' ? 'Refunded' : 'Sale', kind: 'date' },
        { key: 'partner', label: 'Partner', kind: 'text' },
        { key: 'trader', label: 'Trader', kind: 'text' },
        { key: 'product', label: 'Product', kind: 'text' },
        { key: 'kind', label: 'Type', kind: 'text' },
        { key: 'status', label: 'Status', kind: 'text' },
        {
          key: 'amountCents',
          label: source === 'reversals' ? 'Reversed' : 'Commission',
          kind: 'money',
          measure: source === 'reversals' ? 'reversedCents' : 'earnedCents',
        },
        ...(source === 'commissions'
          ? [{ key: 'reversedCents', label: 'Reversed', kind: 'money', measure: 'reversedCents' } as const]
          : []),
      ];
      const row = (c: (typeof list)[number], at: Date | undefined, amountCents: number, rowId: string) => ({
        id: rowId,
        commissionId: c.id,
        traderId: c.traderId,
        at: (at ?? c.event?.occurredAt ?? c.createdAt).toISOString(),
        partner: partnerName(c.affiliate),
        trader: c.trader ? `${c.trader.platform} ${c.trader.externalId}` : '',
        product: c.event?.product?.name ?? '',
        kind: commissionKind(c.kind, c.tierLevel),
        status: c.status.toLowerCase().replace('_', ' '),
        amountCents,
        reversedCents: c.reversedCents,
      });
      return {
        columns,
        rows:
          source === 'reversals'
            ? order(ids, reversals).flatMap((x) => {
                const c = byId.get(x.commissionId);
                return c ? [row(c, x.event.occurredAt, x.amountCents, x.id)] : [];
              })
            : order(ids, list).map((c) => row(c, undefined, c.amountCents, c.id)),
      };
    }
    case 'trading': {
      // A row is one trading account's day: "<account id>:<YYYY-MM-DD>"
      const keys = ids.map((id) => {
        const at = id.lastIndexOf(':');
        return { id, accountId: id.slice(0, at), day: id.slice(at + 1) };
      });
      const dates = keys.map((k) => k.day).sort();
      const accounts = [...new Set(keys.map((k) => k.accountId))];
      const [days, found] = keys.length
        ? await Promise.all([
            db.$queryRaw<{ account: string; day: Date; trades: bigint; lots: bigint; volume: bigint }[]>`
              SELECT d.trading_account_id AS account, d.day, d.trades, d.lots_hundredths AS lots,
                d.volume_cents AS volume
              FROM ${tradingDaysSql({ from: dates[0] as string, to: addDays(dates.at(-1) as string, 1), tz })} d
              WHERE d.trading_account_id = ANY(${accounts}::text[])
                AND d.day >= ${dates[0]}::date AND d.day <= ${dates.at(-1)}::date`,
            db.tradingAccount.findMany({
              where: { id: { in: accounts } },
              select: {
                id: true,
                externalId: true,
                stage: true,
                product: { select: { name: true } },
                trader: { select: { id: true, platform: true, externalId: true, affiliate: PARTNER } },
              },
            }),
          ])
        : [[], []];
      const account = new Map(found.map((a) => [a.id, a]));
      const byKey = new Map(days.map((d) => [`${d.account}:${d.day.toISOString().slice(0, 10)}`, d]));
      return {
        columns: [
          { key: 'at', label: 'Day', kind: 'date' },
          { key: 'partner', label: 'Partner', kind: 'text' },
          { key: 'trader', label: 'Trader', kind: 'text' },
          { key: 'account', label: 'Trading account', kind: 'text' },
          { key: 'product', label: 'Product', kind: 'text' },
          { key: 'trades', label: 'Trades', kind: 'count', measure: 'trades' },
          { key: 'lots', label: 'Lots', kind: 'text', measure: 'lots' },
          { key: 'volumeCents', label: 'Volume', kind: 'money', measure: 'volumeCents' },
        ],
        rows: keys.flatMap((k) => {
          const d = byKey.get(k.id);
          const a = account.get(k.accountId);
          if (!d || !a) return [];
          return [
            {
              id: k.id,
              traderId: a.trader.id,
              at: d.day.toISOString(),
              partner: partnerName(a.trader.affiliate),
              trader: `${a.trader.platform} ${a.trader.externalId}`,
              account: `${a.externalId}${a.stage ? ` (${a.stage})` : ''}`,
              product: a.product?.name ?? '',
              trades: Number(d.trades),
              lots: (Number(d.lots) / 100).toFixed(2),
              volumeCents: Number(d.volume),
            },
          ];
        }),
      };
    }
  }
}

/** Leaves out the columns (and their values) this audience may not see. */
function shownTo(
  t: { columns: DrillColumn[]; rows: DrillResult['rows'] },
  scope: ReportScope,
): { columns: DrillColumn[]; rows: DrillResult['rows'] } {
  const partner = !!scope.affiliateId;
  const columns = t.columns.filter(
    (c) => !(c.measure && scope.hidden?.has(c.measure)) && !(partner && (c.staff || c.key === 'partner')),
  );
  const keep = new Set([...columns.map((c) => c.key), 'id', 'traderId', 'commissionId']);
  return {
    columns,
    rows: t.rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => keep.has(k)))),
  };
}

/** Partner filters for lists read straight from a table (postbacks, payments). */
function affiliateWhere(q: ReportQuery, scope: ReportScope): Prisma.AffiliateWhereInput & { id?: unknown } {
  const ids: Prisma.StringFilter = {};
  if (scope.affiliateId) ids.equals = scope.affiliateId;
  else if (q.affiliate?.length) ids.in = q.affiliate;
  const where: Prisma.AffiliateWhereInput = {
    ...((ids.equals || ids.in) && { id: ids }),
    ...(!scope.affiliateId && q.manager && { managerId: q.manager === NONE ? null : q.manager }),
    ...(!scope.affiliateId && q.group && { partnerGroupId: q.group }),
    ...(!scope.affiliateId && q.tag && { tags: { has: q.tag } }),
  };
  if (scope.affiliateIds) where.AND = [{ id: { in: scope.affiliateIds } }];
  return where;
}

const PAYMENT_STATUS: Record<string, string> = {
  IN_APPROVAL: 'in approval',
  ON_HOLD: 'on hold',
  APPROVED: 'approved',
  PAID: 'paid',
  FAILED: 'failed',
  CARRIED: 'carried over',
  CANCELLED: 'cancelled',
};

/** Where a postback went, without its query string (which can carry the partner's keys). */
export function destination(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return url.split('?')[0]?.slice(0, 200) ?? '';
  }
}

/** The Postback log and Payments lists (REP-3), read straight from their tables. */
async function tableList(
  db: Db,
  list: 'postbacks' | 'payments',
  q: ReportQuery,
  scope: ReportScope,
  r: ResolvedReport,
): Promise<DrillResult> {
  const range = { gte: r.at.from, lt: r.at.to };
  const affiliate = affiliateWhere(q, scope);
  const skip = (q.page - 1) * q.pageSize;
  const base = {
    page: q.page,
    pageSize: q.pageSize,
    period: r.period,
    freshness: await statsFreshness(db),
  };
  if (list === 'postbacks') {
    const where: Prisma.PostbackDeliveryWhereInput = { createdAt: range, affiliate };
    const [rows, total] = await Promise.all([
      db.postbackDelivery.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: q.pageSize,
        include: { affiliate: PARTNER },
      }),
      db.postbackDelivery.count({ where }),
    ]);
    const t = shownTo(
      {
        columns: [
          { key: 'at', label: 'Time', kind: 'date' },
          { key: 'partner', label: 'Partner', kind: 'text' },
          { key: 'event', label: 'Event', kind: 'text' },
          { key: 'destination', label: 'Sent to', kind: 'text' },
          { key: 'status', label: 'Status', kind: 'text' },
          { key: 'responseCode', label: 'Answer', kind: 'count' },
          { key: 'attempts', label: 'Tries', kind: 'count' },
          { key: 'durationMs', label: 'Time (ms)', kind: 'count' },
          { key: 'error', label: 'Error', kind: 'text' },
          { key: 'test', label: 'Test', kind: 'flag' },
        ],
        rows: rows.map((d) => ({
          id: d.id,
          at: d.createdAt.toISOString(),
          partner: partnerName(d.affiliate),
          event: d.trigger.toLowerCase().replace('_', ' '),
          destination: destination(d.url),
          status: d.status.toLowerCase(),
          responseCode: d.responseCode,
          attempts: d.attempts,
          durationMs: d.durationMs,
          error: d.error ?? '',
          test: d.isTest,
        })),
      },
      scope,
    );
    return { source: 'postbacks', ...t, total, ...base };
  }
  const where: Prisma.PaymentWhereInput = {
    affiliate,
    OR: [{ paidAt: range }, { paidAt: null, createdAt: range }],
  };
  const [rows, total] = await Promise.all([
    db.payment.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip,
      take: q.pageSize,
      include: { affiliate: PARTNER, cycle: { select: { label: true } } },
    }),
    db.payment.count({ where }),
  ]);
  const t = shownTo(
    {
      columns: [
        { key: 'at', label: 'Date', kind: 'date' },
        { key: 'partner', label: 'Partner', kind: 'text' },
        { key: 'cycle', label: 'Cycle', kind: 'text' },
        { key: 'status', label: 'Status', kind: 'text' },
        { key: 'commissionCents', label: 'Commission', kind: 'money', measure: 'commissionCents' },
        { key: 'adjustmentCents', label: 'Adjustments', kind: 'money', measure: 'commissionCents' },
        { key: 'amountCents', label: 'Amount', kind: 'money', measure: 'commissionCents' },
        { key: 'paidAs', label: 'Paid as', kind: 'text', measure: 'commissionCents' },
        { key: 'method', label: 'Method', kind: 'text' },
        { key: 'account', label: 'Account', kind: 'text' },
        { key: 'reference', label: 'Reference', kind: 'text' },
      ],
      rows: rows.map((p) => ({
        id: p.id,
        at: (p.paidAt ?? p.createdAt).toISOString(),
        partner: partnerName(p.affiliate),
        cycle: p.cycle.label,
        status: PAYMENT_STATUS[p.status] ?? p.status.toLowerCase(),
        commissionCents: p.commissionCents,
        adjustmentCents: p.adjustmentCents,
        amountCents: p.amountBaseCents ?? p.commissionCents + p.adjustmentCents,
        paidAs:
          p.payoutCurrency && p.amountPayoutCents != null
            ? `${(p.amountPayoutCents / 100).toFixed(2)} ${p.payoutCurrency}`
            : '',
        method: p.methodKey ?? '',
        account: p.accountPreview ?? '',
        reference: p.reference ?? '',
      })),
    },
    scope,
  );
  return { source: 'payments', ...t, total, ...base };
}

// ── CSV ──

const money = (cents: number) => (cents / 100).toFixed(2);

export function reportCsv(r: ReportResult): string {
  const dims = r.groupBy;
  const info = (k: string) => measure(k) ?? r.kpis.find((x) => x.key === k);
  const ms = r.measures.map(info).filter((m): m is NonNullable<typeof m> => !!m);
  const cell = (k: string, v: ReportValues) => {
    const m = info(k);
    const x = v[k];
    if (x == null) return '';
    return m?.kind === 'money' ? money(x) : m?.kind === 'rate' ? (x * 100).toFixed(2) : x;
  };
  const header = [
    ...dims.flatMap((d) =>
      ['affiliate', 'campaign', 'product', 'manager'].includes(d) ? [d, `${d}_id`] : [d],
    ),
    ...ms.map((m) => (m.kind === 'rate' ? `${m.label} %` : m.label)),
  ];
  const line = (labels: ReportRow['labels'], keys: ReportRow['keys'], v: ReportValues) => [
    ...dims.flatMap((d) =>
      ['affiliate', 'campaign', 'product', 'manager'].includes(d)
        ? [labels[d] ?? '', keys[d] ?? '']
        : [labels[d] ?? keys[d] ?? ''],
    ),
    ...ms.map((m) => cell(m.key, v)),
  ];
  const total = [
    ...dims.flatMap((d, i) =>
      ['affiliate', 'campaign', 'product', 'manager'].includes(d)
        ? [i ? '' : 'Total', '']
        : [i ? '' : 'Total'],
    ),
    ...ms.map((m) => cell(m.key, r.totals)),
  ];
  return toCsv(header, [...r.rows.map((x) => line(x.labels, x.keys, x.values)), total]);
}

export function drillCsv(d: DrillResult): string {
  return toCsv(
    d.columns.map((c) => c.label),
    d.rows.map((row) =>
      d.columns.map((c) => {
        const v = row[c.key];
        if (c.kind === 'money' && typeof v === 'number') return money(v);
        if (c.kind === 'flag') return v ? 'yes' : '';
        return v;
      }),
    ),
  );
}

/** Largest page a CSV export may ask for. */
export const CSV_MAX_ROWS = 10_000;
