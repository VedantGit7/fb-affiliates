/** The partner's self-billing invoices (FIN-7), newest first. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  const invoices = await prisma.invoice.findMany({
    where: { affiliateId: me.affiliate.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
  });
  return NextResponse.json({
    invoices: invoices.map((i) => ({
      id: i.id,
      number: i.number,
      status: i.status,
      currency: i.currency,
      amountCents: i.amountBaseCents,
      period: i.period,
      issuedAt: i.issuedAt,
      cancelledAt: i.cancelledAt,
      paymentId: i.paymentId,
    })),
  });
}
