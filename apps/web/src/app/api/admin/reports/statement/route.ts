/**
 * A partner's statement (SPEC REP-3, FIN-10): the ledger entries of the period with the running
 * balance, for one partner (`affiliate=`). Needs payouts.view.
 * `format=csv|xlsx|pdf` exports it (reports.export, audited).
 */
import type { NextRequest } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { answerReport, staffCaller } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  const also = requirePermission(request, 'payouts.view');
  if (also) return also;
  const ids = await visibleAffiliateIds(request);
  return answerReport(request, 'statement', await staffCaller(request, ids), { staff: true });
}

export const dynamic = 'force-dynamic';
