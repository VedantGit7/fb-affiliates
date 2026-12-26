/** Analytics for one of the partner's links, or all of them (BEY-8); see lib/link-analytics.ts. */
import type { NextRequest } from 'next/server';
import { linkAnalyticsResponse } from '@/lib/link-analytics';
import { requireAffiliate } from '@/lib/payments';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  return linkAnalyticsResponse(request.nextUrl.searchParams, me.affiliate, me.campaignIds);
}
