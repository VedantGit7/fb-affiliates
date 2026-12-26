/**
 * Refferq's programs (rate, cookie window, payout minimum and frequency that nothing applied), retired in step 2.1.
 */
import type { NextRequest } from 'next/server';
import { legacyGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  return legacyGone('programs');
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  return legacyGone('programs');
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  return legacyGone('programs');
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  return legacyGone('programs');
}
