/** "Send now" (SPEC REP-2): builds one of the caller's scheduled reports at once and emails it. */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { runSchedule } from '@/lib/report-schedules';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'reports.export');
  if (denied) return denied;
  const { id } = await params;
  const userId = request.headers.get(USER_ID_HEADER) as string;
  const s = await prisma.reportSchedule.findFirst({ where: { id, userId } });
  if (!s) return NextResponse.json({ error: 'Scheduled report not found' }, { status: 404 });
  // Built with the caller's data scope (the run looks it up again, the same way)
  await visibleAffiliateIds(request);
  const r = await runSchedule(prisma, s, { manual: true });
  if (r.status !== 'sent') return NextResponse.json({ error: r.error, status: r.status }, { status: 409 });
  return NextResponse.json({ sent: true, rows: r.rows, fileId: r.fileId });
}

export const dynamic = 'force-dynamic';
