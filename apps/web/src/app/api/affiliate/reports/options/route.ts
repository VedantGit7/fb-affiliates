/** Choices for a partner's report filters (their campaigns, the products on sale), the reports they may open and the measures hidden from them. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { partnerCaller, reportOptions } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.reports.view' });
  if ('response' in me) return me.response;
  const [campaigns, products] = await Promise.all([
    prisma.campaign.findMany({
      where: { affiliateId: me.affiliate.id, ...(me.campaignIds && { id: { in: me.campaignIds } }) },
      select: { id: true, key: true, name: true },
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
    prisma.product.findMany({
      where: { brandId: me.affiliate.brandId, active: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  return NextResponse.json({
    campaigns: campaigns.map((c) => ({
      id: c.id,
      label: c.name && c.name !== c.key ? `${c.name} (${c.key})` : c.key,
    })),
    products: products.map((p) => ({ id: p.id, label: p.name })),
    ...reportOptions(await partnerCaller(me)),
  });
}

export const dynamic = 'force-dynamic';
