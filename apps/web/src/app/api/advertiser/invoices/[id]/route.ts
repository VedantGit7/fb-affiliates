/** One of the advertiser's own invoices as a PDF (NET-6). */
import { NextResponse } from 'next/server';
import { advertiserInvoicePdfResponse } from '@/lib/advertiser-invoice-pdf';
import { advertiserRoute } from '@/lib/advertiser-portal';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export const GET = advertiserRoute<Ctx>(async (_request, me, { params }) => {
  const { id } = await params;
  const invoice = await prisma.advertiserInvoice.findFirst({
    where: { id, advertiserId: me.advertiser.id },
    include: { payments: { orderBy: { receivedAt: 'asc' } } },
  });
  if (!invoice) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
  return advertiserInvoicePdfResponse(invoice);
});
