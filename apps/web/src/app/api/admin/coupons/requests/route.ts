/**
 * Promo codes partners asked for (6.70), for staff to decide: GET ?status=PENDING (default) |
 * DECIDED | ALL. Only requests for partners in the caller's data scope. Needs promo.view.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { scopedTo, visibleAffiliateIds } from '@/lib/access';
import { codesHeld } from '@/lib/coupons';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'promo.view');
  if (denied) return denied;
  const which = request.nextUrl.searchParams.get('status') ?? 'PENDING';
  const visible = await visibleAffiliateIds(request);
  const rows = await prisma.couponRequest.findMany({
    where: {
      ...scopedTo(visible),
      ...(which === 'PENDING' && { status: 'PENDING' }),
      ...(which === 'DECIDED' && { status: { not: 'PENDING' } }),
    },
    orderBy: which === 'PENDING' ? { createdAt: 'asc' } : { updatedAt: 'desc' },
    take: 500,
    include: {
      affiliate: { select: { referralCode: true, user: { select: { name: true, email: true } } } },
      requestedBy: { select: { referralCode: true, user: { select: { name: true, email: true } } } },
    },
  });
  const deciders = await prisma.user.findMany({
    where: { id: { in: [...new Set(rows.flatMap((r) => (r.decidedById ? [r.decidedById] : [])))] } },
    select: { id: true, name: true, email: true },
  });
  const held = new Map<string, number>();
  for (const r of rows)
    if (r.status === 'PENDING' && !held.has(r.affiliateId))
      held.set(r.affiliateId, await codesHeld(prisma, r.affiliateId));
  return NextResponse.json({
    pending: await prisma.couponRequest.count({ where: { ...scopedTo(visible), status: 'PENDING' } }),
    requests: rows.map(({ affiliate, requestedBy, ...r }) => ({
      ...r,
      partner: {
        id: r.affiliateId,
        referralCode: affiliate.referralCode,
        name: affiliate.user.name || affiliate.user.email,
      },
      requestedBy:
        r.requestedById === r.affiliateId
          ? null
          : {
              id: r.requestedById,
              referralCode: requestedBy.referralCode,
              name: requestedBy.user.name || requestedBy.user.email,
            },
      decidedBy: deciders.find((u) => u.id === r.decidedById)?.name ?? null,
      // Codes the partner holds now, this one included
      codesHeld: held.get(r.affiliateId) ?? null,
    })),
  });
}
