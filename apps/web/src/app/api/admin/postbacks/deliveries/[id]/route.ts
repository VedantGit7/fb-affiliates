/** Staff resend a partner's postback delivery that failed or was skipped (API-3). */
import { resendDelivery } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const delivery = await prisma.postbackDelivery.findUnique({ where: { id }, select: { affiliateId: true } });
  if (!delivery || !inScope(await visibleAffiliateIds(request), delivery.affiliateId))
    return NextResponse.json({ error: 'Delivery not found' }, { status: 404 });
  const result = await resendDelivery(prisma, id);
  if (!result)
    return NextResponse.json(
      { error: 'Only a failed or skipped delivery of an existing postback can be resent' },
      { status: 409 },
    );
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId as string,
    action: 'POSTBACK_RESENT',
    objectType: 'POSTBACK_DELIVERY',
    objectId: id,
    payload: { affiliateId: delivery.affiliateId, status: result.status },
  });
  return NextResponse.json({ result });
}
