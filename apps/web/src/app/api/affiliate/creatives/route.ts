/**
 * The partner's creatives (MKT-1, MKT-2): the brand's active creatives, each with the partner's
 * link already in it (`cr=<creative>` so its results are counted, and its landing page if it
 * has one), the partner's own results per creative for a period, and which ones the signed-in
 * person marked as favourites (MKT-5). The page adds a campaign
 * and sub-IDs and builds the embed code from these.
 */
import { LINK_PARAMS } from '@fb/shared/tracking';
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { creativeSelect, creativeView, rangeFrom } from '@/lib/creatives';
import { linkSettings, trackingLink } from '@/lib/links';
import { creativeStats, emptyCreativeStat, partnerTrackerUrl } from '@/lib/marketing';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.creatives.view' });
  if ('response' in me) return me.response;
  const range = rangeFrom(request.nextUrl.searchParams, await reportTimeZone(prisma));
  if (!range) return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const { id: affiliateId, brandId } = me.affiliate;
  const [a, settings, rows, stats, campaigns, favourites] = await Promise.all([
    prisma.affiliate.findUniqueOrThrow({
      where: { id: affiliateId },
      select: { referralCode: true, country: true },
    }),
    linkSettings(prisma, brandId),
    prisma.creative.findMany({
      where: { brandId, isActive: true },
      orderBy: { createdAt: 'desc' },
      select: creativeSelect,
    }),
    // Results per creative cover every campaign, so a member limited to some does not see them
    me.campaignIds ? new Map<string, never>() : creativeStats(prisma, { brandId, affiliateId, ...range }),
    prisma.campaign.findMany({
      where: { affiliateId, status: 'ACTIVE', ...(me.campaignIds && { id: { in: me.campaignIds } }) },
      orderBy: { createdAt: 'desc' },
      select: { key: true, name: true },
    }),
    prisma.creativeFavourite.findMany({
      where: { userId: request.headers.get('x-user-id') as string },
      select: { creativeId: true },
    }),
  ]);
  const liked = new Set(favourites.map((f) => f.creativeId));
  const trackerUrl = await partnerTrackerUrl(prisma, affiliateId, settings.trackerUrl);
  return NextResponse.json({
    range,
    country: a.country,
    campaigns,
    campaignLimited: !!me.campaignIds,
    creatives: rows.map((row) => {
      const { downloads: _d, isActive: _a, ...c } = creativeView(row);
      const link = new URL(trackingLink(trackerUrl, a.referralCode, { url: row.landingPage?.url }));
      link.searchParams.set(LINK_PARAMS.creative, row.id);
      return {
        ...c,
        favourite: liked.has(row.id),
        link: link.toString(),
        stats: me.campaignIds ? null : (stats.get(row.id) ?? emptyCreativeStat(row.id)),
      };
    }),
  });
}
