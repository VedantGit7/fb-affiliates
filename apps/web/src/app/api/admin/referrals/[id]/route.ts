/**
 * Refferq's lead review (approve, reject, delete), retired in step 2.1 with the `referrals` table.
 */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'referrals.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('referrals');
}

export async function PATCH(request: NextRequest) {
  const denied = requirePermission(request, 'referrals.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('referrals');
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'referrals.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('referrals');
}
