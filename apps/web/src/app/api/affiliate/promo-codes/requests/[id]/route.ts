/**
 * A waiting promo code request of the partner (or one they asked for a sub): PUT changes it
 * (same fields as asking), DELETE cancels it. Only while it waits; only the partner who asked.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandCouponSettings, requestProblem, requestSchema } from '@/lib/coupons';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function mine(request: NextRequest, id: string) {
  const me = await requireAffiliate(request, { permission: 'portal.promo.request' });
  if ('response' in me) return me;
  const r = await prisma.couponRequest.findFirst({
    where: { id, requestedById: me.affiliate.id },
    select: { id: true, status: true, affiliateId: true, code: true },
  });
  if (!r) return { response: NextResponse.json({ error: 'Request not found' }, { status: 404 }) };
  if (r.status !== 'PENDING')
    return { response: NextResponse.json({ error: 'This request was already decided' }, { status: 409 }) };
  return { me, r };
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const found = await mine(request, id);
  if ('response' in found) return found.response;
  const { me, r } = found;
  const parsed = requestSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const settings = await brandCouponSettings(me.affiliate.brandId);
  const problem = await requestProblem(
    prisma,
    parsed.data,
    { byId: me.affiliate.id, forId: r.affiliateId },
    settings,
    { exceptRequestId: id },
  );
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const d = parsed.data;
  try {
    const marked = await prisma.couponRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        code: d.code,
        discountType: d.discountType,
        discountValue: d.discountValue,
        maxUses: d.maxUses ?? null,
        startsAt: d.startsAt ?? null,
        ...(d.expiresAt !== undefined && { expiresAt: d.expiresAt }),
        ...(d.note !== undefined && { note: d.note?.trim() || null }),
      },
    });
    if (marked.count !== 1)
      return NextResponse.json({ error: 'This request was already decided' }, { status: 409 });
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002')
      return NextResponse.json({ error: 'Someone has already asked for this code' }, { status: 400 });
    throw e;
  }
  await logAuditAction({
    request,
    action: 'coupon.request.edit',
    objectType: 'coupon_request',
    objectId: id,
    payload: { before: r.code, ...d },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const found = await mine(request, id);
  if ('response' in found) return found.response;
  const marked = await prisma.couponRequest.updateMany({
    where: { id, status: 'PENDING' },
    data: { status: 'CANCELLED', decidedAt: new Date() },
  });
  if (marked.count !== 1)
    return NextResponse.json({ error: 'This request was already decided' }, { status: 409 });
  await logAuditAction({
    request,
    action: 'coupon.request.cancel',
    objectType: 'coupon_request',
    objectId: id,
    payload: { code: found.r.code },
  });
  return NextResponse.json({ ok: true });
}
