/** What each period decided (SPEC GAM-1) and the latest changes of levels, with why. */
import { type NextRequest, NextResponse } from 'next/server';
import { scopedTo, visibleAffiliateIds } from '@/lib/access';
import { currentBrandId } from '@/lib/current-brand';
import { findPlan, loyaltyErrorResponse } from '@/lib/loyalty';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const PAGE = 25;

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await params;
  const page = Math.max(1, Number.parseInt(request.nextUrl.searchParams.get('page') ?? '1', 10) || 1);
  try {
    await findPlan(id, currentBrandId(request));
    const mine = scopedTo(await visibleAffiliateIds(request));
    const periods = await prisma.loyaltyPeriodRun.findMany({
      where: { planId: id },
      orderBy: { startsAt: 'desc' },
      take: 24,
    });
    const keys = periods.map((p) => p.period);
    const where = { planId: id, ...mine };
    const [outcomes, paid, levels, total, moves] = await Promise.all([
      prisma.loyaltyDecision.groupBy({
        by: ['period', 'outcome'],
        where: { ...where, period: { in: keys } },
        _count: { _all: true },
      }),
      prisma.commission.groupBy({
        by: ['period'],
        where: {
          loyaltyPlanId: id,
          ...mine,
          kind: 'LOYALTY_BONUS',
          tierLevel: 0,
          period: { in: keys },
          status: { notIn: ['REJECTED', 'CANCELLED'] },
        },
        _sum: { amountCents: true },
      }),
      prisma.loyaltyDecision.groupBy({
        by: ['period', 'toLevelId'],
        where: { ...where, period: { in: keys } },
        _count: { _all: true },
      }),
      prisma.loyaltyStanding.count({ where }),
      prisma.loyaltyStanding.findMany({
        where,
        orderBy: [{ fromAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * PAGE,
        take: PAGE,
        include: {
          affiliate: { select: { referralCode: true, user: { select: { name: true } } } },
          createdBy: { select: { name: true } },
        },
      }),
    ]);
    return NextResponse.json({
      periods: periods.map((p) => ({
        period: p.period,
        decidedAt: p.decidedAt,
        checkedAt: p.checkedAt,
        outcomes: Object.fromEntries(
          outcomes.filter((o) => o.period === p.period).map((o) => [o.outcome, o._count._all]),
        ),
        levels: levels
          .filter((l) => l.period === p.period)
          .map((l) => ({ levelId: l.toLevelId, partners: l._count._all })),
        bonusCents: paid.find((x) => x.period === p.period)?._sum.amountCents ?? 0,
      })),
      total,
      page,
      pageSize: PAGE,
      changes: moves.map((m) => ({
        id: m.id,
        affiliateId: m.affiliateId,
        name: m.affiliate.user.name,
        referralCode: m.affiliate.referralCode,
        levelId: m.levelId,
        fromAt: m.fromAt,
        toAt: m.toAt,
        cause: m.cause,
        period: m.period,
        fixed: m.fixed,
        fixedUntil: m.fixedUntil,
        note: m.note,
        by: m.createdBy?.name ?? null,
      })),
    });
  } catch (e) {
    return loyaltyErrorResponse(e);
  }
}
