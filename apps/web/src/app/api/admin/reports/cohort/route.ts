/**
 * Cohorts (SPEC REP-4): traders by sign-up month, with buyers, first and repeat purchases, net
 * sales and commission in each month after.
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
  return answerReport(request, 'cohort', await staffCaller(request, ids), { staff: true });
}

export const dynamic = 'force-dynamic';
