/**
 * Everything partners made with the content kit (SPEC BEY-18), newest first, within the staff
 * member's data scope; removed pieces are listed too.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { affiliateFilter, visibleAffiliateIds } from '@/lib/access';
import { kitSettings, partnerLink, presentItem, STATUSES } from '@/lib/content-kit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const PAGE = 25;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'content.view');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const sp = request.nextUrl.searchParams;
  const status = sp.get('status');
  const page = Math.max(1, Number(sp.get('page')) || 1);
  const scope = affiliateFilter(await visibleAffiliateIds(request));
  const where = {
    brandId,
    ...(STATUSES.includes(status as never) ? { status: status as string } : {}),
    ...(status === 'REMOVED' ? { removedAt: { not: null } } : {}),
    ...scope,
  };
  const [rows, total, pending, kit] = await Promise.all([
    prisma.contentItem.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * PAGE,
      take: PAGE,
      include: { affiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } } },
    }),
    prisma.contentItem.count({ where }),
    prisma.contentItem.count({
      where: { brandId, status: 'PENDING', removedAt: null, ...scope },
    }),
    kitSettings(prisma, brandId),
  ]);
  const links = new Map<string, string>();
  for (const r of rows)
    if (!links.has(r.affiliateId))
      links.set(r.affiliateId, await partnerLink(prisma, brandId, r.affiliateId));
  return NextResponse.json({
    items: rows.map(({ affiliate, ...r }) =>
      presentItem(r, kit, links.get(r.affiliateId) ?? '', {
        partnerName: affiliate.user.name,
        partnerId: affiliate.id,
      }),
    ),
    total,
    pending,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE)),
    approval: kit.approval,
  });
}
