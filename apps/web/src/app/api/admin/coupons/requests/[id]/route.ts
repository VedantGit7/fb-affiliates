/**
 * Staff decide on a promo code a partner asked for (6.70): POST { action: 'approve', ...changes }
 * (the discount, uses and dates may be changed) or { action: 'decline', reason } (shown to the
 * partner). Needs promo.manage and the partner in the caller's data scope; audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { approveRequest, declineRequest } from '@/lib/coupons';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const date = z
  .string()
  .min(1)
  .nullable()
  .optional()
  .refine((v) => v == null || !Number.isNaN(new Date(v).getTime()), 'Use a valid date')
  .transform((v) => (v == null ? v : new Date(v)));

const schema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('approve'),
      discountType: z.enum(['PERCENTAGE', 'FIXED']).optional(),
      discountValue: z.coerce.number().positive('The discount must be above 0').max(100_000).optional(),
      maxUses: z.coerce.number().int().min(1).max(10_000_000).nullable().optional(),
      startsAt: date,
      expiresAt: date,
    })
    .strict()
    .refine((d) => !(d.discountType === 'PERCENTAGE' && (d.discountValue ?? 0) > 100), {
      message: 'A percentage discount can be at most 100%',
    }),
  z
    .object({
      action: z.literal('decline'),
      reason: z.string().trim().min(3, 'Write why, for the partner').max(500),
    })
    .strict(),
]);

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  if (!staff) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  const r = await prisma.couponRequest.findUnique({
    where: { id },
    select: { affiliateId: true, code: true },
  });
  if (!r) return NextResponse.json({ error: 'Request not found' }, { status: 404 });
  const outside = await denyOutOfScope(request, r.affiliateId);
  if (outside) return NextResponse.json({ error: 'Request not found' }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const d = parsed.data;
  if (d.action === 'decline') {
    const out = await declineRequest(id, staff.userId, d.reason);
    if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status });
    await logAuditAction({
      request,
      actorId: staff.userId,
      action: 'coupon.request.decline',
      objectType: 'coupon_request',
      objectId: id,
      payload: { code: r.code, reason: d.reason },
    });
    return NextResponse.json({ ok: true });
  }
  const { action: _, ...change } = d;
  const out = await approveRequest(id, staff.userId, change);
  if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status });
  await logAuditAction({
    request,
    actorId: staff.userId,
    action: 'coupon.request.approve',
    objectType: 'coupon_request',
    objectId: id,
    payload: { code: r.code, couponId: out.couponId, ...change },
  });
  return NextResponse.json({ ok: true, couponId: out.couponId });
}
