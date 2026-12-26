/**
 * Partner tasks across all partners (SPEC ADM-8; affiliates.view), for Admin → Tasks and the
 * dashboard. Only partners in the caller's data scope.
 *
 * ?assignee=me (default) | all | <staff id>; ?status=OPEN (default) | DONE;
 * ?due=overdue | today | week (due by the end of the next 7 days).
 */
import type { Prisma } from '@fb/db';
import { addDays, dayStart, localDay } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { presentTask, taskSelect } from '@/lib/notes';
import { managerCandidates } from '@/lib/partners';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const me = staffContext(request)?.userId ?? '';
  const sp = request.nextUrl.searchParams;
  const ids = await visibleAffiliateIds(request);
  const now = new Date();
  const zone = await reportTimeZone(prisma);
  const endOfDay = new Date(dayStart(addDays(localDay(now, zone), 1), zone).getTime() - 1);
  const assignee = sp.get('assignee') || 'me';
  const status = sp.get('status') === 'DONE' ? 'DONE' : 'OPEN';
  const due = sp.get('due');

  const base: Prisma.PartnerTaskWhereInput = ids ? { affiliateId: { in: ids } } : {};
  const where: Prisma.PartnerTaskWhereInput = {
    ...base,
    status,
    ...(assignee === 'me'
      ? { OR: [{ assigneeId: me }, { assigneeId: null, createdById: me }] }
      : assignee !== 'all' && { assigneeId: assignee.slice(0, 40) }),
    ...(due === 'overdue' && { dueAt: { lt: now } }),
    ...(due === 'today' && { dueAt: { lte: endOfDay } }),
    ...(due === 'week' && { dueAt: { lte: new Date(endOfDay.getTime() + 7 * 86_400_000) } }),
  };
  const mine: Prisma.PartnerTaskWhereInput = {
    ...base,
    status: 'OPEN',
    OR: [{ assigneeId: me }, { assigneeId: null, createdById: me }],
  };
  const [rows, openMine, overdueMine, staff] = await Promise.all([
    prisma.partnerTask.findMany({
      where,
      orderBy:
        status === 'OPEN'
          ? [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }]
          : [{ completedAt: 'desc' }],
      take: 300,
      select: taskSelect,
    }),
    prisma.partnerTask.count({ where: mine }),
    prisma.partnerTask.count({ where: { ...mine, dueAt: { lt: now } } }),
    managerCandidates(prisma),
  ]);
  return NextResponse.json({
    tasks: rows.map((t) => presentTask(t, now)),
    counts: { openMine, overdueMine },
    staff: staff.map((s) => ({ id: s.id, name: s.name })),
  });
}
