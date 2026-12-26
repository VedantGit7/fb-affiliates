/**
 * Smart links for a partner (TRK-11): the programme's and their own, each with the partner's own
 * results per page for a period. POST makes one of their own. A team member limited to some
 * campaigns can use smart links, but not change them or see results across every campaign.
 */
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { rangeFrom } from '@/lib/creatives';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { createSmartLink, listSmartLinks, SmartLinkError, smartLinkInput } from '@/lib/smart-links';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const range = rangeFrom(request.nextUrl.searchParams, await reportTimeZone(prisma));
  if (!range) return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const { id: affiliateId, brandId } = me.affiliate;
  return NextResponse.json({
    range,
    canEdit: !me.campaignIds,
    smartLinks: await listSmartLinks(
      prisma,
      // The programme's are shown while they are on; the partner's own always
      { brandId, OR: [{ affiliateId: null, isActive: true }, { affiliateId }] },
      { range, resultsFor: affiliateId, withResults: !me.campaignIds },
    ),
  });
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  if (me.campaignIds)
    return NextResponse.json({ error: 'Smart links are for the whole account' }, { status: 403 });
  const parsed = smartLinkInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  try {
    const owner = { brandId: me.affiliate.brandId, affiliateId: me.affiliate.id };
    const made = await createSmartLink(prisma, owner, parsed.data);
    return NextResponse.json({ id: made.id, code: made.code }, { status: 201 });
  } catch (e) {
    if (e instanceof SmartLinkError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
