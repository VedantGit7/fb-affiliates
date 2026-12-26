/** How often an affiliate is paid (SPEC FIN-2): monthly (default), weekly or ad hoc. */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { frequencySchema } from '@/lib/payments';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function PATCH(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.approve');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = frequencySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Choose MONTHLY, WEEKLY or ADHOC' }, { status: 400 });
  const { affiliateId, frequency } = parsed.data;
  const outside = await denyOutOfScope(request, affiliateId);
  if (outside) return outside;
  const before = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: { paymentFrequency: true },
  });
  if (!before) return NextResponse.json({ error: 'Affiliate not found' }, { status: 404 });
  await prisma.affiliate.update({ where: { id: affiliateId }, data: { paymentFrequency: frequency } });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'affiliate.payment_frequency',
    objectType: 'affiliate',
    objectId: affiliateId,
    payload: { from: before.paymentFrequency, to: frequency },
  });
  return NextResponse.json({ affiliateId, frequency });
}
