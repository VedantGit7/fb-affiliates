/**
 * What every report route does once it knows who is asking (SPEC REP-1..5): read the query, check
 * the caller may open the report, run it, and answer with JSON or an export (CSV, XLSX, PDF).
 * Staff routes and partner routes differ only in the caller they build; the scheduled reports
 * (lib/report-schedules.ts) build their files through `reportExport` too.
 */
import type { PrismaClient } from '@fb/db';
import {
  COHORT_METRICS,
  type CohortMetricKey,
  NAMED_REPORTS,
  type NamedReport,
  namedReport,
} from '@fb/shared/reports';
import { NextResponse } from 'next/server';
import { logAuditAction } from './audit';
import { callerPermissions, STAFF_ROLE_HEADER } from './permissions';
import { prisma } from './prisma';
import { hiddenFor, PARTNER_AUDIENCE } from './report-columns';
import {
  type ExportFormat,
  type ExportTable,
  exportResponse,
  fileStem,
  isExportFormat,
} from './report-export';
import {
  canOpen,
  cohortReport,
  cohortTable,
  groupedTable,
  openableReports,
  type ReportCaller,
  requireReport,
  rowsTable,
  statementReport,
  subsReport,
} from './report-kinds';
import {
  CSV_MAX_ROWS,
  drillCsv,
  drillDown,
  parseReportQuery,
  ReportError,
  type ReportQuery,
  reportCsv,
  runReport,
} from './reports';

export type ReportEndpoint = 'grouped' | 'rows' | 'cohort' | 'subs' | 'statement';

/** A staff caller: their permissions, data scope and their role's hidden columns. */
export async function staffCaller(request: Request, affiliateIds: string[] | null): Promise<ReportCaller> {
  return {
    scope: {
      ...(affiliateIds && { affiliateIds }),
      hidden: await hiddenFor(prisma, request.headers.get(STAFF_ROLE_HEADER) ?? ''),
    },
    permissions: callerPermissions(request),
  };
}

/** A partner caller (or their team member) from requireAffiliate's answer. */
export async function partnerCaller(me: {
  affiliate: { id: string; brandId: string };
  permissions: ReadonlySet<string>;
  campaignIds: string[] | null;
}): Promise<ReportCaller> {
  return {
    scope: {
      affiliateId: me.affiliate.id,
      ...(me.campaignIds && { campaignIds: me.campaignIds }),
      hidden: await hiddenFor(prisma, PARTNER_AUDIENCE, me.affiliate.brandId),
    },
    permissions: me.permissions,
    campaignLimited: !!me.campaignIds,
  };
}

/** Which endpoint a saved query belongs to. */
export function endpointOf(q: ReportQuery): ReportEndpoint {
  if (q.list || q.measure) return 'rows';
  const r = namedReport(q.report);
  if (!r) return 'grouped';
  return r.kind === 'list' ? 'rows' : r.kind === 'grouped' ? 'grouped' : r.kind;
}

const ENDPOINT_REPORT: Partial<Record<ReportEndpoint, string>> = {
  cohort: 'cohorts',
  subs: 'subs',
  statement: 'statement',
};

/** The named report a request is for, checked against the caller; refused when it belongs elsewhere. */
function reportFor(q: ReportQuery, endpoint: ReportEndpoint, c: ReportCaller): NamedReport | null {
  const fixed = ENDPOINT_REPORT[endpoint];
  if (fixed) return requireReport(fixed, c);
  if (endpoint === 'rows' && q.list && !q.measure) {
    const r = NAMED_REPORTS.find((x) => x.list === q.list);
    if (r && !canOpen(r, c)) throw new ReportError('You do not have access to this report', 403);
    return r ?? null;
  }
  const r = namedReport(q.report);
  if (!r) return null;
  // A table of totals the caller may not open falls back to a custom report, as since step 1.9
  if (r.kind === 'grouped') return canOpen(r, c) ? r : null;
  if (endpoint === 'grouped') throw new ReportError('This report is not a table of totals');
  return requireReport(r.key, c);
}

/** Throws a ReportError (403) when the caller may not open the report a query is for. */
export function checkOpen(q: ReportQuery, c: ReportCaller): void {
  reportFor(q, endpointOf(q), c);
}

/** The default cohort metric: net sales, or the first one this caller may see. */
export function cohortMetric(q: ReportQuery, metrics: readonly CohortMetricKey[]): CohortMetricKey {
  if (q.metric && metrics.includes(q.metric)) return q.metric;
  return metrics.includes('netRevenueCents') ? 'netRevenueCents' : (metrics[0] ?? COHORT_METRICS[0].key);
}

/** A report as a table for a file, with its title; `rows` is how many data rows it holds. */
export async function reportExport(
  db: PrismaClient,
  q: ReportQuery,
  endpoint: ReportEndpoint,
  c: ReportCaller,
  now = new Date(),
): Promise<{ table: ExportTable; title: string; rows: number }> {
  const named = reportFor(q, endpoint, c);
  const title = named?.label ?? (endpoint === 'rows' ? 'Rows' : 'Custom report');
  const all = { ...q, page: 1, pageSize: CSV_MAX_ROWS };
  let table: ExportTable;
  switch (endpoint) {
    case 'grouped': {
      const r = await runReport(db, all, c.scope, now);
      table = groupedTable(r, title);
      break;
    }
    case 'rows': {
      const d = await drillDown(db, all, c.scope, now);
      table = rowsTable(d, title, {
        asOf: d.freshness.asOf ? new Date(d.freshness.asOf).toISOString() : null,
      });
      break;
    }
    case 'cohort': {
      const r = await cohortReport(db, all, c.scope, now);
      table = cohortTable(r, cohortMetric(q, r.metrics), q.cumulative === '1', title);
      break;
    }
    case 'subs': {
      const r = await subsReport(db, all, c.scope, now);
      table = rowsTable(r, title, {
        totals: r.totals,
        extra: r.partner,
        asOf: r.freshness.asOf ? new Date(r.freshness.asOf).toISOString() : null,
      });
      break;
    }
    case 'statement': {
      const r = await statementReport(db, all, c.scope, now);
      const m = (cents: number) => (cents / 100).toFixed(2);
      table = rowsTable(r, title, {
        extra: r.partner,
        notes: [
          `Opening balance ${m(r.openingCents)} · added ${m(r.creditsCents)} · taken off ${m(-r.debitsCents)} · closing balance ${m(r.closingCents)}`,
        ],
      });
      break;
    }
  }
  return { table, title, rows: table.rows.length };
}

const jsonError = (e: unknown) =>
  e instanceof ReportError ? NextResponse.json({ error: e.message }, { status: e.status }) : null;

/**
 * Answers a report request. `staff` routes need reports.export for files (audited); partners may
 * export their own reports.
 */
export async function answerReport(
  request: Request,
  endpoint: ReportEndpoint,
  c: ReportCaller,
  opts: { staff: boolean },
): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const format = sp.get('format');
  if (format && !isExportFormat(format))
    return NextResponse.json({ error: 'Choose csv, xlsx or pdf' }, { status: 400 });
  if (format && opts.staff && !c.permissions.has('reports.export'))
    return NextResponse.json(
      { error: 'You do not have permission to do this', code: 'FORBIDDEN', permission: 'reports.export' },
      { status: 403 },
    );
  const parsed = parseReportQuery(sp);
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid report' }, { status: 400 });
  const q = parsed.data;
  try {
    if (format) return await fileAnswer(request, q, endpoint, c, format as ExportFormat, opts);
    return NextResponse.json(await jsonAnswer(q, endpoint, c, opts));
  } catch (e) {
    const answer = jsonError(e);
    if (answer) return answer;
    throw e;
  }
}

async function jsonAnswer(
  q: ReportQuery,
  endpoint: ReportEndpoint,
  c: ReportCaller,
  opts: { staff: boolean },
) {
  reportFor(q, endpoint, c);
  const strip = <T extends { freshness?: { asOf: Date | string | null } }>(r: T) =>
    opts.staff ? r : { ...r, freshness: r.freshness ? { asOf: r.freshness.asOf } : undefined };
  switch (endpoint) {
    case 'grouped':
      return strip(await runReport(prisma, q, c.scope));
    case 'rows':
      return strip(await drillDown(prisma, q, c.scope));
    case 'cohort':
      return strip(await cohortReport(prisma, q, c.scope));
    case 'subs':
      return strip(await subsReport(prisma, q, c.scope));
    case 'statement':
      return statementReport(prisma, q, c.scope);
  }
}

async function fileAnswer(
  request: Request,
  q: ReportQuery,
  endpoint: ReportEndpoint,
  c: ReportCaller,
  format: ExportFormat,
  opts: { staff: boolean },
): Promise<Response> {
  // CSV of totals and rows keeps the layout it had since step 1.9 (ids beside names)
  let csv: string | null = null;
  let title = '';
  let rows = 0;
  let table: ExportTable | null = null;
  if (format === 'csv' && (endpoint === 'grouped' || endpoint === 'rows')) {
    const named = reportFor(q, endpoint, c);
    title = named?.label ?? 'report';
    const all = { ...q, page: 1, pageSize: CSV_MAX_ROWS };
    if (endpoint === 'grouped') {
      const r = await runReport(prisma, all, c.scope);
      csv = reportCsv(r);
      rows = r.rows.length;
    } else {
      const d = await drillDown(prisma, all, c.scope);
      csv = drillCsv(d);
      rows = d.rows.length;
      title = named?.label ?? d.source;
    }
  } else {
    ({ table, title, rows } = await reportExport(prisma, q, endpoint, c));
  }
  if (opts.staff)
    await logAuditAction({
      request,
      action: 'report.export',
      objectType: 'report',
      objectId: q.report ?? q.list ?? endpoint,
      payload: { format, endpoint, period: q.period ?? '30d', rows },
    });
  const stem = `${title}-${new Date().toISOString().slice(0, 10)}`;
  if (csv !== null)
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileStem(stem)}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  return exportResponse(table as ExportTable, format, stem);
}

/** The named reports a caller may open, and the measures hidden from them (for the screens). */
export function reportOptions(c: ReportCaller) {
  return {
    reports: openableReports(c).map((r) => r.key),
    hidden: [...(c.scope.hidden ?? [])],
  };
}
