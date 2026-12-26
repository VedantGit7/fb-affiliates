/**
 * A content-kit banner embedded on a partner's site (SPEC BEY-18), public. Drawn each time with
 * the current risk wording; a banner staff withdrew or rejected, one the partner removed, one
 * waiting for approval, or one with a problem (no risk wording, an ended offer) is not served.
 */
import { parseSize } from '@fb/shared/content-kit';
import { type NextRequest, NextResponse } from 'next/server';
import { bannerSvg, itemProblems, kitSettings, mayLeave, partnerLink } from '@/lib/content-kit';
import { svgResponse } from '@/lib/content-svg';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return new NextResponse('Not found', { status: 404 });
  const item = await prisma.contentItem.findUnique({ where: { id } });
  if (!item || item.type !== 'banner') return new NextResponse('Not found', { status: 404 });
  const kit = await kitSettings(prisma, item.brandId);
  const link = await partnerLink(prisma, item.brandId, item.affiliateId);
  const size = request.nextUrl.searchParams.get('size') ?? item.size;
  if (!parseSize(size, kit.sizes) || !mayLeave(item, kit, itemProblems(item, kit, link)))
    return new NextResponse('Not found', { status: 404 });
  const svg = await bannerSvg(item, kit, link, size);
  return svg ? svgResponse(svg, { cache: true }) : new NextResponse('Not found', { status: 404 });
}
