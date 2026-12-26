/**
 * The caller's scheduled reports (SPEC REP-2): list them, or schedule the report on screen to be
 * emailed daily, weekly or monthly as CSV, XLSX or PDF. Each person has their own; a report is
 * built with its owner's access when it runs. Needs reports.export.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { checkOpen, staffCaller } from '@/lib/report-http';
import {
  MAX_SCHEDULES_PER_PERSON,
  nextRun,
  presentSchedule,
  scheduleInput,
  scheduleQuery,
} from '@/lib/report-schedules';
import { parseReportQuery, ReportError } from '@/lib/reports';

const FILES = {
  orderBy: { createdAt: 'desc' },
  take: 1,
  select: { id: true, name: true, createdAt: true, rows: true },
} as const;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'reports.export');
  if (denied) return denied;
  const userId = request.headers.get(USER_ID_HEADER) as string;
  const list = await prisma.reportSchedule.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    include: { files: FILES },
  });
  return NextResponse.json({ schedules: list.map(presentSchedule), max: MAX_SCHEDULES_PER_PERSON });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'reports.export');
  if (denied) return denied;
  const userId = request.headers.get(USER_ID_HEADER) as string;
  const parsed = scheduleInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json({ error: i?.message ?? 'Invalid schedule', field: i?.path[0] }, { status: 400 });
  }
  const v = parsed.data;
  const q = scheduleQuery(v.query, v.frequency);
  if ('error' in q) return NextResponse.json({ error: q.error, field: 'query' }, { status: 400 });
  // A partner filter must be partners this person may see
  const ids = await visibleAffiliateIds(request);
  const chosen = new URLSearchParams(q.query).get('affiliate')?.split(',').filter(Boolean) ?? [];
  if (ids && chosen.some((id) => !ids.includes(id)))
    return NextResponse.json({ error: 'Partner not found', field: 'query' }, { status: 404 });
  // Only a report this person may open (permissions and hidden columns)
  const report = parseReportQuery(new URLSearchParams(q.query));
  try {
    if (report.success) checkOpen(report.data, await staffCaller(request, ids));
  } catch (e) {
    if (e instanceof ReportError)
      return NextResponse.json({ error: e.message, field: 'query' }, { status: e.status });
    throw e;
  }
  if ((await prisma.reportSchedule.count({ where: { userId } })) >= MAX_SCHEDULES_PER_PERSON)
    return NextResponse.json(
      { error: `You can have up to ${MAX_SCHEDULES_PER_PERSON} scheduled reports` },
      { status: 409 },
    );
  const dayOfPeriod = v.frequency === 'DAILY' ? null : (v.dayOfPeriod ?? null);
  const s = await prisma.reportSchedule.create({
    data: {
      userId,
      name: v.name,
      query: q.query,
      frequency: v.frequency,
      dayOfPeriod,
      hourUtc: v.hourUtc,
      format: v.format,
      isActive: v.isActive ?? true,
      nextRunAt: nextRun({ frequency: v.frequency, dayOfPeriod, hourUtc: v.hourUtc }, new Date()),
    },
    include: { files: FILES },
  });
  await logAuditAction({
    request,
    action: 'report.scheduled',
    objectType: 'report_schedule',
    objectId: s.id,
    payload: { name: s.name, query: s.query, frequency: s.frequency, format: s.format },
  });
  return NextResponse.json({ schedule: presentSchedule(s) }, { status: 201 });
}

export const dynamic = 'force-dynamic';
