/**
 * Tells an open staff dashboard when numbers it shows changed (SPEC BEY-2, server-sent events):
 * only for the partners the caller sees (ROL-3). It carries no numbers: the page asks its normal
 * API again.
 */
import type { NextRequest } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { currentBrandId } from '@/lib/current-brand';
import { liveStream } from '@/lib/live';
import { requirePermission } from '@/lib/permissions';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'dashboard.view');
  if (denied) return denied;
  return liveStream(
    {
      userId: request.headers.get('x-user-id') ?? '',
      brandId: currentBrandId(request),
      affiliateIds: await visibleAffiliateIds(request),
    },
    request.signal,
  );
}
