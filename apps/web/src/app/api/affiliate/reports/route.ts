/**
 * A partner's own reports (SPEC PRT-6): the staff report engine limited to their rows, with the
 * measures and groupings shown to partners, less any hidden from partners (REP-5).
 * `format=csv|xlsx|pdf` exports it.
 */
import type { NextRequest } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { answerReport, partnerCaller } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.reports.view' });
  if ('response' in me) return me.response;
  return answerReport(request, 'grouped', await partnerCaller(me), { staff: false });
}

export const dynamic = 'force-dynamic';
