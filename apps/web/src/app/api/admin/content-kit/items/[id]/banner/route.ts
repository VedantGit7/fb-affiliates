/** A partner's banner as staff see it (SPEC BEY-18), whatever its status. */
import { type NextRequest, NextResponse } from 'next/server';
import { affiliateFilter, visibleAffiliateIds } from '@/lib/access';
import { bannerSvg, kitSettings, partnerLink } from '@/lib/content-kit';
import { svgResponse } from '@/lib/content-svg';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'content.view');
  if (denied) return denied;
  const item = await prisma.contentItem.findFirst({
    where: {
      id: (await ctx.params).id,
      brandId: currentBrandId(request),
      ...affiliateFilter(await visibleAffiliateIds(request)),
    },
  });
  if (!item) return new NextResponse('Not found', { status: 404 });
  const kit = await kitSettings(prisma, item.brandId);
  const svg = await bannerSvg(
    item,
    kit,
    await partnerLink(prisma, item.brandId, item.affiliateId),
    request.nextUrl.searchParams.get('size'),
  );
  return svg ? svgResponse(svg, { cache: false }) : new NextResponse('Not found', { status: 404 });
}
