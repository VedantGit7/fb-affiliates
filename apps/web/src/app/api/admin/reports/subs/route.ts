/**
 * Sub-affiliate performance (SPEC REP-3): every partner with sub-affiliates, or with one partner
 * chosen (`affiliate=`), each of their subs and the overrides earned on them.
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
  return answerReport(request, 'subs', await staffCaller(request, ids), { staff: true });
}

export const dynamic = 'force-dynamic';
