/**
 * Analytics for a partner's links (BEY-8), shared by the partner's Links page and staff looking at
 * one partner: a short link, a campaign, a creative, a smart link, or all their links. Totals,
 * clicks per day, a breakdown (`by`: country, device, language, browser, os, referrer, landing,
 * utm_source/medium/campaign, s1–s5) with the sign-ups and buyers each brought, and the latest 20
 * clicks for the live view. Bots are counted apart. Always the given partner's clicks only.
 */
import { reportTimeZone } from '@fb/stats';
import { NextResponse } from 'next/server';
import { rangeFrom } from '@/lib/creatives';
import { ANALYTICS_DIMENSIONS, isAnalyticsDimension, linkAnalytics } from '@/lib/marketing';
import { prisma } from '@/lib/prisma';

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function linkAnalyticsResponse(
  q: URLSearchParams,
  partner: { id: string; brandId: string },
  /** The campaigns a team member is limited to (PRT-13) */
  campaignIds?: string[] | null,
): Promise<NextResponse> {
  const range = rangeFrom(q, await reportTimeZone(prisma));
  if (!range) return refuse('Invalid period', 400);
  const by = q.get('by') || 'country';
  if (!isAnalyticsDimension(by)) return refuse('Unknown breakdown', 400);
  const { id: affiliateId, brandId } = partner;
  const shortLinkId = q.get('shortLink');
  const campaignId = q.get('campaign');
  const creativeId = q.get('creative');
  const smartLinkId = q.get('smartLink');
  // Only the partner's own short links and campaigns; any creative of the brand
  const shortLink = shortLinkId
    ? await prisma.shortLink.findFirst({
        where: { id: shortLinkId, affiliateId },
        select: { campaignId: true },
      })
    : null;
  if (shortLinkId && !shortLink) return refuse('Link not found', 404);
  if (campaignId && !(await prisma.campaign.findFirst({ where: { id: campaignId, affiliateId } })))
    return refuse('Campaign not found', 404);
  // A team member limited to some campaigns sees one of them, or a short link in one
  if (campaignIds) {
    const campaign = campaignId ?? shortLink?.campaignId;
    if (!campaign || !campaignIds.includes(campaign) || creativeId || smartLinkId)
      return refuse('Choose one of the campaigns you work on', 403);
  }
  if (creativeId && !(await prisma.creative.findFirst({ where: { id: creativeId, brandId } })))
    return refuse('Creative not found', 404);
  // The programme's smart links and the partner's own
  if (
    smartLinkId &&
    !(await prisma.smartLink.findFirst({
      where: { id: smartLinkId, brandId, OR: [{ affiliateId: null }, { affiliateId }] },
    }))
  )
    return refuse('Smart link not found', 404);
  const data = await linkAnalytics(
    prisma,
    { affiliateId, shortLinkId, campaignId, creativeId, smartLinkId },
    range,
    by,
  );
  return NextResponse.json({
    range,
    dimensions: Object.entries(ANALYTICS_DIMENSIONS).map(([key, d]) => ({ key, label: d.label })),
    ...data,
  });
}
