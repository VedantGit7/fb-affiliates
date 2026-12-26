/** An advertiser invoice as a PDF (NET-6), as the advertiser downloads it. */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { advertiserInvoicePdfResponse } from '@/lib/advertiser-invoice-pdf';
import { bad } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const invoice = await prisma.advertiserInvoice.findUnique({
    where: { id },
    include: { payments: { orderBy: { receivedAt: 'asc' } } },
  });
  if (!invoice) return bad('Invoice not found', 404);
  return advertiserInvoicePdfResponse(invoice);
}
