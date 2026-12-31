/**
 * Promo codes in the back office (SPEC PRT-5, MTR-6; 6.70). GET lists codes (programme-wide ones
 * and those of partners in the caller's data scope) with real use counts, where each stands, how
 * it was made and its push to the trading platform. POST makes one, PUT changes one (pause, end,
 * dates, discount, partner), DELETE removes one never pushed. All audited.
 *
 * Staff with a data scope work on their partners' codes; a programme-wide code (no partner) needs
 * access to every partner. Staff are not held to the partner limits: they decide.
 */
import { findPlatform } from '@fb/platforms';
import { cleanCode, codeProblem, couponState } from '@fb/shared/coupons';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, requireFullScope, visibleAffiliateIds } from '@/lib/access';
import { withAudit } from '@/lib/audit';
import { codeResults, codeTaken, codeUses } from '@/lib/coupons';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

/** Where a coupon stands on the trading platform (MTR-6). */
function pushStatus(c: {
  platformCodeId: string | null;
  pushedAt: Date | null;
  pushError: string | null;
  updatedAt: Date;
}): 'pushed' | 'waiting' | 'failed' | 'not_pushed' {
  if (c.pushError) return 'failed';
  if (!c.pushedAt || c.updatedAt > c.pushedAt) return 'waiting';
  return c.platformCodeId ? 'pushed' : 'not_pushed';
}

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'promo.view');
  if (denied) return denied;
  const visible = await visibleAffiliateIds(request);
  const [coupons, connectors] = await Promise.all([
    prisma.coupon.findMany({
      ...(visible && { where: { OR: [{ affiliateId: null }, { affiliateId: { in: visible } }] } }),
      orderBy: { createdAt: 'desc' },
      take: 2000,
      include: {
        affiliate: { select: { referralCode: true, user: { select: { name: true, email: true } } } },
        request: {
          select: {
            id: true,
            requestedBy: { select: { referralCode: true, user: { select: { name: true } } } },
          },
        },
      },
    }),
    prisma.connector.findMany({
      where: { status: { in: ['ACTIVE', 'ERROR'] } },
      orderBy: { createdAt: 'asc' },
      select: { name: true, platform: true },
    }),
  ]);
  // Where promo codes are pushed (MTR-6): the first active connector whose platform takes them
  const pushTo = connectors.find((c) => findPlatform(c.platform)?.createPromoCodes)?.name ?? null;
  const uses = await codeUses(coupons.map((c) => c.code));
  const results = await codeResults(coupons.filter((c) => c.affiliateId));
  const now = new Date();
  return NextResponse.json({
    success: true,
    pushTo,
    canProgramme: visible === null,
    coupons: coupons.map(({ affiliate, request: req, ...c }) => {
      const u = uses.get(c.code.toUpperCase());
      const r = results.get(c.code.toUpperCase());
      return {
        ...c,
        partnerCode: affiliate?.referralCode ?? null,
        partnerName: affiliate ? affiliate.user.name || affiliate.user.email : null,
        // Asked for by a master for this partner
        requestedBy:
          req && req.requestedBy.referralCode !== affiliate?.referralCode
            ? { referralCode: req.requestedBy.referralCode, name: req.requestedBy.user.name }
            : null,
        uses: u?.uses ?? 0,
        netRevenueCents: u?.netRevenueCents ?? 0,
        tradersWon: r?.tradersWon ?? 0,
        commissionCents: r?.commissionCents ?? 0,
        state: couponState(c, u?.uses ?? 0, now),
        push: pushStatus(c),
      };
    }),
  });
}

const day = z
  .union([z.string().min(1), z.null()])
  .optional()
  .transform((v, ctx) => {
    if (v == null) return v;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({ code: 'custom', message: 'Use a valid date' });
      return z.NEVER;
    }
    return d;
  });

const fields = {
  code: z.string().trim().min(1, 'Type a code').max(40).transform(cleanCode),
  description: z.string().trim().max(500).nullable().optional(),
  discountType: z.enum(['PERCENTAGE', 'FIXED']),
  discountValue: z.coerce.number().positive('The discount must be above 0').max(100_000),
  /** For a fixed discount; the public API sends it (USD by default) */
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Use a three-letter currency code')
    .optional(),
  maxUses: z.coerce.number().int().min(1).max(10_000_000).nullable().optional(),
  startsAt: day,
  expiresAt: day,
  isActive: z.boolean().optional(),
  /** The partner's ID; null or empty: a code for the whole programme */
  affiliateId: z
    .string()
    .trim()
    .max(40)
    .nullable()
    .optional()
    .transform((v) => v || null),
};

const createSchema = z.object(fields).strict();
const updateSchema = z
  .object({ id: z.string().min(1).max(40), ...fields })
  .partial({
    code: true,
    discountType: true,
    discountValue: true,
  })
  .strict();

function datesWrong(d: {
  startsAt?: Date | null;
  expiresAt?: Date | null;
  discountType?: string;
  discountValue?: number;
}) {
  if (d.startsAt && d.expiresAt && d.expiresAt <= d.startsAt) return 'The end date must be after the start';
  if (d.discountType === 'PERCENTAGE' && d.discountValue != null && d.discountValue > 100)
    return 'A percentage discount can be at most 100%';
  return null;
}

/** The partner must be one the caller sees; a programme-wide code needs every partner. */
async function partnerAllowed(request: NextRequest, affiliateId: string | null) {
  if (!affiliateId) return requireFullScope(request);
  const exists = await prisma.affiliate.count({ where: { id: affiliateId } });
  if (!exists || !inScope(await visibleAffiliateIds(request), affiliateId))
    return bad('Partner not found', 404);
  return null;
}

async function handlePOST(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  if (!staff) return bad('Unauthorized', 401);
  const parsed = createSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? 'Invalid input');
  const d = parsed.data;
  const wrong =
    codeProblem(d.code, { minLength: 3, maxLength: 40, blockedWords: [] }, { staff: true }) ?? datesWrong(d);
  if (wrong) return bad(wrong);
  const outside = await partnerAllowed(request, d.affiliateId);
  if (outside) return outside;
  const taken = await codeTaken(prisma, d.code);
  if (taken) return bad(taken);
  const coupon = await prisma.coupon.create({
    data: {
      code: d.code,
      description: d.description || null,
      discountType: d.discountType,
      discountValue: d.discountValue,
      currency: d.currency ?? 'USD',
      maxUses: d.maxUses ?? null,
      affiliateId: d.affiliateId,
      startsAt: d.startsAt ?? null,
      expiresAt: d.expiresAt ?? null,
      isActive: d.isActive ?? true,
      createdBy: staff.userId,
      createdVia: 'STAFF',
    },
  });
  return NextResponse.json({ success: true, coupon });
}

async function handlePUT(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const raw = await request.json().catch(() => ({}));
  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? 'Invalid input');
  const { id, ...d } = parsed.data;
  // The partner changes only when it was sent (the schema turns a missing one into null)
  const movesPartner = !!raw && typeof raw === 'object' && 'affiliateId' in raw;
  const current = await prisma.coupon.findUnique({ where: { id } });
  if (!current) return bad('Coupon not found', 404);
  // The code as it is and as it will be must both be within the caller's scope
  const outside =
    (await partnerAllowed(request, current.affiliateId)) ??
    (movesPartner && d.affiliateId !== current.affiliateId
      ? await partnerAllowed(request, d.affiliateId ?? null)
      : null);
  if (outside) return outside;
  const after = {
    startsAt: d.startsAt !== undefined ? d.startsAt : current.startsAt,
    expiresAt: d.expiresAt !== undefined ? d.expiresAt : current.expiresAt,
    discountType: d.discountType ?? current.discountType,
    discountValue: d.discountValue ?? current.discountValue,
  };
  const wrong = datesWrong(after);
  if (wrong) return bad(wrong);
  if (d.code && d.code !== current.code) {
    if (current.platformCodeId)
      return bad(
        'This code is on the trading platform: its name cannot change. End it and make a new one.',
        409,
      );
    const fmt = codeProblem(d.code, { minLength: 3, maxLength: 40, blockedWords: [] }, { staff: true });
    if (fmt) return bad(fmt);
    const taken = await codeTaken(prisma, d.code, { exceptCouponId: id });
    if (taken) return bad(taken);
  }
  const coupon = await prisma.coupon.update({
    where: { id },
    data: {
      ...(d.code !== undefined && { code: d.code }),
      ...(d.description !== undefined && { description: d.description || null }),
      ...(d.discountType !== undefined && { discountType: d.discountType }),
      ...(d.discountValue !== undefined && { discountValue: d.discountValue }),
      ...(d.currency !== undefined && { currency: d.currency }),
      ...(d.maxUses !== undefined && { maxUses: d.maxUses }),
      ...(d.startsAt !== undefined && { startsAt: d.startsAt }),
      ...(d.expiresAt !== undefined && { expiresAt: d.expiresAt }),
      ...(d.isActive !== undefined && { isActive: d.isActive }),
      ...(movesPartner && { affiliateId: d.affiliateId ?? null }),
    },
  });
  return NextResponse.json({ success: true, coupon });
}

async function handleDELETE(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!id) return bad('Coupon ID required');
  const c = await prisma.coupon.findUnique({
    where: { id },
    select: { code: true, platformCodeId: true, affiliateId: true },
  });
  if (!c) return bad('Coupon not found', 404);
  const outside = await partnerAllowed(request, c.affiliateId);
  if (outside) return outside;
  // A code on the trading platform is turned off rather than deleted, so the platform hears of it
  if (c.platformCodeId)
    return bad(
      'This code is on the trading platform. Turn it off instead, so the platform stops taking it.',
      409,
    );
  // A code that was used stays, so its sales keep their history: end it instead
  if ((await codeUses([c.code])).size > 0)
    return bad('This code was used. End it instead, so its sales keep their history.', 409);
  await prisma.coupon.delete({ where: { id } });
  return NextResponse.json({ success: true });
}

export const POST = withAudit('coupon.create', 'coupon', handlePOST);
export const PUT = withAudit('coupon.update', 'coupon', handlePUT);
export const DELETE = withAudit('coupon.delete', 'coupon', handleDELETE);
