/**
 * Self-billing invoices (FIN-7): issued by the system when a payment is sent, cancelled and
 * replaced when a paid part bounces. Staff list and download them; nothing is edited here.
 */
import type { InvoiceStatus, Prisma } from '@fb/db';
import { type NextRequest, NextResponse } from 'next/server';
import { affiliateFilter, visibleAffiliateIds } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const PAGE = 50;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'invoices.view');
  if (denied) return denied;
  const sp = new URL(request.url).searchParams;
  const status = sp.get('status');
  if (status && status !== 'ISSUED' && status !== 'CANCELLED')
    return NextResponse.json({ error: 'Unknown status' }, { status: 400 });
  const q = sp.get('q')?.trim().slice(0, 100);
  const where: Prisma.InvoiceWhereInput = {
    brandId: brandNow(),
    ...(status && { status: status as InvoiceStatus }),
    ...affiliateFilter(await visibleAffiliateIds(request), sp.get('affiliateId')),
    ...(q && {
      OR: [
        { number: { contains: q, mode: 'insensitive' } },
        { affiliate: { referralCode: { contains: q, mode: 'insensitive' } } },
        { affiliate: { companyName: { contains: q, mode: 'insensitive' } } },
        { affiliate: { user: { name: { contains: q, mode: 'insensitive' } } } },
        { affiliate: { user: { email: { contains: q, mode: 'insensitive' } } } },
      ],
    }),
  };
  const cursor = sp.get('cursor');
  const [rows, total] = await Promise.all([
    prisma.invoice.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      include: {
        affiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
        payment: { select: { id: true, status: true } },
      },
    }),
    prisma.invoice.count({ where }),
  ]);
  const page = rows.slice(0, PAGE);
  return NextResponse.json({
    total,
    nextCursor: rows.length > PAGE ? page[page.length - 1].id : null,
    invoices: page.map((i) => ({
      id: i.id,
      number: i.number,
      status: i.status,
      currency: i.currency,
      amountCents: i.amountBaseCents,
      feeCents: i.feeCents,
      period: i.period,
      issuedAt: i.issuedAt,
      cancelledAt: i.cancelledAt,
      cancelReason: i.cancelReason,
      supplierName: (i.supplier as { name?: string }).name ?? i.affiliate.user.name,
      affiliate: { id: i.affiliate.id, code: i.affiliate.referralCode, name: i.affiliate.user.name },
      paymentId: i.payment.id,
    })),
  });
}
