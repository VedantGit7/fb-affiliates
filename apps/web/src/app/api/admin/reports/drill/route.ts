/**
 * The rows behind a report number (SPEC REP-1 "drill down") and the lists (REP-3): Clicks, Traders,
 * Transactions, Commissions, Postback log and Payments, with the report's filters and period plus
 * the measure (`measure=`) or the list (`list=`).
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
  return answerReport(request, 'rows', await staffCaller(request, ids), { staff: true });
}

export const dynamic = 'force-dynamic';
