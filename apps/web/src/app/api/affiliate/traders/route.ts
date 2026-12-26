/**
 * The partner's traders (replaces Refferq's hand-submitted leads, step 2.1): each trader
 * credited to the partner, how they came (link or promo code, with the campaign and sub-ID), when
 * they signed up and first bought, and their purchases, net sales and the commission earned on
 * them. Traders are other people: only the platform's account ID and country are shown, never an
 * email or name (the platform holds those).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const PAGE_SIZE = 50;

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.traders.view' });
  if ('response' in me) return me.response;
  const affiliateId = me.affiliate.id;
  const url = request.nextUrl;
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const buyers = url.searchParams.get('buyers') === '1';
  const page = Math.max(1, Math.min(10_000, Number(url.searchParams.get('page')) || 1));

  const where = {
    affiliateId,
    ...(q ? { externalId: { contains: q, mode: 'insensitive' as const } } : {}),
    ...(buyers ? { firstPurchaseAt: { not: null } } : {}),
  };
  const [total, traders] = await Promise.all([
    prisma.trader.count({ where }),
    prisma.trader.findMany({
      where,
      orderBy: [{ signedUpAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        platform: true,
        externalId: true,
        country: true,
        attributionMethod: true,
        promoCode: true,
        signedUpAt: true,
        firstPurchaseAt: true,
        createdAt: true,
        click: { select: { s1: true, campaign: { select: { key: true } } } },
      },
    }),
  ]);
  const ids = traders.map((t) => t.id);
  const [events, commissions, held] = ids.length
    ? await Promise.all([
        prisma.platformEvent.groupBy({
          by: ['traderId', 'type'],
          where: {
            traderId: { in: ids },
            affiliateId,
            status: 'PROCESSED',
            type: { in: ['PURCHASE', 'RESET', 'REFUND', 'CHARGEBACK'] },
          },
          _count: { _all: true },
          _sum: { netBaseCents: true },
        }),
        prisma.commission.groupBy({
          by: ['traderId'],
          where: { traderId: { in: ids }, affiliateId, status: { notIn: ['REJECTED', 'CANCELLED'] } },
          _sum: { amountCents: true, reversedCents: true },
        }),
        // Sales held for a check earn once approved (FRD-3, DRM-1); rejected ones never do
        prisma.platformEvent.groupBy({
          by: ['traderId', 'reviewStatus'],
          where: {
            traderId: { in: ids },
            affiliateId,
            status: 'PROCESSED',
            reviewStatus: { in: ['PENDING', 'REJECTED'] },
          },
          _count: { _all: true },
        }),
      ])
    : [[], [], []];

  const totals = new Map(
    ids.map((id) => [id, { purchases: 0, netSalesCents: 0, commissionCents: 0, inReview: 0, rejected: 0 }]),
  );
  for (const h of held) {
    const t = h.traderId ? totals.get(h.traderId) : undefined;
    if (!t) continue;
    if (h.reviewStatus === 'REJECTED') t.rejected = h._count._all;
    else t.inReview = h._count._all;
  }
  for (const e of events) {
    const t = e.traderId ? totals.get(e.traderId) : undefined;
    if (!t) continue;
    const cents = e._sum.netBaseCents ?? 0;
    if (e.type === 'PURCHASE' || e.type === 'RESET') {
      t.purchases += e._count._all;
      t.netSalesCents += cents;
    } else t.netSalesCents -= cents;
  }
  for (const c of commissions) {
    const t = c.traderId ? totals.get(c.traderId) : undefined;
    if (t) t.commissionCents = (c._sum.amountCents ?? 0) - (c._sum.reversedCents ?? 0);
  }

  return NextResponse.json({
    traders: traders.map((t) => ({
      id: t.id,
      platform: t.platform,
      externalId: t.externalId,
      country: t.country,
      via: t.attributionMethod === 'PROMO_CODE' ? 'promo' : t.click ? 'link' : 'other',
      promoCode: t.attributionMethod === 'PROMO_CODE' ? t.promoCode : null,
      campaign: t.click?.campaign?.key ?? null,
      s1: t.click?.s1 ?? null,
      signedUpAt: (t.signedUpAt ?? t.createdAt).toISOString(),
      firstPurchaseAt: t.firstPurchaseAt?.toISOString() ?? null,
      ...totals.get(t.id),
    })),
    total,
    page,
    pageSize: PAGE_SIZE,
  });
}
