/**
 * Tells the partner's open dashboard when its numbers changed (SPEC BEY-2, server-sent events).
 * It carries no numbers: the page asks its normal API again.
 */
import type { NextRequest } from 'next/server';
import { liveStream } from '@/lib/live';
import { requireAffiliate } from '@/lib/payments';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  return liveStream(
    {
      userId: request.headers.get('x-user-id') ?? '',
      brandId: me.affiliate.brandId,
      affiliateIds: [me.affiliate.id],
    },
    request.signal,
  );
}
