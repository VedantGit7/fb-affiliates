/** One self-billing invoice as a PDF (FIN-7). */
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { invoicePdfResponse } from '@/lib/invoice-pdf';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'invoices.view');
  if (denied) return denied;
  const { id } = await params;
  const invoice = await prisma.invoice.findFirst({ where: { id, brandId: brandNow() } });
  if (!invoice || !inScope(await visibleAffiliateIds(request), invoice.affiliateId))
    return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
  return invoicePdfResponse(invoice);
}
