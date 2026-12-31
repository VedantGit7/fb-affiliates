/**
 * The partner's promo codes (SPEC PRT-5; 6.70): their codes (from staff, their own requests, or
 * their master), the discount and limits, where each stands and what it brought: purchases with
 * it, traders won, net sales and commission credited to them. Also the codes they asked for and
 * the rules for asking. Programme-wide codes are not shown (they credit nobody).
 */
import { couponState } from '@fb/shared/coupons';
import { type NextRequest, NextResponse } from 'next/server';
import { brandCouponSettings, codesHeld, codeUses, limitsOf } from '@/lib/coupons';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.promo.view' });
  if ('response' in me) return me.response;
  const id = me.affiliate.id;
  const [codes, requests, settings, subs] = await Promise.all([
    prisma.coupon.findMany({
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
        createdVia: true,
        request: { select: { requestedBy: { select: { id: true, user: { select: { name: true } } } } } },
      },
    }),
    prisma.couponRequest.findMany({
      where: { requestedById: id, affiliateId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        code: true,
        discountType: true,
        discountValue: true,
        maxUses: true,
        startsAt: true,
        expiresAt: true,
        note: true,
        status: true,
        reason: true,
        createdAt: true,
        decidedAt: true,
      },
    }),
    brandCouponSettings(me.affiliate.brandId),
    prisma.affiliate.count({ where: { masterId: id } }),
  ]);
  const uses = await codeUses(
    codes.map((c) => c.code),
    me.affiliate.brandId,
  );
  const usage = await Promise.all(
    codes.map(async (c) => {
      const coupon = { equals: c.code, mode: 'insensitive' as const };
      const [purchases, traders, commission] = await Promise.all([
        prisma.platformEvent.aggregate({
          where: { affiliateId: id, coupon, status: 'PROCESSED', type: { in: ['PURCHASE', 'RESET'] } },
          _count: { _all: true },
          _sum: { netBaseCents: true },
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
        // Purchases credited to the partner; `totalUses` counts every use (max uses limits those)
        uses: purchases._count._all,
        totalUses: uses.get(c.code.toUpperCase())?.uses ?? 0,
        netRevenueCents: purchases._sum.netBaseCents ?? 0,
        tradersWon: traders,
        commissionCents: (commission._sum.amountCents ?? 0) - (commission._sum.reversedCents ?? 0),
      };
    }),
  );
  const now = new Date();
  const limits = await limitsOf(id, settings);
  const canAsk = me.permissions.has('portal.promo.request');
  return NextResponse.json({
    codes: codes.map(({ request: req, ...c }, i) => ({
      ...c,
      // Made by their master
      byMaster: req && req.requestedBy.id !== id ? (req.requestedBy.user.name ?? '') : null,
      state: couponState(c, usage[i].totalUses, now),
      ...usage[i],
    })),
    requests,
    rules: {
      canRequest: settings.partnerRequests && canAsk,
      needsApproval: settings.needsApproval,
      canMakeForSubs: settings.masterCodes && canAsk && me.permissions.has('portal.subs.manage') && subs > 0,
      maxPercent: limits.maxPercent,
      maxFixed: limits.maxFixed,
      maxActive: limits.maxActive,
      maxDays: limits.maxDays,
      minLength: settings.minLength,
      maxLength: settings.maxLength,
      held: await codesHeld(prisma, id, now),
    },
  });
}
