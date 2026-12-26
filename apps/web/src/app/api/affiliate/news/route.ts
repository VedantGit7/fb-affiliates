/** The news and offers this partner was sent (COMM-2), newest first, in the reader's language. */
import { type NextRequest, NextResponse } from 'next/server';
import { partnerNews } from '@/lib/broadcasts';
import { requireAffiliate } from '@/lib/payments';
import { USER_ID_HEADER } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  const page = Math.min(Math.max(Number(request.nextUrl.searchParams.get('page')) || 1, 1), 1000);
  return NextResponse.json(
    await partnerNews(me.affiliate.id, request.headers.get(USER_ID_HEADER) ?? '', Math.trunc(page)),
  );
}
