/**
 * The reports beyond totals and lists (SPEC REP-3, REP-4): cohorts by sign-up month, sub-affiliate
 * performance and the partner statement; which named reports a caller may open; and every report
 * as a table for export (REP-2).
 *
 * Cohorts count from the source tables with the daily totals' rules (processed events, credited to
 * the trader's partner; commissions on the day of the event that earned them, reversals on the day
 * of the refund), so a cohort's months add up to its traders' rows.
 */
import { Prisma, type PrismaClient } from '@fb/db';
import {
  COHORT_METRICS,
  COHORT_MONTHS,
  type CohortMetricKey,
  type DimensionKey,
  measure,
  NAMED_REPORTS,
  type NamedReport,
  namedReport,
} from '@fb/shared/reports';
import { addDays, zonedNow, zoneLabel } from '@fb/shared/time-zone';
import { type Freshness, reportTimeZone, statsFreshness } from '@fb/stats';
import { brandNow } from '@/lib/brand-context';
import type { ExportTable, ExportValue } from './report-export';
import {
  type DrillResult,
  NONE,
  ReportError,
  type ReportQuery,
  type ReportResult,
  type ReportScope,
  resolveReport,
} from './reports';
import { subTree } from './subs';

type Db = PrismaClient;

// ── Who may open what ──

export interface ReportCaller {
  scope: ReportScope;
  /** Staff permissions, or a partner's portal permissions */
  permissions: ReadonlySet<string>;
  /** A team member limited to some campaigns */
  campaignLimited?: boolean;
}

/** Whether a caller may open a named report: their permissions, column rules and account access. */
export function canOpen(r: NamedReport, c: ReportCaller): boolean {
  const partner = !!c.scope.affiliateId;
  if (partner) {
    if (!r.partner) return false;
    if (r.partnerPermission && !c.permissions.has(r.partnerPermission)) return false;
    if (r.wholeAccount && c.campaignLimited) return false;
  } else if (r.staffPermission && !c.permissions.has(r.staffPermission)) return false;
  return !(r.needs && c.scope.hidden?.has(r.needs));
}

export function openableReports(c: ReportCaller): NamedReport[] {
  return NAMED_REPORTS.filter((r) => canOpen(r, c));
}

/** The named report asked for, refused when the caller may not open it. */
export function requireReport(key: string | undefined, c: ReportCaller): NamedReport | null {
  const r = namedReport(key);
  if (!r) return null;
  if (!canOpen(r, c)) throw new ReportError('You do not have access to this report', 403);
  return r;
}

// ── SQL helpers (the same filter rules as the totals) ──

const raw = (s: string) => Prisma.raw(s);

function traderFilters(q: ReportQuery, scope: ReportScope): Prisma.Sql[] {
  const value = (v: string) => (v === NONE ? '' : v);
  // Only the brand being worked in (ROL-4)
  const out: Prisma.Sql[] = [Prisma.sql`a.brand_id = ${brandNow()}`];
  if (scope.affiliateIds) out.push(Prisma.sql`x.affiliate_id = ANY(${scope.affiliateIds}::text[])`);
  if (scope.campaignIds) out.push(Prisma.sql`x.campaign_id = ANY(${scope.campaignIds}::text[])`);
  if (scope.affiliateId) out.push(Prisma.sql`x.affiliate_id = ${scope.affiliateId}`);
  else if (q.affiliate?.length) out.push(Prisma.sql`x.affiliate_id = ANY(${q.affiliate}::text[])`);
  if (q.campaign) out.push(Prisma.sql`x.campaign_id = ${value(q.campaign)}`);
  if (q.s1) out.push(Prisma.sql`x.s1 = ${value(q.s1)}`);
  if (q.country) out.push(Prisma.sql`x.country = ${value(q.country)}`);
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
const monthsBetween = (later: Prisma.Sql) =>
  Prisma.sql`((EXTRACT(YEAR FROM ${later}) * 12 + EXTRACT(MONTH FROM ${later})) - (EXTRACT(YEAR FROM tr.cohort) * 12 + EXTRACT(MONTH FROM tr.cohort)))::int`;

/** A UTC timestamp column as the local time in the reports' zone, where months start and end. */
const local = (column: string, tz: string) =>
  tz === 'UTC' ? raw(column) : Prisma.sql`(${raw(column)} AT TIME ZONE 'UTC' AT TIME ZONE ${tz}::text)`;

// ── Cohorts (REP-4) ──

export interface CohortRow {
  /** Sign-up month, YYYY-MM */
  cohort: string;
  traders: number;
  /** Per metric, one value per month after sign-up (month 0 first); null for months still to come */
  values: Partial<Record<CohortMetricKey, (number | null)[]>>;
}

export interface CohortResult {
  months: number;
  metrics: CohortMetricKey[];
  rows: CohortRow[];
  totals: { traders: number; values: Partial<Record<CohortMetricKey, number[]>> };
  period: ReturnType<typeof resolveReport>['period'];
  freshness: Freshness;
}

export async function cohortReport(
  db: Db,
  q: ReportQuery,
  scope: ReportScope,
  now = new Date(),
): Promise<CohortResult> {
  const tz = await reportTimeZone(db);
  const r = resolveReport({ ...q, period: q.period ?? '12m' }, scope, now, [], tz);
  const occurred = local('e.occurred_at', tz);
  const earned = local('COALESCE(e.occurred_at, c.earned_at)', tz);
  const refunded = local('re.occurred_at', tz);
  const metrics = COHORT_METRICS.filter((m) => !scope.hidden?.has(m.needs)).map((m) => m.key);
  const product = q.product
    ? Prisma.sql`AND COALESCE(e.product_id, '') = ${q.product === NONE ? '' : q.product}`
    : Prisma.empty;
  const tr = Prisma.sql`
    WITH tr AS (
      SELECT x.id, x.affiliate_id, x.cohort FROM (
        SELECT t.id, t.affiliate_id, COALESCE(k.campaign_id, '') AS campaign_id, COALESCE(k.s1, '') AS s1,
          COALESCE(t.country, k.country, '') AS country, date_trunc('month', ${local('t.signed_up_at', tz)}) AS cohort
        FROM traders t
        LEFT JOIN clicks k ON k.id = t.click_id AND k.affiliate_id = t.affiliate_id
        WHERE t.affiliate_id IS NOT NULL
          AND t.signed_up_at >= ${r.at.from} AND t.signed_up_at < ${r.at.to}
      ) x JOIN affiliates a ON a.id = x.affiliate_id
      WHERE true ${and(traderFilters(q, scope))}
    )`;
  const [traders, events, commissions, reversals, freshness] = await Promise.all([
    db.$queryRaw<{ cohort: string; n: bigint }[]>`${tr}
      SELECT to_char(cohort, 'YYYY-MM') AS cohort, COUNT(*) AS n FROM tr GROUP BY 1`,
    db.$queryRaw<
      { cohort: string; m: number; buyers: bigint; first: bigint; repeat: bigint; net: bigint }[]
    >`${tr}
      SELECT to_char(tr.cohort, 'YYYY-MM') AS cohort, ${monthsBetween(occurred)} AS m,
        COUNT(DISTINCT e.trader_id) FILTER (WHERE e.type IN ('PURCHASE', 'RESET')) AS buyers,
        COUNT(*) FILTER (WHERE e.type = 'PURCHASE' AND e.is_first_purchase IS TRUE) AS first,
        COUNT(*) FILTER (WHERE e.type IN ('PURCHASE', 'RESET') AND e.is_first_purchase IS NOT TRUE) AS repeat,
        COALESCE(SUM(CASE WHEN e.type IN ('PURCHASE', 'RESET') THEN COALESCE(e.net_base_cents, 0)
          ELSE -COALESCE(e.net_base_cents, 0) END), 0)::bigint AS net
      FROM tr JOIN events e ON e.trader_id = tr.id AND e.affiliate_id = tr.affiliate_id
      WHERE e.status = 'PROCESSED' AND e.type IN ('PURCHASE', 'RESET', 'REFUND', 'CHARGEBACK')
        AND ${occurred} >= tr.cohort ${product}
      GROUP BY 1, 2`,
    db.$queryRaw<{ cohort: string; m: number; cents: bigint }[]>`${tr}
      SELECT to_char(tr.cohort, 'YYYY-MM') AS cohort, ${monthsBetween(earned)} AS m,
        COALESCE(SUM(c.amount_cents), 0)::bigint AS cents
      FROM tr JOIN commissions c ON c.trader_id = tr.id AND c.affiliate_id = tr.affiliate_id AND c.tier_level = 0
      LEFT JOIN events e ON e.id = c.event_id
      WHERE (c.event_id IS NOT NULL OR c.earned_at IS NOT NULL) AND c.status NOT IN ('REJECTED', 'CANCELLED')
        AND ${earned} >= tr.cohort ${product}
      GROUP BY 1, 2`,
    db.$queryRaw<{ cohort: string; m: number; cents: bigint }[]>`${tr}
      SELECT to_char(tr.cohort, 'YYYY-MM') AS cohort, ${monthsBetween(refunded)} AS m,
        COALESCE(SUM(x.amount_cents), 0)::bigint AS cents
      FROM tr JOIN commissions c ON c.trader_id = tr.id AND c.affiliate_id = tr.affiliate_id AND c.tier_level = 0
      JOIN events e ON e.id = c.event_id
      JOIN commission_reversals x ON x.commission_id = c.id
      JOIN events re ON re.id = x.event_id
      WHERE c.status NOT IN ('REJECTED', 'CANCELLED') AND ${refunded} >= tr.cohort ${product}
      GROUP BY 1, 2`,
    statsFreshness(db),
  ]);

  const there = zonedNow(now, tz);
  const thisMonth = there.getUTCFullYear() * 12 + there.getUTCMonth();
  const monthIndex = (cohort: string) => {
    const [y, m] = cohort.split('-').map(Number);
    return (y as number) * 12 + (m as number) - 1;
  };
  const months = COHORT_MONTHS;
  const blank = (cohort: string) => {
    const left = thisMonth - monthIndex(cohort);
    return Array.from({ length: months }, (_, i) => (i <= left ? 0 : null));
  };
  const byCohort = new Map<string, CohortRow>();
  for (const t of traders) {
    const row: CohortRow = { cohort: t.cohort, traders: Number(t.n), values: {} };
    for (const k of metrics) row.values[k] = blank(t.cohort);
    byCohort.set(t.cohort, row);
  }
  const add = (cohort: string, m: number, key: CohortMetricKey, v: number) => {
    const cells = byCohort.get(cohort)?.values[key];
    if (!cells || m < 0 || m >= months || cells[m] === null) return;
    cells[m] = (cells[m] ?? 0) + v;
  };
  for (const e of events) {
    add(e.cohort, e.m, 'buyers', Number(e.buyers));
    add(e.cohort, e.m, 'firstPurchases', Number(e.first));
    add(e.cohort, e.m, 'repeatPurchases', Number(e.repeat));
    add(e.cohort, e.m, 'netRevenueCents', Number(e.net));
  }
  for (const c of commissions) add(c.cohort, c.m, 'commissionCents', Number(c.cents));
  for (const x of reversals) add(x.cohort, x.m, 'commissionCents', -Number(x.cents));

  const rows = [...byCohort.values()].sort((a, b) => b.cohort.localeCompare(a.cohort));
  const totals: CohortResult['totals'] = { traders: rows.reduce((s, x) => s + x.traders, 0), values: {} };
  for (const k of metrics)
    totals.values[k] = Array.from({ length: months }, (_, i) =>
      rows.reduce((s, x) => s + (x.values[k]?.[i] ?? 0), 0),
    );
  return { months, metrics, rows, totals, period: r.period, freshness };
}

// ── Sub-affiliate performance (REP-3) ──

export interface SubsResult {
  /** "tree": one partner's sub-affiliates; "masters": every partner with sub-affiliates */
  mode: 'tree' | 'masters';
  partner: string | null;
  columns: DrillResult['columns'];
  rows: DrillResult['rows'];
  totals: Record<string, number>;
  period: ReturnType<typeof resolveReport>['period'];
  freshness: Freshness;
}

const partnerLabel = (a: { referralCode: string; user: { name: string | null; email: string } }) =>
  `${a.user.name || a.user.email} (${a.referralCode})`;

export async function subsReport(
  db: Db,
  q: ReportQuery,
  scope: ReportScope,
  now = new Date(),
): Promise<SubsResult> {
  const r = resolveReport(q, scope, now, [], await reportTimeZone(db));
  // Calendar days, as Dates at 00:00 UTC of the day (lib/subs)
  const range = { from: new Date(`${r.range.from}T00:00:00Z`), to: new Date(`${r.range.to}T00:00:00Z`) };
  const hide = (c: { measure?: string }) => !(c.measure && scope.hidden?.has(c.measure));
  const one = scope.affiliateId ?? (q.affiliate?.length === 1 ? q.affiliate[0] : undefined);
  const freshness = await statsFreshness(db);
  if (one) {
    if (scope.affiliateIds && !scope.affiliateIds.includes(one))
      throw new ReportError('Partner not found', 404);
    const staff = !scope.affiliateId;
    const [subs, who] = await Promise.all([
      subTree(one, range, { staff }),
      db.affiliate.findUnique({
        where: { id: one },
        select: { referralCode: true, user: { select: { name: true, email: true } } },
      }),
    ]);
    // Staff limited to some partners see only the subs they may see
    const shown = scope.affiliateIds ? subs.filter((s) => scope.affiliateIds?.includes(s.id)) : subs;
    const columns = (
      [
        { key: 'sub', label: 'Sub-affiliate', kind: 'text' },
        { key: 'level', label: 'Level', kind: 'count' },
        { key: 'joinedAt', label: 'Joined', kind: 'text' },
        { key: 'status', label: 'Status', kind: 'text' },
        { key: 'signups', label: 'Sign-ups', kind: 'count', measure: 'signups' },
        { key: 'firstPurchases', label: 'First purchases', kind: 'count', measure: 'firstPurchases' },
        { key: 'purchases', label: 'Purchases', kind: 'count', measure: 'purchases' },
        { key: 'netRevenueCents', label: 'Net sales', kind: 'money', measure: 'netRevenueCents' },
        { key: 'overrideCents', label: 'Override earned', kind: 'money', measure: 'overrideCents' },
        ...(staff
          ? [{ key: 'commissionCents', label: 'Their commission', kind: 'money', measure: 'earnedCents' }]
          : []),
      ] as DrillResult['columns']
    ).filter(hide);
    const rows = shown.map((s) => ({
      id: s.id,
      sub: `${s.name} (${s.referralCode})`,
      level: s.depth,
      joinedAt: s.joinedAt.toISOString().slice(0, 10),
      status: s.status.toLowerCase(),
      signups: s.signups,
      firstPurchases: s.firstPurchases,
      purchases: s.purchases,
      netRevenueCents: s.revenueCents,
      overrideCents: s.overrideCents,
      ...(staff && { commissionCents: s.commissionCents ?? 0 }),
    }));
    return {
      mode: 'tree',
      partner: who ? partnerLabel(who) : null,
      ...pick(columns, rows),
      period: r.period,
      freshness,
    };
  }
  // Every partner with sub-affiliates: how many, their results, and the overrides earned on them
  const scoped = scope.affiliateIds;
  const inScope = (col: string) =>
    scoped ? Prisma.sql`AND ${raw(col)} = ANY(${scoped}::text[])` : Prisma.empty;
  const only = q.affiliate?.length
    ? Prisma.sql`AND t.ancestor_id = ANY(${q.affiliate}::text[])`
    : Prisma.empty;
  const rows = await db.$queryRaw<
    {
      id: string;
      subs: bigint;
      direct: bigint;
      signups: bigint;
      first: bigint;
      purchases: bigint;
      net: bigint;
      overrides: bigint;
    }[]
  >`
    WITH t AS (
      SELECT t.ancestor_id, t.descendant_id, t.depth FROM affiliate_tree t
      WHERE t.depth > 0 ${inScope('t.ancestor_id')} ${inScope('t.descendant_id')} ${only}
    ), s AS (
      SELECT t.ancestor_id, SUM(d.signups) AS signups, SUM(d.first_purchases) AS first, SUM(d.purchases) AS purchases,
        SUM(d.revenue_cents - d.refund_cents) AS net
      FROM t JOIN daily_stats d ON d.affiliate_id = t.descendant_id
      WHERE d.day >= ${r.range.from}::date AND d.day < ${r.range.to}::date
      GROUP BY 1
    ), o AS (
      SELECT d.affiliate_id, SUM(d.override_cents) AS overrides FROM daily_stats d
      WHERE d.day >= ${r.range.from}::date AND d.day < ${r.range.to}::date
        AND d.affiliate_id IN (SELECT ancestor_id FROM t)
      GROUP BY 1
    )
    SELECT t.ancestor_id AS id, COUNT(*) AS subs, COUNT(*) FILTER (WHERE t.depth = 1) AS direct,
      COALESCE(MAX(s.signups), 0)::bigint AS signups, COALESCE(MAX(s.first), 0)::bigint AS first,
      COALESCE(MAX(s.purchases), 0)::bigint AS purchases, COALESCE(MAX(s.net), 0)::bigint AS net,
      COALESCE(MAX(o.overrides), 0)::bigint AS overrides
    FROM t LEFT JOIN s ON s.ancestor_id = t.ancestor_id LEFT JOIN o ON o.affiliate_id = t.ancestor_id
    GROUP BY t.ancestor_id
    ORDER BY overrides DESC, subs DESC
    LIMIT 2000`;
  const names = await db.affiliate.findMany({
    where: { id: { in: rows.map((x) => x.id) } },
    select: { id: true, referralCode: true, user: { select: { name: true, email: true } } },
  });
  const label = new Map(names.map((a) => [a.id, partnerLabel(a)]));
  const columns = (
    [
      { key: 'partner', label: 'Partner', kind: 'text' },
      { key: 'subs', label: 'Sub-affiliates', kind: 'count' },
      { key: 'direct', label: 'Direct', kind: 'count' },
      { key: 'signups', label: 'Their sign-ups', kind: 'count', measure: 'signups' },
      { key: 'firstPurchases', label: 'Their first purchases', kind: 'count', measure: 'firstPurchases' },
      { key: 'purchases', label: 'Their purchases', kind: 'count', measure: 'purchases' },
      { key: 'netRevenueCents', label: 'Their net sales', kind: 'money', measure: 'netRevenueCents' },
      { key: 'overrideCents', label: 'Overrides earned', kind: 'money', measure: 'overrideCents' },
    ] as DrillResult['columns']
  ).filter(hide);
  return {
    mode: 'masters',
    partner: null,
    ...pick(
      columns,
      rows.map((x) => ({
        id: x.id,
        partner: label.get(x.id) ?? 'Deleted',
        subs: Number(x.subs),
        direct: Number(x.direct),
        signups: Number(x.signups),
        firstPurchases: Number(x.first),
        purchases: Number(x.purchases),
        netRevenueCents: Number(x.net),
        overrideCents: Number(x.overrides),
      })),
    ),
    period: r.period,
    freshness,
  };
}

/** The shown columns' values, and totals of their numbers (levels left out). */
function pick(columns: DrillResult['columns'], rows: DrillResult['rows']) {
  const keep = new Set(['id', ...columns.map((c) => c.key)]);
  const kept = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => keep.has(k))));
  const totals: Record<string, number> = {};
  for (const c of columns)
    if ((c.kind === 'count' || c.kind === 'money') && c.key !== 'level')
      totals[c.key] = kept.reduce((s, row) => s + (Number(row[c.key]) || 0), 0);
  return { columns, rows: kept, totals };
}

// ── Statement (REP-3, from the ledger: FIN-10) ──

const ENTRY_TYPES: Record<string, string> = {
  COMMISSION: 'Commission',
  SUB_AFFILIATE_COMMISSION: 'Sub-affiliate override',
  ADJUSTMENT: 'Adjustment',
  CLAWBACK: 'Taken back',
  PAYMENT: 'Payment',
  PAYMENT_CANCELLED: 'Payment cancelled',
};

export interface StatementResult {
  partner: string;
  openingCents: number;
  closingCents: number;
  creditsCents: number;
  debitsCents: number;
  columns: DrillResult['columns'];
  rows: DrillResult['rows'];
  total: number;
  page: number;
  pageSize: number;
  period: ReturnType<typeof resolveReport>['period'];
}

export async function statementReport(
  db: Db,
  q: ReportQuery,
  scope: ReportScope,
  now = new Date(),
): Promise<StatementResult> {
  const r = resolveReport(q, scope, now, [], await reportTimeZone(db));
  const id = scope.affiliateId ?? (q.affiliate?.length === 1 ? q.affiliate[0] : undefined);
  if (!id) throw new ReportError('Choose one partner for a statement');
  if (scope.affiliateIds && !scope.affiliateIds.includes(id)) throw new ReportError('Partner not found', 404);
  const who = await db.affiliate.findUnique({
    where: { id },
    select: { referralCode: true, user: { select: { name: true, email: true } } },
  });
  if (!who) throw new ReportError('Partner not found', 404);
  const { statement } = await import('./payments');
  const s = await statement(id, r.at);
  const all = s.entries.map((e) => ({
    id: e.id,
    at: e.at.toISOString(),
    type: ENTRY_TYPES[e.type] ?? e.type,
    detail: e.payment
      ? [e.payment.cycle, e.payment.methodKey, e.payment.reference].filter(Boolean).join(' · ')
      : e.commission
        ? [
            e.commission.kind ? e.commission.kind.toLowerCase().replace('_', ' ') : '',
            e.commission.order ? `order ${e.commission.order}` : '',
          ]
            .filter(Boolean)
            .join(' · ')
        : (e.note ?? ''),
    amountCents: e.amountCents,
    balanceCents: e.balanceCents,
  }));
  const start = (q.page - 1) * q.pageSize;
  return {
    partner: partnerLabel(who),
    openingCents: s.openingCents,
    closingCents: s.closingCents,
    creditsCents: s.entries.reduce((t, e) => t + (e.amountCents > 0 ? e.amountCents : 0), 0),
    debitsCents: s.entries.reduce((t, e) => t + (e.amountCents < 0 ? e.amountCents : 0), 0),
    columns: [
      { key: 'at', label: 'Date', kind: 'date' },
      { key: 'type', label: 'Entry', kind: 'text' },
      { key: 'detail', label: 'Detail', kind: 'text' },
      { key: 'amountCents', label: 'Amount', kind: 'money' },
      { key: 'balanceCents', label: 'Balance', kind: 'money' },
    ],
    rows: all.slice(start, start + q.pageSize),
    total: all.length,
    page: q.page,
    pageSize: q.pageSize,
    period: r.period,
  };
}

// ── Tables for export (REP-2) ──

function subtitle(
  period: { label: string; from: string; to: string; timeZone: string },
  extra?: string | null,
): string {
  const last = addDays(period.to, -1);
  return [`${period.label} (${period.from} to ${last}, ${zoneLabel(period.timeZone)})`, extra]
    .filter(Boolean)
    .join(' · ');
}

export function groupedTable(r: ReportResult, title: string): ExportTable {
  const info = (k: string) => measure(k) ?? r.kpis.find((x) => x.key === k);
  const ms = r.measures.map((k) => ({ k, m: info(k) })).filter((x) => !!x.m);
  const dimLabel: Record<string, string> = {
    day: 'Day',
    week: 'Week',
    month: 'Month',
    affiliate: 'Partner',
    campaign: 'Campaign',
    s1: 'Sub-ID',
    country: 'Country',
    product: 'Product',
    manager: 'Manager',
  };
  const kindOf = (k: string): ExportTable['columns'][number]['kind'] => {
    const m = info(k);
    return m?.kind === 'money'
      ? 'money'
      : m?.kind === 'rate'
        ? 'rate'
        : m?.kind === 'number'
          ? 'number'
          : 'count';
  };
  return {
    title,
    subtitle: subtitle(r.period),
    asOf: r.freshness.asOf ? new Date(r.freshness.asOf).toISOString() : null,
    columns: [
      ...r.groupBy.map((d) => ({ label: dimLabel[d] ?? d, kind: 'text' as const })),
      ...ms.map((x) => ({ label: x.m?.label ?? x.k, kind: kindOf(x.k) })),
    ],
    rows: r.rows.map((row) => [
      ...r.groupBy.map((d: DimensionKey) => row.labels[d] ?? row.keys[d] ?? ''),
      ...ms.map((x) => row.values[x.k] as ExportValue),
    ]),
    footer: [...r.groupBy.map((_, i) => (i ? '' : 'Total')), ...ms.map((x) => r.totals[x.k] as ExportValue)],
  };
}

export function rowsTable(
  d: { columns: DrillResult['columns']; rows: DrillResult['rows']; period: StatementResult['period'] },
  title: string,
  opts: {
    notes?: string[];
    totals?: Record<string, number>;
    extra?: string | null;
    asOf?: string | null;
  } = {},
): ExportTable {
  return {
    title,
    subtitle: subtitle(d.period, opts.extra),
    notes: opts.notes,
    asOf: opts.asOf ?? null,
    columns: d.columns.map((c) => ({ label: c.label, kind: c.kind })),
    rows: d.rows.map((row) => d.columns.map((c) => row[c.key] as ExportValue)),
    ...(opts.totals && {
      footer: d.columns.map((c, i) => (i === 0 ? 'Total' : (opts.totals?.[c.key] ?? ''))),
    }),
  };
}

export function cohortTable(
  c: CohortResult,
  metric: CohortMetricKey,
  running: boolean,
  title: string,
): ExportTable {
  const m = COHORT_METRICS.find((x) => x.key === metric);
  // A trader can buy in several months, so buyers are never added up across months
  const cumulative = running && metric !== 'buyers';
  const kind = m?.kind === 'money' ? 'money' : 'count';
  const run = (cells: (number | null)[] | undefined) => {
    let sum = 0;
    return (cells ?? []).map((v) => {
      if (v === null || !cumulative) return v;
      sum += v;
      return sum;
    });
  };
  return {
    title,
    subtitle: subtitle(
      c.period,
      `${m?.label ?? metric}${cumulative ? ', running total' : ''} by month after sign-up`,
    ),
    asOf: c.freshness.asOf ? new Date(c.freshness.asOf).toISOString() : null,
    columns: [
      { label: 'Signed up', kind: 'text' },
      { label: 'Traders', kind: 'count' },
      ...Array.from({ length: c.months }, (_, i) => ({ label: `Month ${i}`, kind }) as const),
    ],
    rows: c.rows.map((r) => [r.cohort, r.traders, ...run(r.values[metric])]),
    footer: ['Total', c.totals.traders, ...run(c.totals.values[metric])],
  };
}
