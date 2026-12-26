/**
 * The rows behind a partner's own numbers, and their lists (SPEC REP-1, REP-3): clicks, traders,
 * transactions, commissions, postbacks and payments. Each list needs its own portal permission.
 * `format=csv|xlsx|pdf` exports it.
 */
import type { NextRequest } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { answerReport, partnerCaller } from '@/lib/report-http';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.reports.view' });
  if ('response' in me) return me.response;
  return answerReport(request, 'rows', await partnerCaller(me), { staff: false });
}

export const dynamic = 'force-dynamic';
