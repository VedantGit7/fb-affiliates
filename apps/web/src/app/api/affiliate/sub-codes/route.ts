/**
 * Promo codes a master makes for their own sub-affiliates (6.70), when the programme allows it.
 * GET: each direct sub with their codes and what each brought (uses, traders won, sales), the
 * master's waiting and declined requests for them, the master's groups and limits.
 * POST { subIds | groupId | all, pattern, discountType, discountValue, maxUses?, startsAt?,
 * expiresAt?, note?, preview }: one code per sub from the pattern ({CODE}, {NAME}, {FIRST}; with one
 * sub, a plain code), each held to the master's limits. With preview, shows what would be made.
 * Each goes through the same approval as partners' own requests. Audited.
 */
import { cleanCode, codeFromPattern, couponState, patternHasToken } from '@fb/shared/coupons';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import {
  brandCouponSettings,
  codeUses,
  limitsOf,
  makeRequest,
  requestProblem,
  requestSchema,
} from '@/lib/coupons';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

async function master(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.subs.manage' });
  if ('response' in me) return me;
  if (!me.permissions.has('portal.promo.request'))
    return {
      response: NextResponse.json(
        { error: 'You do not have permission to do this', code: 'FORBIDDEN' },
        { status: 403 },
      ),
    };
  const settings = await brandCouponSettings(me.affiliate.brandId);
  if (!settings.masterCodes)
    return {
      response: NextResponse.json(
        { error: 'Making promo codes for sub-affiliates is turned off. Ask your manager.' },
        { status: 403 },
      ),
    };
  return { me, settings };
}

export async function GET(request: NextRequest) {
  const found = await master(request);
  if ('response' in found) return found.response;
  const { me, settings } = found;
  const id = me.affiliate.id;
  const [subs, groups, requests] = await Promise.all([
    prisma.affiliate.findMany({
      where: { masterId: id, status: { in: ['ACTIVE', 'PENDING', 'SUSPENDED'] } },
      orderBy: { createdAt: 'asc' },
      take: 1000,
      select: {
        id: true,
        referralCode: true,
        status: true,
        masterGroupId: true,
        user: { select: { name: true } },
        promoCodes: {
          orderBy: { createdAt: 'desc' },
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
        },
      },
    }),
    prisma.masterSubGroup.findMany({
      where: { masterId: id },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, _count: { select: { members: true } } },
    }),
    prisma.couponRequest.findMany({
      where: { requestedById: id, NOT: { affiliateId: id }, status: { in: ['PENDING', 'DECLINED'] } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        affiliateId: true,
        code: true,
        discountType: true,
        discountValue: true,
        maxUses: true,
        startsAt: true,
        expiresAt: true,
        note: true,
        status: true,
        reason: true,
        createdAt: true,
      },
    }),
  ]);
  const all = subs.flatMap((s) => s.promoCodes.map((c) => ({ ...c, affiliateId: s.id })));
  const uses = await codeUses(
    all.map((c) => c.code),
    me.affiliate.brandId,
  );
  const results = new Map<string, { tradersWon: number; netRevenueCents: number; sales: number }>();
  await Promise.all(
    all.map(async (c) => {
      const coupon = { equals: c.code, mode: 'insensitive' as const };
      const [sales, traders] = await Promise.all([
        prisma.platformEvent.aggregate({
          where: {
            affiliateId: c.affiliateId,
            coupon,
            status: 'PROCESSED',
            type: { in: ['PURCHASE', 'RESET'] },
          },
          _count: { _all: true },
          _sum: { netBaseCents: true },
        }),
        prisma.trader.count({
          where: { affiliateId: c.affiliateId, attributionMethod: 'PROMO_CODE', promoCode: coupon },
        }),
      ]);
      results.set(c.id, {
        sales: sales._count._all,
        netRevenueCents: sales._sum.netBaseCents ?? 0,
        tradersWon: traders,
      });
    }),
  );
  const now = new Date();
  const limits = await limitsOf(id, settings);
  return NextResponse.json({
    needsApproval: settings.needsApproval,
    limits: { ...limits, minLength: settings.minLength, maxLength: settings.maxLength },
    groups: groups.map((g) => ({ id: g.id, name: g.name, members: g._count.members })),
    subs: subs.map(({ promoCodes, user, ...s }) => ({
      ...s,
      name: user.name,
      codes: promoCodes.map((c) => ({
        ...c,
        state: couponState(c, uses.get(c.code.toUpperCase())?.uses ?? 0, now),
        totalUses: uses.get(c.code.toUpperCase())?.uses ?? 0,
        ...(results.get(c.id) ?? { sales: 0, netRevenueCents: 0, tradersWon: 0 }),
      })),
    })),
    requests,
  });
}

const schema = requestSchema
  .omit({ code: true })
  .extend({
    pattern: z.string().trim().min(1, 'Type a code or a pattern').max(60),
    subIds: z.array(z.string().max(40)).max(1000).optional(),
    groupId: z.string().max(40).optional(),
    all: z.boolean().optional(),
    preview: z.boolean().default(true),
  })
  .strict();

export async function POST(request: NextRequest) {
  const found = await master(request);
  if ('response' in found) return found.response;
  const { me, settings } = found;
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { pattern, subIds, groupId, all, preview, ...rest } = parsed.data;
  if (!subIds?.length && !groupId && !all)
    return NextResponse.json({ error: 'Choose sub-affiliates, a group or all of them' }, { status: 400 });
  const subs = await prisma.affiliate.findMany({
    where: {
      masterId: me.affiliate.id,
      ...(all
        ? {}
        : {
            OR: [
              ...(subIds?.length ? [{ id: { in: subIds } }] : []),
              ...(groupId ? [{ masterGroupId: groupId, masterGroup: { masterId: me.affiliate.id } }] : []),
            ],
          }),
    },
    orderBy: { createdAt: 'asc' },
    take: 1000,
    select: { id: true, status: true, referralCode: true, user: { select: { name: true } } },
  });
  if (!subs.length) return NextResponse.json({ error: 'No sub-affiliates chosen' }, { status: 400 });
  const tokens = patternHasToken(pattern);
  if (!tokens && subs.length > 1)
    return NextResponse.json(
      { error: 'For several sub-affiliates use {CODE}, {NAME} or {FIRST}, so each gets their own code' },
      { status: 400 },
    );
  const lines: { subId: string; name: string | null; code: string; problem: string | null }[] = [];
  const seen = new Set<string>();
  for (const s of subs) {
    const code = tokens
      ? codeFromPattern(pattern, { referralCode: s.referralCode, name: s.user.name })
      : cleanCode(pattern);
    const problem =
      s.status !== 'ACTIVE'
        ? 'Not active'
        : seen.has(code)
          ? 'The same code twice'
          : await requestProblem(prisma, { ...rest, code }, { byId: me.affiliate.id, forId: s.id }, settings);
    seen.add(code);
    lines.push({ subId: s.id, name: s.user.name, code, problem });
  }
  const ready = lines.filter((l) => !l.problem);
  if (preview)
    return NextResponse.json({ lines, ready: ready.length, needsApproval: settings.needsApproval });

  const userId = request.headers.get('x-user-id') ?? me.affiliate.userId;
  let made = 0;
  for (const l of ready) {
    const out = await makeRequest(
      { ...rest, code: l.code },
      { byId: me.affiliate.id, forId: l.subId, byUserId: userId },
      settings,
    );
    if (out.ok) made++;
    else l.problem = out.error;
  }
  await logAuditAction({
    request,
    actorId: userId,
    action: 'coupon.master_codes',
    objectType: 'AFFILIATE',
    objectId: me.affiliate.id,
    payload: {
      ...rest,
      pattern,
      made,
      codes: lines
        .filter((l) => !l.problem)
        .map((l) => l.code)
        .slice(0, 200),
      ...(me.memberId && { teamMemberId: me.memberId }),
    },
  });
  return NextResponse.json({ lines, ready: ready.length, made, needsApproval: settings.needsApproval });
}
