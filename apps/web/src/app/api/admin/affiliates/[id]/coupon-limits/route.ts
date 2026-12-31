/**
 * One partner's promo codes and limits (6.70). GET: their codes (with uses and where each stands),
 * waiting requests, and their limits over the programme's: highest discount, codes at once,
 * longest life (promo.view). PUT { maxPercent?, ... } sets the limits, null for the programme's
 * (promo.manage). The partner must be in the caller's data scope.
 */
import { COUPON_BOUNDS, couponLimits, couponState, effectiveLimits } from '@fb/shared/coupons';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandCouponSettings, codesHeld, codeUses } from '@/lib/coupons';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const limit = (k: 'maxPercent' | 'maxFixed' | 'maxActive' | 'maxDays') => {
  const [lo, hi] = COUPON_BOUNDS[k];
  const n = z.coerce.number().min(lo, `Use ${lo} to ${hi}`).max(hi, `Use ${lo} to ${hi}`);
  return (k === 'maxActive' || k === 'maxDays' ? n.int('Use a whole number') : n).nullable();
};

const schema = z
  .object({
    maxPercent: limit('maxPercent'),
    maxFixed: limit('maxFixed'),
    maxActive: limit('maxActive'),
    maxDays: limit('maxDays'),
  })
  .strict();

async function view(id: string) {
  const a = await prisma.affiliate.findUnique({ where: { id }, select: { couponLimits: true } });
  if (!a) return null;
  const settings = await brandCouponSettings();
  const own = couponLimits(a.couponLimits);
  const [codes, waiting] = await Promise.all([
    prisma.coupon.findMany({
      where: { affiliateId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        code: true,
        discountType: true,
        discountValue: true,
        maxUses: true,
        isActive: true,
        startsAt: true,
        expiresAt: true,
        createdVia: true,
      },
    }),
    prisma.couponRequest.count({ where: { affiliateId: id, status: 'PENDING' } }),
  ]);
  const uses = await codeUses(codes.map((c) => c.code));
  const now = new Date();
  return {
    codes: codes.map((c) => {
      const n = uses.get(c.code.toUpperCase())?.uses ?? 0;
      return { ...c, uses: n, state: couponState(c, n, now) };
    }),
    waiting,
    own,
    programme: {
      maxPercent: settings.maxPercent,
      maxFixed: settings.maxFixed,
      maxActive: settings.maxActive,
      maxDays: settings.maxDays,
    },
    effective: effectiveLimits(settings, own),
    codesHeld: await codesHeld(prisma, id),
  };
}

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'promo.view');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const v = await view(id);
  return v ? NextResponse.json(v) : NextResponse.json({ error: 'Partner not found' }, { status: 404 });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const before = await prisma.affiliate.findUnique({ where: { id }, select: { couponLimits: true } });
  if (!before) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const own = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v != null));
  await prisma.affiliate.update({ where: { id }, data: { couponLimits: own } });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId,
    action: 'affiliate.coupon_limits',
    objectType: 'affiliate',
    objectId: id,
    payload: { before: before.couponLimits, after: own },
  });
  return NextResponse.json(await view(id));
}
