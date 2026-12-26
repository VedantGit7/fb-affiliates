/**
 * Refferq's integration key generator, retired in step 2.1 (nothing checked the key).
 */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('integration');
}
