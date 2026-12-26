/**
 * A partner's cohorts (SPEC REP-4): their traders by sign-up month.
 * `format=csv|xlsx|pdf` exports it.
 */
import type { NextRequest } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { answerReport, partnerCaller } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.reports.view' });
  if ('response' in me) return me.response;
  return answerReport(request, 'cohort', await partnerCaller(me), { staff: false });
}

export const dynamic = 'force-dynamic';
