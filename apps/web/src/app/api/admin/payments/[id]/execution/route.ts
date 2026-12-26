/**
 * Sending a payment (SPEC FIN-5): mark it paid with a bank reference or transaction hash, or
 * mark it failed (bounced); the whole payment, or one part of a split payment (partId). Needs
 * payouts.execute, separate from approving.
 */
import { markFailed, markPaid } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { notifySettled } from '@/lib/notify';
import { executionSchema, paymentErrorResponse, paymentInclude, presentPayment } from '@/lib/payments';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'payouts.execute');
  if (denied) return denied;
  const staff = staffContext(request);
  const by = staff?.userId ?? null;
  const { id } = await params;
  const scoped = await prisma.payment.findUnique({ where: { id }, select: { affiliateId: true } });
  if (scoped && !inScope(await visibleAffiliateIds(request), scoped.affiliateId))
    return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
  const parsed = executionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Invalid action', issues: parsed.error.issues }, { status: 400 });
  const a = parsed.data;
  try {
    if (a.action === 'mark_paid')
      await markPaid(prisma, id, { by, reference: a.reference || null, partId: a.partId });
    else await markFailed(prisma, id, a.reason, { by, partId: a.partId });
  } catch (e) {
    return paymentErrorResponse(e);
  }
  await logAuditAction({
    request,
    actorId: by ?? 'unknown',
    action: `payment.${a.action}`,
    objectType: 'payment',
    objectId: id,
    payload: a,
  });
  // The partner hears once the payment is settled (every part paid, or one failed)
  await notifySettled(id);
  const p = await prisma.payment.findUniqueOrThrow({ where: { id }, include: paymentInclude });
  return NextResponse.json({ payment: presentPayment(p) });
}
