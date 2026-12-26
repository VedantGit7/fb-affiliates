/** Refferq's "email this report", retired in step 1.9 (it read the old referral tables; SPEC REP-2, P2). */
import type { NextRequest } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { legacyReportGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'reports.export');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  return legacyReportGone('report-email');
}
