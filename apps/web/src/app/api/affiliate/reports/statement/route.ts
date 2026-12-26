/**
 * A partner's statement in Reports (SPEC REP-3, FIN-10): ledger entries with the running balance.
 * `format=csv|xlsx|pdf` exports it.
 */
import type { NextRequest } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { answerReport, partnerCaller } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.reports.view' });
  if ('response' in me) return me.response;
  return answerReport(request, 'statement', await partnerCaller(me), { staff: false });
}

export const dynamic = 'force-dynamic';
