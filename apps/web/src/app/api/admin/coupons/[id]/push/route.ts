/** "Push now" (MTR-6): the worker pushes the coupon to the trading platform at its next tick. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const { id } = await params;
  // Plain SQL, so the coupon's updated_at stays as it is
  const n = await prisma.$executeRaw`UPDATE coupons SET pushed_at = NULL, push_error = NULL WHERE id = ${id}`;
  if (!n) return NextResponse.json({ error: 'Coupon not found' }, { status: 404 });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'coupon.push',
    objectType: 'coupon',
    objectId: id,
  });
  return NextResponse.json({ ok: true });
}
