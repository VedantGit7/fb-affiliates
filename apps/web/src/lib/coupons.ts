/**
 * Promo codes on the server (SPEC PRT-5, MTR-6; OPEN-ITEMS 6.70): whether a code is free, how many
 * codes a partner has, partners' and masters' requests, staff decisions on them, real use counts
 * and the emails and notices that go with them. The rules themselves are in @fb/shared/coupons.
 *
 * A request waits for staff when the programme says so; otherwise one within the limits becomes a
 * live code at once. Approving makes the coupon, which the worker then pushes to the trading
 * platform (promo-push) like any other.
 */
import type { Prisma } from '@fb/db';
import {
  type CouponSettings,
  cleanCode,
  codeProblem,
  couponLimits,
  couponSettings,
  type DiscountType,
  datesProblem,
  defaultEnd,
  discountProblem,
  effectiveLimits,
} from '@fb/shared/coupons';
import { logger } from '@fb/telemetry/log';
import { after } from 'next/server';
import { z } from 'zod';
import { brandNow } from './brand-context';
import { notify, tellStaffOf } from './notify';
import { prisma } from './prisma';

const log = logger('coupons');

type Db = Prisma.TransactionClient | typeof prisma;

export async function brandCouponSettings(brandId = brandNow()): Promise<CouponSettings> {
  const b = await prisma.brand.findUnique({ where: { id: brandId }, select: { couponSettings: true } });
  return couponSettings(b?.couponSettings);
}

/** Why a code cannot be used (null: it is free): a code, a waiting request or a friend code has it. */
export async function codeTaken(
  db: Db,
  code: string,
  opts: { exceptRequestId?: string; exceptCouponId?: string } = {},
): Promise<string | null> {
  const insensitive = { equals: code, mode: 'insensitive' as const };
  const [coupon, waiting, friend, member] = await Promise.all([
    db.coupon.findFirst({
      where: { code: insensitive, ...(opts.exceptCouponId && { id: { not: opts.exceptCouponId } }) },
      select: { id: true },
    }),
    db.couponRequest.findFirst({
      where: {
        code: insensitive,
        status: 'PENDING',
        ...(opts.exceptRequestId && { id: { not: opts.exceptRequestId } }),
      },
      select: { id: true },
    }),
    db.friendCode.count({ where: { code: insensitive } }),
    db.friendMember.count({ where: { code: insensitive } }),
  ]);
  if (coupon) return 'This code is taken';
  if (waiting) return 'Someone has already asked for this code';
  if (friend || member) return 'This code is taken';
  return null;
}

/** Live codes of a partner (on and not ended) plus the ones waiting for them. */
export async function codesHeld(db: Db, affiliateId: string, now = new Date()): Promise<number> {
  const [live, waiting] = await Promise.all([
    db.coupon.count({
      where: { affiliateId, isActive: true, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    }),
    db.couponRequest.count({ where: { affiliateId, status: 'PENDING' } }),
  ]);
  return live + waiting;
}

/** The limits a partner works within: their own over the programme's. */
export async function limitsOf(affiliateId: string, settings: CouponSettings) {
  const a = await prisma.affiliate.findUnique({ where: { id: affiliateId }, select: { couponLimits: true } });
  return effectiveLimits(settings, couponLimits(a?.couponLimits));
}

const day = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v, ctx) => {
    if (!v) return v === undefined ? undefined : null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({ code: 'custom', message: 'Use a valid date' });
      return z.NEVER;
    }
    return d;
  });

/** What a partner sends to ask for a code (for themselves or a sub). */
export const requestSchema = z
  .object({
    code: z.string().max(60).transform(cleanCode),
    discountType: z.enum(['PERCENTAGE', 'FIXED']),
    discountValue: z.coerce.number().positive('The discount must be above 0').max(100_000),
    maxUses: z.coerce.number().int().min(1, 'Use at least 1').max(10_000_000).nullable().optional(),
    startsAt: day,
    expiresAt: day,
    note: z.string().max(500).nullable().optional(),
  })
  .strict();

export interface RequestInput {
  code: string;
  discountType: DiscountType;
  discountValue: number;
  maxUses?: number | null;
  startsAt?: Date | null;
  expiresAt?: Date | null;
  note?: string | null;
}

/**
 * What is wrong with a request (null: fine). The discount and dates are held to the limits of the
 * partner asking (a master's, for their subs); the number of codes to those of the partner it is for.
 */
export async function requestProblem(
  db: Db,
  input: RequestInput,
  who: { byId: string; forId: string },
  settings: CouponSettings,
  opts: { exceptRequestId?: string; now?: Date } = {},
): Promise<string | null> {
  const now = opts.now ?? new Date();
  const fmt = codeProblem(input.code, settings);
  if (fmt) return fmt;
  const by = await limitsOf(who.byId, settings);
  const off = discountProblem(input, by);
  if (off) return off;
  const dates = datesProblem(
    { startsAt: input.startsAt ?? null, expiresAt: input.expiresAt ?? null },
    by.maxDays,
    now,
  );
  if (dates) return dates;
  const taken = await codeTaken(db, input.code, { exceptRequestId: opts.exceptRequestId });
  if (taken) return taken;
  if (!opts.exceptRequestId) {
    const forLimits = who.forId === who.byId ? by : await limitsOf(who.forId, settings);
    if ((await codesHeld(db, who.forId, now)) >= forLimits.maxActive)
      return who.forId === who.byId
        ? `You can have at most ${forLimits.maxActive} codes at once`
        : `This partner can have at most ${forLimits.maxActive} codes at once`;
  }
  return null;
}

const discountText = (type: string, value: number) =>
  type === 'FIXED' ? `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : `${value}%`;

/** Makes the coupon of an approved request; the caller marks the request. */
async function couponFor(
  tx: Prisma.TransactionClient,
  r: {
    brandId: string;
    affiliateId: string;
    requestedById: string;
    code: string;
    discountType: string;
    discountValue: number;
    maxUses: number | null;
    startsAt: Date | null;
    expiresAt: Date | null;
    note: string | null;
  },
  createdBy: string,
) {
  return tx.coupon.create({
    data: {
      brandId: r.brandId,
      code: r.code,
      description: r.note,
      discountType: r.discountType,
      discountValue: r.discountValue,
      maxUses: r.maxUses,
      startsAt: r.startsAt,
      expiresAt: r.expiresAt,
      affiliateId: r.affiliateId,
      createdBy,
      createdVia: r.requestedById === r.affiliateId ? 'REQUEST' : 'MASTER',
    },
    select: { id: true },
  });
}

export type MadeRequest = { id: string; status: 'PENDING' | 'APPROVED'; couponId: string | null };

/**
 * A partner asks for a code (for themselves, or as a master for a sub). Checked against the rules
 * first. Waits for staff, or goes live at once when the programme needs no approval.
 */
export async function makeRequest(
  input: RequestInput,
  who: { byId: string; forId: string; byUserId: string },
  settings: CouponSettings,
  now = new Date(),
): Promise<{ ok: true; request: MadeRequest } | { ok: false; error: string }> {
  const problem = await requestProblem(prisma, input, who, settings, { now });
  if (problem) return { ok: false, error: problem };
  const limits = await limitsOf(who.byId, settings);
  const data = {
    brandId: brandNow(),
    affiliateId: who.forId,
    requestedById: who.byId,
    code: input.code,
    discountType: input.discountType,
    discountValue: input.discountValue,
    maxUses: input.maxUses ?? settings.defaultMaxUses,
    startsAt: input.startsAt ?? null,
    // A code ends at the latest the rules allow when the partner chose no end
    expiresAt: input.expiresAt ?? defaultEnd(input.startsAt ?? null, limits.maxDays, now),
    note: input.note?.trim() || null,
  };
  try {
    const request = await prisma.$transaction(async (tx) => {
      if (settings.needsApproval) {
        const r = await tx.couponRequest.create({ data, select: { id: true } });
        return { id: r.id, status: 'PENDING' as const, couponId: null };
      }
      const c = await couponFor(tx, data, who.byUserId);
      const r = await tx.couponRequest.create({
        data: { ...data, status: 'APPROVED', decidedAt: now, couponId: c.id },
        select: { id: true },
      });
      return { id: r.id, status: 'APPROVED' as const, couponId: c.id };
    });
    // Every staff member with promo.manage gets a notice: done after the answer, so the partner
    // (or a master sending many) does not wait for it
    if (request.status === 'PENDING') after(() => tellStaffAboutRequest(request.id));
    else await tellAboutLiveCode(request.id);
    return { ok: true, request };
  } catch (e) {
    // Two requests for one code at the same moment: the unique index decides
    if ((e as { code?: string }).code === 'P2002') return { ok: false, error: 'This code is taken' };
    throw e;
  }
}

export interface Decision {
  /** Staff may change the discount and dates when approving */
  discountType?: DiscountType;
  discountValue?: number;
  maxUses?: number | null;
  startsAt?: Date | null;
  expiresAt?: Date | null;
}

/** Staff approve a waiting request: the coupon is made and the partner hears of it. */
export async function approveRequest(
  id: string,
  staffUserId: string,
  change: Decision = {},
  now = new Date(),
): Promise<{ ok: true; couponId: string } | { ok: false; error: string; status: number }> {
  const r = await prisma.couponRequest.findUnique({ where: { id } });
  if (!r) return { ok: false, error: 'Request not found', status: 404 };
  if (r.status !== 'PENDING') return { ok: false, error: 'This request was already decided', status: 409 };
  const decided = {
    ...r,
    discountType: change.discountType ?? r.discountType,
    discountValue: change.discountValue ?? r.discountValue,
    maxUses: change.maxUses !== undefined ? change.maxUses : r.maxUses,
    startsAt: change.startsAt !== undefined ? change.startsAt : r.startsAt,
    expiresAt: change.expiresAt !== undefined ? change.expiresAt : r.expiresAt,
  };
  if (decided.expiresAt && decided.expiresAt <= (decided.startsAt ?? now))
    return { ok: false, error: 'The end date must be after the start', status: 400 };
  try {
    const couponId = await prisma.$transaction(async (tx) => {
      // The request still waits (two staff deciding at once: the first wins)
      const marked = await tx.couponRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'APPROVED',
          decidedById: staffUserId,
          decidedAt: now,
          discountType: decided.discountType,
          discountValue: decided.discountValue,
          maxUses: decided.maxUses,
          startsAt: decided.startsAt,
          expiresAt: decided.expiresAt,
        },
      });
      if (marked.count !== 1) throw new Decided();
      const c = await couponFor(tx, decided, staffUserId);
      await tx.couponRequest.update({ where: { id }, data: { couponId: c.id } });
      return c.id;
    });
    await tellAboutLiveCode(id, { decided: true });
    return { ok: true, couponId };
  } catch (e) {
    if (e instanceof Decided) return { ok: false, error: 'This request was already decided', status: 409 };
    if ((e as { code?: string }).code === 'P2002')
      return {
        ok: false,
        error: 'A code with this name was made meanwhile: decline the request',
        status: 409,
      };
    throw e;
  }
}

class Decided extends Error {}

/** Staff decline a waiting request; the partner who asked sees why. */
export async function declineRequest(
  id: string,
  staffUserId: string,
  reason: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const marked = await prisma.couponRequest.updateMany({
    where: { id, status: 'PENDING' },
    data: { status: 'DECLINED', reason: reason.trim(), decidedById: staffUserId, decidedAt: now },
  });
  if (marked.count !== 1) {
    const exists = await prisma.couponRequest.count({ where: { id } });
    return exists
      ? { ok: false, error: 'This request was already decided', status: 409 }
      : { ok: false, error: 'Request not found', status: 404 };
  }
  await tellDeclined(id);
  return { ok: true };
}

// ─── Who hears about it ──────────────────────────────────────────────

const requestWithPeople = (id: string) =>
  prisma.couponRequest.findUnique({
    where: { id },
    include: {
      affiliate: { select: { id: true, userId: true, user: { select: { name: true, email: true } } } },
      requestedBy: { select: { id: true, userId: true, user: { select: { name: true, email: true } } } },
    },
  });

async function tellStaffAboutRequest(id: string) {
  try {
    const r = await requestWithPeople(id);
    if (!r) return;
    const who = r.requestedBy.user.name || r.requestedBy.user.email;
    await tellStaffOf({
      permission: 'promo.manage',
      affiliateId: r.affiliateId,
      category: 'coupon_requests',
      kind: 'staff.coupon_request',
      title:
        r.affiliateId === r.requestedById
          ? `${who} asks for the promo code ${r.code}`
          : `${who} asks for the promo code ${r.code} for ${r.affiliate.user.name || r.affiliate.user.email}`,
      body: `${discountText(r.discountType, r.discountValue)} off${r.note ? ` · ${r.note}` : ''}`,
      url: '/admin/coupons?tab=requests',
      dedupeKey: `coupon-request:${id}`,
    });
  } catch (e) {
    log.error('staff could not be told about a promo code request', e);
  }
}

/** A code is live: the partner who asked hears (when staff decided), and a sub hears from their master. */
async function tellAboutLiveCode(id: string, opts: { decided?: boolean } = {}) {
  try {
    const r = await requestWithPeople(id);
    if (!r) return;
    const facts = {
      code: r.code,
      discount: discountText(r.discountType, r.discountValue),
      startsAt: r.startsAt?.toISOString() ?? null,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      maxUses: r.maxUses,
    };
    const forOther = r.affiliateId !== r.requestedById;
    if (opts.decided)
      await notify({
        kind: 'promo_code_approved',
        to: r.requestedBy.user.email,
        userId: r.requestedBy.userId,
        affiliateId: r.requestedById,
        data: { ...facts, forName: forOther ? r.affiliate.user.name || r.affiliate.user.email : null },
        dedupeKey: `promo-approved:${id}`,
      });
    if (forOther)
      await notify({
        kind: 'promo_code_given',
        to: r.affiliate.user.email,
        userId: r.affiliate.userId,
        affiliateId: r.affiliateId,
        data: { ...facts, byName: r.requestedBy.user.name || r.requestedBy.user.email },
        dedupeKey: `promo-given:${id}`,
      });
  } catch (e) {
    log.error('a partner could not be told about a promo code', e);
  }
}

async function tellDeclined(id: string) {
  try {
    const r = await requestWithPeople(id);
    if (!r) return;
    await notify({
      kind: 'promo_code_declined',
      to: r.requestedBy.user.email,
      userId: r.requestedBy.userId,
      affiliateId: r.requestedById,
      data: {
        code: r.code,
        reason: r.reason,
        forName: r.affiliateId !== r.requestedById ? r.affiliate.user.name || r.affiliate.user.email : null,
      },
      dedupeKey: `promo-declined:${id}`,
    });
  } catch (e) {
    log.error('a partner could not be told about a declined promo code', e);
  }
}

// ─── Use counts ─────────────────────────────────────────────────────

export interface CodeUse {
  uses: number;
  netRevenueCents: number;
  discountCents: number;
}

/**
 * How often each code was used: purchases and resets with it that were processed, whoever they
 * credited (the platform's own count of uses, which max uses limits). Codes in capitals.
 */
export async function codeUses(codes: string[], brandId = brandNow()): Promise<Map<string, CodeUse>> {
  const out = new Map<string, CodeUse>();
  if (!codes.length) return out;
  const rows = await prisma.$queryRaw<{ code: string; n: bigint; net: bigint | null; off: bigint | null }[]>`
    SELECT upper(coupon) AS code, count(*) AS n, sum(net_base_cents) AS net, sum(discount_cents) AS off
    FROM events
    WHERE brand_id = ${brandId} AND coupon IS NOT NULL AND upper(coupon) = ANY(${codes.map((c) => c.toUpperCase())})
      AND status::text = 'PROCESSED' AND type::text IN ('PURCHASE', 'RESET')
    GROUP BY 1`;
  for (const r of rows)
    out.set(r.code, {
      uses: Number(r.n),
      netRevenueCents: Number(r.net ?? 0),
      discountCents: Number(r.off ?? 0),
    });
  return out;
}

/** Per code of one partner (or several): traders won with it and the commission it earned them. */
export async function codeResults(
  coupons: { code: string; affiliateId: string | null }[],
): Promise<Map<string, { tradersWon: number; commissionCents: number }>> {
  const out = new Map<string, { tradersWon: number; commissionCents: number }>();
  await Promise.all(
    coupons.map(async (c) => {
      if (!c.affiliateId) return;
      const coupon = { equals: c.code, mode: 'insensitive' as const };
      const [traders, commission] = await Promise.all([
        prisma.trader.count({
          where: { affiliateId: c.affiliateId, attributionMethod: 'PROMO_CODE', promoCode: coupon },
        }),
        prisma.commission.aggregate({
          where: {
            affiliateId: c.affiliateId,
            status: { notIn: ['REJECTED', 'CANCELLED'] },
            event: { coupon },
          },
          _sum: { amountCents: true, reversedCents: true },
        }),
      ]);
      out.set(c.code.toUpperCase(), {
        tradersWon: traders,
        commissionCents: (commission._sum.amountCents ?? 0) - (commission._sum.reversedCents ?? 0),
      });
    }),
  );
  return out;
}

export { discountText };
