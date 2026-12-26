/** Cancel a scheduled trader move (TRK-13) before it is applied. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'data.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const { id } = await params;
  const done = await prisma.scheduledReassignment.updateMany({
    where: { id, appliedAt: null, cancelledAt: null },
    data: { cancelledAt: new Date() },
  });
  if (!done.count)
    return NextResponse.json({ error: 'Not found, or already applied or cancelled' }, { status: 404 });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'trader.reassign_cancelled',
    objectType: 'scheduled_reassignment',
    objectId: id,
  });
  return NextResponse.json({ ok: true });
}
