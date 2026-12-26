/**
 * Refferq's automatic payouts (paid out the old balance counter without the ledger). Retired:
 * payment cycles close on their own in the connector worker (PAYMENT_CYCLES) and through
 * Admin → Payouts.
 */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyPayoutsGone } from '@/lib/payments';
import { requirePermission } from '@/lib/permissions';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.execute');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyPayoutsGone();
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyPayoutsGone();
}
