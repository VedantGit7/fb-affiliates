/**
 * A partner asks for a promo code of their own (6.70): POST { code, discountType, discountValue,
 * maxUses?, startsAt?, expiresAt?, note? }. Checked against the programme's rules and the
 * partner's limits; waits for staff, or is live at once when the programme needs no approval.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandCouponSettings, makeRequest, requestSchema } from '@/lib/coupons';
import { requireAffiliate } from '@/lib/payments';

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.promo.request' });
  if ('response' in me) return me.response;
  const settings = await brandCouponSettings(me.affiliate.brandId);
  if (!settings.partnerRequests)
    return NextResponse.json(
      { error: 'Asking for promo codes is turned off. Ask your manager.' },
      { status: 403 },
    );
  const parsed = requestSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const userId = request.headers.get('x-user-id') ?? me.affiliate.userId;
  const out = await makeRequest(
    parsed.data,
    { byId: me.affiliate.id, forId: me.affiliate.id, byUserId: userId },
    settings,
  );
  if (!out.ok) return NextResponse.json({ error: out.error }, { status: 400 });
  await logAuditAction({
    request,
    actorId: userId,
    action: 'coupon.request',
    objectType: 'coupon_request',
    objectId: out.request.id,
    payload: {
      ...parsed.data,
      status: out.request.status,
      ...(me.memberId && { teamMemberId: me.memberId }),
    },
  });
  return NextResponse.json({ request: { ...out.request, code: parsed.data.code } }, { status: 201 });
}
