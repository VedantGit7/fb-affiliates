/**
 * Every partner's postbacks and the delivery log, for staff (SPEC API-2, API-3). Filters:
 * affiliateId, status (of deliveries), test=include.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { affiliateFilter, visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { DELIVERY_STATUSES, deliveryView, postbackView } from '@/lib/postbacks';
import { prisma } from '@/lib/prisma';

const partner = { select: { id: true, referralCode: true, user: { select: { name: true, email: true } } } };
const partnerView = (a: { id: string; referralCode: string; user: { name: string; email: string } }) => ({
  id: a.id,
  name: a.user.name,
  email: a.user.email,
  code: a.referralCode,
});

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  const q = request.nextUrl.searchParams;
  const affiliateId = affiliateFilter(await visibleAffiliateIds(request), q.get('affiliateId')).affiliateId;
  const status = q.get('status');
  const since = new Date(Date.now() - 86_400_000);
  const [postbacks, deliveries, counts] = await Promise.all([
    prisma.postback.findMany({
      where: { affiliateId },
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: { affiliate: partner },
    }),
    prisma.postbackDelivery.findMany({
      where: {
        affiliateId,
        ...(q.get('test') !== 'include' && { isTest: false }),
        ...((DELIVERY_STATUSES as readonly string[]).includes(status ?? '') && {
          status: status as (typeof DELIVERY_STATUSES)[number],
        }),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { affiliate: partner },
    }),
    prisma.postbackDelivery.groupBy({
      by: ['status'],
      where: { affiliateId, isTest: false, createdAt: { gte: since } },
      _count: { _all: true },
    }),
  ]);
  const pending = await prisma.postbackDelivery.count({
    where: { affiliateId, status: 'PENDING', isTest: false },
  });
  const last24h = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));
  return NextResponse.json({
    postbacks: postbacks.map((p) => ({ ...postbackView(p), partner: partnerView(p.affiliate) })),
    deliveries: deliveries.map((d) => ({ ...deliveryView(d), partner: partnerView(d.affiliate) })),
    summary: {
      active: postbacks.filter((p) => p.isActive).length,
      pending,
      sent24h: last24h.SENT ?? 0,
      failed24h: last24h.FAILED ?? 0,
    },
  });
}
