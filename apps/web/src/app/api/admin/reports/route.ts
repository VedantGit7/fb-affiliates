/**
 * Reports for staff (SPEC REP-1..3, REP-5..7): totals from the daily report tables grouped,
 * filtered and sorted as asked, with the period's totals and the time the data is as of. Columns
 * hidden from the caller's role are left out.
 * `format=csv|xlsx|pdf` exports it (reports.export, audited).
 */
import type { NextRequest } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { answerReport, staffCaller } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  const ids = await visibleAffiliateIds(request);
  return answerReport(request, 'grouped', await staffCaller(request, ids), { staff: true });
}

export const dynamic = 'force-dynamic';
