/**
 * Refferq's transactions, retired in steps 1.10 (writes) and 2.1 (reads, with the `transactions` table).
 */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'transactions.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('transactions');
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'transactions.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('transactions');
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'transactions.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('transactions');
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'transactions.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyGone('transactions');
}
