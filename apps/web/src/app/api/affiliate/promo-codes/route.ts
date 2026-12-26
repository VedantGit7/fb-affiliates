/**
 * The partner's promo codes (SPEC PRT-5): codes staff assigned to them, the discount and limits,
 * and usage: purchases with the code, traders won by it, net revenue and commission on those
 * purchases. Programme-wide codes are not shown (they credit nobody).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.promo.view' });
  if ('response' in me) return me.response;
  const id = me.affiliate.id;
  const codes = await prisma.coupon.findMany({
    where: { affiliateId: id },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      code: true,
      description: true,
      discountType: true,
      discountValue: true,
      currency: true,
      maxUses: true,
      isActive: true,
      startsAt: true,
      expiresAt: true,
    },
  });
  const usage = await Promise.all(
    codes.map(async (c) => {
      const coupon = { equals: c.code, mode: 'insensitive' as const };
      const [purchases, traders, commission] = await Promise.all([
        prisma.platformEvent.aggregate({
          where: { affiliateId: id, coupon, status: 'PROCESSED', type: { in: ['PURCHASE', 'RESET'] } },
          _count: { _all: true },
          _sum: { netBaseCents: true, discountCents: true },
        }),
        prisma.trader.count({
          where: { affiliateId: id, attributionMethod: 'PROMO_CODE', promoCode: coupon },
        }),
        prisma.commission.aggregate({
          where: { affiliateId: id, status: { notIn: ['REJECTED', 'CANCELLED'] }, event: { coupon } },
          _sum: { amountCents: true, reversedCents: true },
        }),
      ]);
      return {
        uses: purchases._count._all,
        netRevenueCents: purchases._sum.netBaseCents ?? 0,
        tradersWon: traders,
        commissionCents: (commission._sum.amountCents ?? 0) - (commission._sum.reversedCents ?? 0),
      };
    }),
  );
  const now = new Date();
  return NextResponse.json({
    codes: codes.map((c, i) => ({
      ...c,
      state: !c.isActive
        ? 'PAUSED'
        : c.expiresAt && c.expiresAt < now
          ? 'EXPIRED'
          : c.startsAt && c.startsAt > now
            ? 'SCHEDULED'
            : c.maxUses != null && usage[i].uses >= c.maxUses
              ? 'USED_UP'
              : 'ACTIVE',
      ...usage[i],
    })),
  });
}
