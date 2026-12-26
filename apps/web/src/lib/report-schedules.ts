/**
 * Scheduled reports (SPEC REP-2): a staff member's report emailed to them daily, weekly or monthly
 * as CSV, XLSX or PDF. Each run is built with the owner's access at that moment (permissions, data
 * scope, hidden columns); a schedule stops itself when its owner can no longer export reports.
 * The file is kept 30 days so it can be downloaded again from Reports → Scheduled.
 *
 * The web server runs due schedules once a minute (instrumentation.ts; REPORT_SCHEDULES=off turns
 * it off), and the scheduled AI summaries (lib/ai-reports.ts) with them. Each due schedule is claimed by one server, so several can run side by side.
 */
import type { PrismaClient, ReportFormat, ReportFrequency, ReportSchedule } from '@fb/db';
import { queueEmail } from '@fb/mail';
import { recordJobs } from '@fb/ops';
import { logger } from '@fb/telemetry/log';
import { z } from 'zod';
import { brandNow, withBrand } from '@/lib/brand-context';
import { staffPermissions, visibleAffiliateIdsFor } from './access';
import { hiddenFor } from './report-columns';
import { type ExportFormat, exportBytes, fileStem } from './report-export';
import { endpointOf, reportExport } from './report-http';
import type { ReportCaller } from './report-kinds';
import { parseReportQuery, ReportError } from './reports';

const log = logger('reports');

type Db = PrismaClient;

export const MAX_SCHEDULES_PER_PERSON = 20;
export const FILE_DAYS = 30;
const LOCK_MINUTES = 10;

/** Periods a schedule can use: relative ones (a fixed range would send the same report each time). */
export const SCHEDULE_PERIODS = [
  'yesterday',
  '7d',
  '30d',
  '90d',
  'lastWeek',
  'mtd',
  'lastMonth',
  '12m',
  'ytd',
];
const DEFAULT_PERIOD: Record<ReportFrequency, string> = {
  DAILY: 'yesterday',
  WEEKLY: 'lastWeek',
  MONTHLY: 'lastMonth',
};

const base = {
  name: z.string().trim().min(1, 'Give the schedule a name').max(80),
  query: z.string().trim().max(2000),
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
  dayOfPeriod: z.number().int().min(1).max(28).nullable().optional(),
  hourUtc: z.number().int().min(0).max(23).default(6),
  format: z.enum(['CSV', 'XLSX', 'PDF']).default('XLSX'),
  isActive: z.boolean().optional(),
};

function checkDay(v: { frequency?: ReportFrequency; dayOfPeriod?: number | null }, ctx: z.RefinementCtx) {
  if (v.frequency === 'WEEKLY' && (v.dayOfPeriod == null || v.dayOfPeriod > 7))
    ctx.addIssue({ code: 'custom', path: ['dayOfPeriod'], message: 'Choose a day of the week' });
  if (v.frequency === 'MONTHLY' && v.dayOfPeriod == null)
    ctx.addIssue({ code: 'custom', path: ['dayOfPeriod'], message: 'Choose a day of the month (1 to 28)' });
}

export const scheduleInput = z.object(base).superRefine(checkDay);
export const schedulePatch = z
  .object({ ...base, hourUtc: base.hourUtc.optional(), format: base.format.optional() })
  .partial()
  .superRefine((v, ctx) => {
    if (v.frequency) checkDay(v, ctx);
  });

/**
 * The report part of a schedule, checked and tidied: only report parameters, a relative period
 * (the frequency's natural one when none was chosen). Returns an error message when it is not a
 * report this app knows.
 */
export function scheduleQuery(
  raw: string,
  frequency: ReportFrequency,
): { query: string } | { error: string } {
  const sp = new URLSearchParams(raw.replace(/^\?/, ''));
  for (const k of ['page', 'pageSize', 'format', 'from', 'to']) sp.delete(k);
  const period = sp.get('period');
  if (period === 'custom')
    return { error: 'A scheduled report needs a period like “Last week”, not fixed dates' };
  if (period && !SCHEDULE_PERIODS.includes(period)) return { error: 'Choose a period for the report' };
  if (!period) sp.set('period', DEFAULT_PERIOD[frequency]);
  const parsed = parseReportQuery(sp);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'This report cannot be scheduled' };
  sp.sort();
  return { query: sp.toString() };
}

/** The next time a schedule runs after `after` (UTC). */
export function nextRun(
  s: { frequency: ReportFrequency; dayOfPeriod: number | null; hourUtc: number },
  after: Date,
): Date {
  const y = after.getUTCFullYear();
  const m = after.getUTCMonth();
  const d = after.getUTCDate();
  const at = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm, dd, s.hourUtc));
  if (s.frequency === 'DAILY') {
    const t = at(y, m, d);
    return t > after ? t : at(y, m, d + 1);
  }
  if (s.frequency === 'WEEKLY') {
    const want = s.dayOfPeriod ?? 1; // 1 = Monday
    const today = ((after.getUTCDay() + 6) % 7) + 1;
    const t = at(y, m, d + ((want - today + 7) % 7));
    return t > after ? t : new Date(t.getTime() + 7 * 86_400_000);
  }
  const day = Math.min(s.dayOfPeriod ?? 1, 28);
  const t = at(y, m, day);
  return t > after ? t : at(y, m + 1, day);
}

const EXT: Record<ReportFormat, ExportFormat> = { CSV: 'csv', XLSX: 'xlsx', PDF: 'pdf' };

export type RunOutcome =
  | { status: 'sent'; fileId: string; emailId: string | null; rows: number }
  | { status: 'stopped' | 'failed'; error: string };

/** Who a schedule runs as, with their access now; null with the reason when they no longer may. */
async function ownerCaller(
  db: Db,
  userId: string,
): Promise<{ caller: ReportCaller; user: { email: string; name: string } } | { error: string }> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { role: true, status: true, staffRole: true, staffBrandIds: true, email: true, name: true },
  });
  if (!user || user.role !== 'ADMIN' || user.status !== 'ACTIVE')
    return { error: 'Its owner’s account is not active' };
  const permissions = await staffPermissions(user.staffRole);
  if (!permissions.has('reports.view') || !permissions.has('reports.export'))
    return { error: 'Its owner can no longer export reports' };
  // A schedule reports on its own brand, while its owner still works in it (ROL-4)
  if (user.staffBrandIds.length && !user.staffBrandIds.includes(brandNow()))
    return { error: 'Its owner no longer works in this brand' };
  const ids = await visibleAffiliateIdsFor(userId);
  return {
    caller: {
      scope: {
        ...(ids && { affiliateIds: ids }),
        hidden: await hiddenFor(db, user.staffRole ?? '', brandNow()),
      },
      permissions,
    },
    user: { email: user.email, name: user.name },
  };
}

/**
 * Builds a schedule's report, keeps the file and queues the email. `manual` ("Send now") leaves
 * the next run where it was.
 */
export async function runSchedule(
  db: Db,
  s: ReportSchedule,
  opts: { now?: Date; manual?: boolean } = {},
): Promise<RunOutcome> {
  const now = opts.now ?? new Date();
  const finish = (data: Partial<ReportSchedule>) =>
    db.reportSchedule.update({
      where: { id: s.id },
      data: {
        lockedUntil: null,
        lastRunAt: now,
        ...(!opts.manual && { nextRunAt: nextRun(s, now) }),
        ...data,
      },
    });
  const owner = await ownerCaller(db, s.userId);
  if ('error' in owner) {
    await finish({ isActive: false, lastStatus: 'stopped', lastError: owner.error });
    return { status: 'stopped', error: owner.error };
  }
  const parsed = parseReportQuery(new URLSearchParams(s.query));
  if (!parsed.success) {
    await finish({ isActive: false, lastStatus: 'stopped', lastError: 'The report is no longer valid' });
    return { status: 'stopped', error: 'The report is no longer valid' };
  }
  try {
    const q = parsed.data;
    const format = EXT[s.format];
    const { table, title, rows } = await reportExport(db, q, endpointOf(q), owner.caller, now);
    const bytes = Buffer.from(await exportBytes(table, format));
    const file = await db.reportFile.create({
      data: {
        userId: s.userId,
        scheduleId: s.id,
        name: `${fileStem(s.name)}-${now.toISOString().slice(0, 10)}.${format}`,
        format: s.format,
        rows,
        bytes,
        expiresAt: new Date(now.getTime() + FILE_DAYS * 86_400_000),
      },
      select: { id: true, name: true },
    });
    const emailId = await queueEmail(db, {
      kind: 'scheduled_report',
      to: owner.user.email,
      userId: s.userId,
      data: {
        name: owner.user.name,
        reportName: s.name,
        title,
        period: table.subtitle,
        rows,
        format: s.format,
        fileName: file.name,
        attachmentFileId: file.id,
        url: `/admin/reports?${s.query}`,
      },
      dedupeKey: opts.manual
        ? `report:${s.id}:now:${now.toISOString()}`
        : `report:${s.id}:${s.nextRunAt.toISOString()}`,
      now,
    });
    await finish({ lastStatus: 'sent', lastError: null });
    return { status: 'sent', fileId: file.id, emailId, rows };
  } catch (e) {
    const message = e instanceof Error ? e.message.slice(0, 500) : 'The report could not be built';
    const stop = e instanceof ReportError && e.status === 403;
    await finish({
      lastStatus: stop ? 'stopped' : 'failed',
      lastError: message,
      ...(stop && { isActive: false }),
    });
    return { status: stop ? 'stopped' : 'failed', error: message };
  }
}

/** Runs the schedules that are due (claimed, so another server skips them) and clears old files. */
export async function runDueSchedules(
  db: Db,
  opts: { now?: Date; limit?: number; ids?: string[] } = {},
): Promise<{ ran: number; sent: number; failed: number; stopped: number; filesRemoved: number }> {
  const now = opts.now ?? new Date();
  const only = opts.ids ?? null;
  const claimed = await db.$queryRaw<{ id: string }[]>`
    UPDATE report_schedules SET locked_until = ${new Date(now.getTime() + LOCK_MINUTES * 60_000)}
    WHERE id IN (
      SELECT id FROM report_schedules
      WHERE is_active AND next_run_at <= ${now} AND (locked_until IS NULL OR locked_until < ${now})
        AND (${only}::text[] IS NULL OR id = ANY(${only}::text[]))
      ORDER BY next_run_at LIMIT ${opts.limit ?? 10}
      FOR NO KEY UPDATE SKIP LOCKED
    )
    RETURNING id`;
  const out = { ran: 0, sent: 0, failed: 0, stopped: 0, filesRemoved: 0 };
  for (const { id } of claimed) {
    const s = await db.reportSchedule.findUnique({ where: { id } });
    if (!s) continue;
    // Each report in its own brand (ROL-4)
    const r = await withBrand(s.brandId, () => runSchedule(db, s, { now }));
    out.ran++;
    out[r.status]++;
  }
  out.filesRemoved = (
    await db.reportFile.deleteMany({
      where: { expiresAt: { lt: now }, ...(only && { scheduleId: { in: only } }) },
    })
  ).count;
  return out;
}

export function presentSchedule(
  s: ReportSchedule & { files?: { id: string; name: string; createdAt: Date; rows: number }[] },
) {
  return {
    id: s.id,
    name: s.name,
    query: s.query,
    frequency: s.frequency,
    dayOfPeriod: s.dayOfPeriod,
    hourUtc: s.hourUtc,
    format: s.format,
    isActive: s.isActive,
    nextRunAt: s.nextRunAt,
    lastRunAt: s.lastRunAt,
    lastStatus: s.lastStatus,
    lastError: s.lastError,
    lastFile: s.files?.[0] ?? null,
  };
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Starts the once-a-minute run (one per server process). */
export function startReportScheduler(db: Db) {
  if (timer) return;
  if (process.env.REPORT_SCHEDULES === 'off') {
    void recordJobs(db, [{ job: 'scheduled_reports', off: true }], 60);
    return;
  }
  let busy = false;
  timer = setInterval(() => {
    if (busy) return;
    busy = true;
    const startedAt = new Date();
    runDueSchedules(db)
      // Scheduled AI summaries (AI-1) run in the same minute and count as this job
      .then(async (r) => {
        const ai = await (await import('./ai-reports')).runDueAiSummaries(db);
        // The CRM sync (APP-1) runs on its own interval in the same minute
        const crm = await (await import('./apps')).runDueCrmSyncs(db);
        return r.ran + ai.ran + crm;
      })
      .then(
        (ran) => ({ worked: ran > 0, error: null }),
        (e) => {
          log.warn('scheduled reports failed', e);
          return { worked: false, error: e instanceof Error ? e.message : String(e) };
        },
      )
      // For System health (BEY-22)
      .then((r) =>
        recordJobs(
          db,
          [{ job: 'scheduled_reports', startedAt, ms: Date.now() - startedAt.getTime(), ...r }],
          60,
        ),
      )
      .finally(() => {
        busy = false;
      });
  }, 60_000);
  timer.unref?.();
}
