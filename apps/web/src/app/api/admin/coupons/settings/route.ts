/**
 * The programme's promo code rules (6.70, see @fb/shared/coupons): whether partners may ask for
 * codes, whether staff approve them, masters' codes for subs, the limits and the code format.
 * GET needs promo.view; PUT needs promo.manage and every partner in scope (a programme setting).
 */
import { COUPON_BOUNDS, cleanWord, couponSettings } from '@fb/shared/coupons';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { brandCouponSettings } from '@/lib/coupons';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const within = (k: keyof typeof COUPON_BOUNDS, int = false) => {
  const [lo, hi] = COUPON_BOUNDS[k];
  const n = z.coerce.number().min(lo, `Use ${lo} to ${hi}`).max(hi, `Use ${lo} to ${hi}`);
  return int ? n.int('Use a whole number') : n;
};

const schema = z
  .object({
    partnerRequests: z.boolean(),
    needsApproval: z.boolean(),
    masterCodes: z.boolean(),
    maxPercent: within('maxPercent'),
    maxFixed: within('maxFixed'),
    maxActive: within('maxActive', true),
    maxDays: within('maxDays', true),
    defaultMaxUses: within('defaultMaxUses', true).nullable(),
    minLength: within('minLength', true),
    maxLength: within('maxLength', true),
    blockedWords: z.array(z.string().max(40)).max(200),
  })
  .strict()
  .refine((s) => s.maxLength >= s.minLength, { message: 'The longest code must be at least the shortest' });

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'promo.view');
  if (denied) return denied;
  return NextResponse.json({ settings: await brandCouponSettings() });
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const before = await brandCouponSettings();
  const settings = couponSettings({
    ...parsed.data,
    blockedWords: parsed.data.blockedWords.map(cleanWord).filter(Boolean),
  });
  await prisma.brand.update({ where: { id: brandNow() }, data: { couponSettings: { ...settings } } });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId,
    action: 'coupon.settings',
    objectType: 'brand',
    objectId: brandNow(),
    payload: { before, after: settings },
  });
  return NextResponse.json({ settings });
}
