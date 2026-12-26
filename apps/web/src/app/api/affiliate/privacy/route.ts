/** Partners download their own personal data (SPEC SEC-7, GDPR article 15). */
import { NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { limitByKey } from '@/lib/limits';
import { requireAffiliate } from '@/lib/payments';
import { exportPartnerData } from '@/lib/privacy';

export async function GET(request: Request) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const limited = await limitByKey(`partner:${me.affiliate.id}`, 'dataExport');
  if (limited) return limited;
  const data = await exportPartnerData(me.affiliate.id);
  if (!data) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  await logAuditAction({
    request,
    action: 'privacy.partner_exported',
    objectType: 'AFFILIATE',
    objectId: me.affiliate.id,
  });
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="my-personal-data.json"',
      'Cache-Control': 'no-store',
    },
  });
}
