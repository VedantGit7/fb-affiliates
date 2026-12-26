/** An advertiser's portal overview (NET-1): its offers, caps, totals and results, as staff let it see them. */
import { NextResponse } from 'next/server';
import { advertiserOverview, advertiserRoute, periodOf } from '@/lib/advertiser-portal';

export const GET = advertiserRoute(async (request, me) => {
  const { from, toExclusive } = periodOf(new URL(request.url));
  return NextResponse.json(await advertiserOverview(me, from, toExclusive));
});
