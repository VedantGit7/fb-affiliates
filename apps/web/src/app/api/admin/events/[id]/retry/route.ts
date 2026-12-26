/**
 * Processes an event again (e.g. after adding a missing exchange rate or product, or fixing a
 * partner code). Only FAILED and UNATTRIBUTED events; a trader's existing affiliate is kept.
 */
import { processEvent } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const { id } = await params;
  const reset = await prisma.platformEvent.updateMany({
    where: { id, status: { in: ['FAILED', 'UNATTRIBUTED'] } },
    data: { status: 'RECEIVED', error: null, processedAt: null },
  });
  if (!reset.count)
    return NextResponse.json({ error: 'Only failed or unattributed events can be retried' }, { status: 409 });
  const result = await processEvent(prisma, id);
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'event.retry',
    objectType: 'event',
    objectId: id,
    payload: { status: result.status, affiliateId: result.affiliateId },
  });
  return NextResponse.json({ result });
}
