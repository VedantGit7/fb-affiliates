/**
 * Choices for the report filters: managers, partner groups, products and tags; and, with `q=`,
 * up to 10 partners matching a name, email or referral code. Also which named reports the caller
 * may open and the measures hidden from them (REP-5).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { managerCandidates } from '@/lib/partners';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { reportOptions, staffCaller } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  const q = request.nextUrl.searchParams.get('q')?.trim().slice(0, 100);
  if (q !== undefined) {
    const ids = request.nextUrl.searchParams.get('ids')?.split(',').filter(Boolean).slice(0, 50) ?? [];
    const visible = await visibleAffiliateIds(request);
    const partners = await prisma.affiliate.findMany({
      where: {
        ...(visible && { id: { in: visible } }),
        ...(ids.length
          ? { AND: [{ id: { in: ids } }] }
          : {
              OR: [
                { referralCode: { contains: q, mode: 'insensitive' } },
                { user: { name: { contains: q, mode: 'insensitive' } } },
                { user: { email: { contains: q, mode: 'insensitive' } } },
              ],
            }),
      },
      select: { id: true, referralCode: true, user: { select: { name: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: ids.length ? 50 : 10,
    });
    return NextResponse.json({
      partners: partners.map((p) => ({
        id: p.id,
        label: `${p.user.name || p.user.email} (${p.referralCode})`,
      })),
    });
  }
  const caller = await staffCaller(request, await visibleAffiliateIds(request));
  const [managers, groups, products, tags] = await Promise.all([
    managerCandidates(prisma),
    prisma.partnerGroup.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.product.findMany({ select: { id: true, name: true, active: true }, orderBy: { name: 'asc' } }),
    prisma.$queryRaw<
      { tag: string }[]
    >`SELECT DISTINCT unnest(tags) AS tag FROM affiliates WHERE brand_id = ${brandNow()} ORDER BY 1 LIMIT 200`,
  ]);
  return NextResponse.json({
    managers: managers.map((m) => ({ id: m.id, label: m.name || m.email })),
    groups: groups.map((g) => ({ id: g.id, label: g.name })),
    products: products.map((p) => ({ id: p.id, label: p.active ? p.name : `${p.name} (inactive)` })),
    tags: tags.map((t) => t.tag),
    ...reportOptions(caller),
  });
}

export const dynamic = 'force-dynamic';
