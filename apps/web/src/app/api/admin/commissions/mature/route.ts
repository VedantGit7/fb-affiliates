/** Refferq's commission maturing call (old commissions only): retired (see @/lib/legacy). */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyConversionGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'commissions.approve');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyConversionGone('mature');
}
