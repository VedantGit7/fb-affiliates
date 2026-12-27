import { findPlatform } from '@fb/platforms';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope, visibleAffiliateIds } from '@/lib/access';
import { withAudit } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('coupons');

/**
 * The partner a code belongs to, from what staff typed: a referral code (as partners and staff see it)
 * or the internal ID. Empty: a code for the whole programme. Unknown: an answer staff can act on.
 */
async function partnerFor(value: unknown): Promise<{ id: string | null } | { error: string }> {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return { id: null };
  const a = await prisma.affiliate.findFirst({
    where: { OR: [{ id: v }, { referralCode: v.toUpperCase() }] },
    select: { id: true },
  });
  return a ? { id: a.id } : { error: `No partner has the referral code ${v}` };
}

/** The signed-in staff member. The proxy and the permission check have already vetted them. */
function signedInStaff(request: NextRequest) {
  const staff = staffContext(request);
  return staff ? { id: staff.userId } : null;
}

/** Where a coupon stands on the trading platform (MTR-6). */
function pushStatus(c: {
  isActive: boolean;
  platformCodeId: string | null;
  pushedAt: Date | null;
  pushError: string | null;
  updatedAt: Date;
}): 'pushed' | 'waiting' | 'failed' | 'not_pushed' {
  if (c.pushError) return 'failed';
  if (!c.pushedAt || c.updatedAt > c.pushedAt) return 'waiting';
  return c.platformCodeId ? 'pushed' : 'not_pushed';
}

// GET: List all coupons
export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'promo.view');
  if (denied) return denied;

  const user = signedInStaff(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const visible = await visibleAffiliateIds(request);
  try {
    const [coupons, connectors] = await Promise.all([
      prisma.coupon.findMany({
        // Staff with a data scope see the programme's codes and their partners' codes
        ...(visible && { where: { OR: [{ affiliateId: null }, { affiliateId: { in: visible } }] } }),
        orderBy: { createdAt: 'desc' },
        include: { affiliate: { select: { referralCode: true } } },
      }),
      prisma.connector.findMany({
        where: { status: { in: ['ACTIVE', 'ERROR'] } },
        orderBy: { createdAt: 'asc' },
        select: { name: true, platform: true },
      }),
    ]);
    // Where promo codes are pushed (MTR-6): the first active connector whose platform takes them
    const pushTo = connectors.find((c) => findPlatform(c.platform)?.createPromoCodes)?.name ?? null;
    return NextResponse.json({
      success: true,
      pushTo,
      coupons: coupons.map(({ affiliate, ...c }) => ({
        ...c,
        partnerCode: affiliate?.referralCode ?? null,
        push: pushStatus(c),
      })),
    });
  } catch (error) {
    log.error('Admin coupons GET error', error);
    return NextResponse.json({ error: 'Failed to fetch coupons' }, { status: 500 });
  }
}

// POST: Create coupon
async function handlePOST(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;

  const user = signedInStaff(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json();
    const {
      code,
      description,
      discountType,
      discountValue,
      currency,
      maxUses,
      affiliateId,
      startsAt,
      expiresAt,
    } = body;

    if (!code || !discountValue) {
      return NextResponse.json({ error: 'Code and discount value are required' }, { status: 400 });
    }

    // Check unique
    const existing = await prisma.coupon.findUnique({ where: { code: code.toUpperCase() } });
    if (existing) {
      return NextResponse.json({ error: 'Coupon code already exists' }, { status: 400 });
    }
    const partner = await partnerFor(affiliateId);
    if ('error' in partner) return NextResponse.json({ error: partner.error }, { status: 400 });

    const coupon = await prisma.coupon.create({
      data: {
        code: code.toUpperCase(),
        description: description || null,
        discountType: discountType || 'PERCENTAGE',
        discountValue,
        currency: currency || 'USD',
        maxUses: maxUses || null,
        affiliateId: partner.id,
        startsAt: startsAt ? new Date(startsAt) : null,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        createdBy: user.id,
      },
    });

    return NextResponse.json({ success: true, coupon });
  } catch (error) {
    log.error('Admin coupons POST error', error);
    return NextResponse.json({ error: 'Failed to create coupon' }, { status: 500 });
  }
}

// PUT: Update coupon
async function handlePUT(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;

  const user = signedInStaff(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json();
    const { id } = body;

    if (!id) {
      return NextResponse.json({ error: 'Coupon ID required' }, { status: 400 });
    }

    // Only allow specific fields (prevent mass assignment)
    const allowedFields = [
      'code',
      'description',
      'discountType',
      'discountValue',
      'maxUses',
      'isActive',
      'expiresAt',
      'startsAt',
      'minimumAmount',
    ];
    const updates: Record<string, any> = {};
    for (const key of allowedFields) {
      if (key in body && body[key] !== undefined) updates[key] = body[key];
    }
    if (updates.expiresAt) updates.expiresAt = new Date(updates.expiresAt);
    if (updates.startsAt) updates.startsAt = new Date(updates.startsAt);
    if ('affiliateId' in body) {
      const partner = await partnerFor(body.affiliateId);
      if ('error' in partner) return NextResponse.json({ error: partner.error }, { status: 400 });
      updates.affiliateId = partner.id;
    }

    const coupon = await prisma.coupon.update({
      where: { id },
      data: updates,
    });

    return NextResponse.json({ success: true, coupon });
  } catch (error) {
    log.error('Admin coupons PUT error', error);
    return NextResponse.json({ error: 'Failed to update coupon' }, { status: 500 });
  }
}

// DELETE: Delete coupon
async function handleDELETE(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;

  const user = signedInStaff(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json();
    const { id } = body;

    if (!id) {
      return NextResponse.json({ error: 'Coupon ID required' }, { status: 400 });
    }

    // A code on the trading platform is turned off rather than deleted, so the platform hears of it
    const pushed = await prisma.coupon.findUnique({ where: { id }, select: { platformCodeId: true } });
    if (pushed?.platformCodeId)
      return NextResponse.json(
        {
          error:
            'This code is on the trading platform. Turn it off instead, so the platform stops taking it.',
        },
        { status: 409 },
      );
    await prisma.coupon.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    log.error('Admin coupons DELETE error', error);
    return NextResponse.json({ error: 'Failed to delete coupon' }, { status: 500 });
  }
}

export const POST = withAudit('coupon.create', 'coupon', handlePOST);
export const PUT = withAudit('coupon.update', 'coupon', handlePUT);
export const DELETE = withAudit('coupon.delete', 'coupon', handleDELETE);
