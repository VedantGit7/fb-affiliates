/** One of the caller's scheduled reports (SPEC REP-2): change it, pause it, or delete it. */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { nextRun, presentSchedule, schedulePatch, scheduleQuery } from '@/lib/report-schedules';

type Ctx = { params: Promise<{ id: string }> };

async function mine(request: NextRequest, id: string) {
  const userId = request.headers.get(USER_ID_HEADER) as string;
  return prisma.reportSchedule.findFirst({ where: { id, userId } });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'reports.export');
  if (denied) return denied;
  const { id } = await params;
  const s = await mine(request, id);
  if (!s) return NextResponse.json({ error: 'Scheduled report not found' }, { status: 404 });
  const parsed = schedulePatch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json({ error: i?.message ?? 'Invalid schedule', field: i?.path[0] }, { status: 400 });
  }
  const v = parsed.data;
  const frequency = v.frequency ?? s.frequency;
  const dayOfPeriod =
    frequency === 'DAILY' ? null : v.dayOfPeriod !== undefined ? v.dayOfPeriod : s.dayOfPeriod;
  if (frequency === 'WEEKLY' && (dayOfPeriod == null || dayOfPeriod > 7))
    return NextResponse.json({ error: 'Choose a day of the week', field: 'dayOfPeriod' }, { status: 400 });
  if (frequency === 'MONTHLY' && dayOfPeriod == null)
    return NextResponse.json(
      { error: 'Choose a day of the month (1 to 28)', field: 'dayOfPeriod' },
      { status: 400 },
    );
  let query = s.query;
  if (v.query !== undefined) {
    const q = scheduleQuery(v.query, frequency);
    if ('error' in q) return NextResponse.json({ error: q.error, field: 'query' }, { status: 400 });
    const ids = await visibleAffiliateIds(request);
    const chosen = new URLSearchParams(q.query).get('affiliate')?.split(',').filter(Boolean) ?? [];
    if (ids && chosen.some((x) => !ids.includes(x)))
      return NextResponse.json({ error: 'Partner not found', field: 'query' }, { status: 404 });
    query = q.query;
  }
  const hourUtc = v.hourUtc ?? s.hourUtc;
  const timing = v.frequency !== undefined || v.dayOfPeriod !== undefined || v.hourUtc !== undefined;
  const resumed = v.isActive === true && !s.isActive;
  const updated = await prisma.reportSchedule.update({
    where: { id },
    data: {
      ...(v.name !== undefined && { name: v.name }),
      ...(v.format !== undefined && { format: v.format }),
      ...(v.isActive !== undefined && { isActive: v.isActive }),
      query,
      frequency,
      dayOfPeriod,
      hourUtc,
      ...((timing || resumed) && { nextRunAt: nextRun({ frequency, dayOfPeriod, hourUtc }, new Date()) }),
      ...(resumed && { lastError: null }),
    },
    include: {
      files: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { id: true, name: true, createdAt: true, rows: true },
      },
    },
  });
  await logAuditAction({
    request,
    action: 'report.schedule_changed',
    objectType: 'report_schedule',
    objectId: id,
    payload: { changed: Object.keys(v) },
  });
  return NextResponse.json({ schedule: presentSchedule(updated) });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'reports.export');
  if (denied) return denied;
  const { id } = await params;
  const s = await mine(request, id);
  if (!s) return NextResponse.json({ error: 'Scheduled report not found' }, { status: 404 });
  // Its files go too: they were made for this schedule
  await prisma.$transaction([
    prisma.reportFile.deleteMany({ where: { scheduleId: id } }),
    prisma.reportSchedule.delete({ where: { id } }),
  ]);
  await logAuditAction({
    request,
    action: 'report.schedule_deleted',
    objectType: 'report_schedule',
    objectId: id,
    payload: { name: s.name },
  });
  return NextResponse.json({ deleted: true });
}

export const dynamic = 'force-dynamic';
