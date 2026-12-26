/**
 * Refferq's payouts. Writes were retired in step 1.6 (they marked commissions paid without a
 * ledger entry); the list, which read the old `payouts` table, in step 2.1. Payments go through
 * payment cycles: Admin → Payouts.
 */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyPayoutsGone } from '@/lib/payments';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyPayoutsGone();
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.approve');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyPayoutsGone();
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.execute');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyPayoutsGone();
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.approve');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyPayoutsGone();
}
