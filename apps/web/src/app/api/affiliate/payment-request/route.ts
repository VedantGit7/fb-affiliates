/**
 * "Request a payment" in the partner portal (FIN-6, P2 step 2.7), when the brand allows it: GET says
 * whether one can be made now and how much is ready; POST makes one. The request is an ad hoc
 * payment of the partner's own and goes through approval like any other, marked "Requested".
 */
import { PaymentError, paymentRequestStatus, requestPayment } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { withAudit } from '@/lib/audit';
import { notifyPaymentRequest } from '@/lib/notify';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  return NextResponse.json(await paymentRequestStatus(prisma, me.affiliate.id));
}

async function handlePOST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  try {
    const r = await requestPayment(prisma, me.affiliate.id);
    await notifyPaymentRequest(me.affiliate.id, r.paymentId);
    return NextResponse.json({ paymentId: r.paymentId }, { status: 201 });
  } catch (e) {
    if (e instanceof PaymentError) return NextResponse.json({ error: e.message }, { status: 409 });
    throw e;
  }
}

export const POST = withAudit('payment.request', 'payment', handlePOST);
