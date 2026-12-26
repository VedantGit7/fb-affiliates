/**
 * The partner's banner (SPEC BEY-18). A banner that may not be used yet (waiting for approval, or
 * with a problem) is shown marked as a preview and cannot be downloaded. `?download=1` sends the
 * file and counts it.
 */
import { parseSize } from '@fb/shared/content-kit';
import { type NextRequest, NextResponse } from 'next/server';
import { bannerSvg, itemProblems, kitSettings, mayLeave, partnerLink } from '@/lib/content-kit';
import { previewMark, svgResponse } from '@/lib/content-svg';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await requireAffiliate(request, { permission: 'portal.content.use' });
  if ('response' in me) return me.response;
  const item = await prisma.contentItem.findFirst({
    where: { id: (await ctx.params).id, affiliateId: me.affiliate.id, removedAt: null },
  });
  if (!item) return new NextResponse('Not found', { status: 404 });
  const kit = await kitSettings(prisma, item.brandId);
  const link = await partnerLink(prisma, item.brandId, item.affiliateId);
  const sizeKey = request.nextUrl.searchParams.get('size') ?? item.size;
  const size = parseSize(sizeKey, kit.sizes);
  const svg = size && (await bannerSvg(item, kit, link, sizeKey));
  if (!svg || !size) return new NextResponse('Not found', { status: 404 });
  const leave = kit.enabled && mayLeave(item, kit, itemProblems(item, kit, link));
  if (request.nextUrl.searchParams.get('download') === '1') {
    if (!leave) return NextResponse.json({ error: 'This cannot be used yet' }, { status: 403 });
    await prisma.contentItem.update({
      where: { id: item.id },
      data: { uses: { increment: 1 }, lastUsedAt: new Date() },
    });
    return svgResponse(svg, { cache: false, download: `banner-${size.w}x${size.h}.svg` });
  }
  return svgResponse(leave ? svg : previewMark(svg, size.w, size.h, 'PREVIEW'), { cache: false });
}
