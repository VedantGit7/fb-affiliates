/**
 * Refferq's hand-submitted leads, retired in step 2.1 with the `referrals` table.
 */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'referrals.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('referrals');
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'referrals.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('referrals');
}
