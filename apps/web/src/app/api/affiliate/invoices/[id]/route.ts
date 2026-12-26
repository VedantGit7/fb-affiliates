/** One of the partner's own self-billing invoices as a PDF (FIN-7). */
import { type NextRequest, NextResponse } from 'next/server';
import { invoicePdfResponse } from '@/lib/invoice-pdf';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const invoice = await prisma.invoice.findFirst({ where: { id, affiliateId: me.affiliate.id } });
  if (!invoice) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
  return invoicePdfResponse(invoice);
}
