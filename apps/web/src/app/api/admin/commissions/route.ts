/**
 * Commissions made by the engine (SPEC COM-7): filter by status and affiliate, with totals per
 * status. Refferq's old rows (from its conversion webhook) are not listed here.
 */
import type { CommissionStatus, Prisma } from '@fb/db';
import { type NextRequest, NextResponse } from 'next/server';
import { affiliateFilter, visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const STATUSES: CommissionStatus[] = [
  'PENDING',
  'READY',
  'IN_APPROVAL',
  'APPROVED',
  'PAID',
  'REJECTED',
  'REVERSED',
];

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'commissions.view');
  if (denied) return denied;
  const sp = request.nextUrl.searchParams;
  const status = sp.get('status');
  if (status && !STATUSES.includes(status as CommissionStatus))
    return NextResponse.json({ error: 'Unknown status' }, { status: 400 });
  const limit = Math.min(Math.max(Number(sp.get('limit')) || 50, 1), 200);
  const q = sp.get('q')?.trim();

  const ids = await visibleAffiliateIds(request);
  const base: Prisma.CommissionWhereInput = {
    // Engine commissions: on an event, or event-less with the day they count on (tiers, bounties)
    AND: [{ OR: [{ eventId: { not: null } }, { earnedAt: { not: null } }] }],
    ...affiliateFilter(ids, sp.get('affiliateId')),
    ...(sp.get('planId') && { planId: sp.get('planId') as string }),
    ...(q && {
      OR: [
        { affiliate: { referralCode: { contains: q, mode: 'insensitive' } } },
        { trader: { externalId: { contains: q } } },
        { event: { externalId: { contains: q } } },
      ],
    }),
  };
  const where: Prisma.CommissionWhereInput = {
    ...base,
    ...(status && { status: status as CommissionStatus }),
  };
  const cursor = sp.get('cursor');
  const [rows, totals] = await Promise.all([
    prisma.commission.findMany({
      where,
      include: {
        affiliate: { select: { referralCode: true, user: { select: { name: true } } } },
        trader: { select: { externalId: true, country: true } },
        event: {
          select: { type: true, externalId: true, occurredAt: true, currency: true, amountCents: true },
        },
        plan: { select: { name: true } },
        sourceAffiliate: { select: { referralCode: true } },
        reversals: { select: { amountCents: true, createdAt: true, event: { select: { type: true } } } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    }),
    prisma.commission.groupBy({
      by: ['status'],
      where: base,
      _count: { _all: true },
      _sum: { amountCents: true, reversedCents: true },
    }),
  ]);
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  return NextResponse.json({
    commissions: page.map((c) => ({
      id: c.id,
      status: c.status,
      kind: c.kind,
      amountCents: c.amountCents,
      reversedCents: c.reversedCents,
      netCents: c.amountCents - c.reversedCents,
      baseCents: c.baseCents,
      rate: c.rate,
      maturesAt: c.maturesAt,
      createdAt: c.createdAt,
      earnedAt: c.earnedAt,
      period: c.period,
      revision: c.revision,
      // MT-2: an override on a sub's commission
      tierLevel: c.tierLevel,
      sub: c.sourceAffiliate?.referralCode ?? null,
      reason: c.reason,
      calc: c.calc,
      planName: c.plan?.name ?? null,
      planVersion: c.planVersion,
      affiliateId: c.affiliateId,
      affiliate: c.affiliate,
      trader: c.trader,
      event: c.event,
      reversals: c.reversals,
    })),
    nextCursor: more ? page[page.length - 1]?.id : null,
    totals: Object.fromEntries(
      totals.map((t) => [
        t.status,
        { count: t._count._all, netCents: (t._sum.amountCents ?? 0) - (t._sum.reversedCents ?? 0) },
      ]),
    ),
  });
}
