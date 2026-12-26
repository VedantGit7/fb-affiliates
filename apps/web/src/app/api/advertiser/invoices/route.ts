/** An advertiser's own invoices (NET-6): what was billed, what it paid and what is open. */
import { invoiceOpenCents } from '@fb/shared/offers';
import { NextResponse } from 'next/server';
import { advertiserRoute } from '@/lib/advertiser-portal';
import { prisma } from '@/lib/prisma';

export const GET = advertiserRoute(async (_request, me) => {
  const invoices = await prisma.advertiserInvoice.findMany({
    where: { advertiserId: me.advertiser.id },
    orderBy: { issuedAt: 'desc' },
    include: { payments: { orderBy: { receivedAt: 'asc' } } },
  });
  return NextResponse.json({
    invoices: invoices.map((i) => ({
      id: i.id,
      number: i.number,
      status: i.status,
      currency: i.currency,
      periodFrom: i.periodFrom,
      periodTo: i.periodTo,
      issuedAt: i.issuedAt,
      dueAt: i.dueAt,
      totalCents: i.totalCents,
      paidCents: i.paidCents,
      openCents: invoiceOpenCents(i),
      overdue: i.status === 'ISSUED' && i.dueAt < new Date(),
      payments: i.payments.map((p) => ({
        amountCents: p.amountCents,
        receivedAt: p.receivedAt,
        reference: p.reference,
      })),
    })),
    openCents: invoices.reduce((s, i) => s + invoiceOpenCents(i), 0),
  });
});
