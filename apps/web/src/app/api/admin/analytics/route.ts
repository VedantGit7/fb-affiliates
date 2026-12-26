/**
 * Refferq's analytics (counted its old referral and conversion tables), retired in step 2.1.
 */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('analytics');
}
