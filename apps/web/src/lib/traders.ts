/**
 * Traders (customers) for the back office (SPEC ADM-7): the list with attribution, purchases,
 * refunds and the commission earned on them, one trader's detail, and the manual event form
 * (EVT-9). Reassignment is in @fb/ingest (reassignTrader).
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { emailHash } from '@fb/ingest';
import { z } from 'zod';
import { countryCode } from '@/lib/country-input';

type Db = PrismaClient;

const csv = (v: unknown) =>
  typeof v === 'string' && v.trim()
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

export const tradersQuery = z.object({
  /** Trader ID on the platform, or an email (matched by its hash) */
  q: z.string().trim().max(200).optional(),
  affiliateId: z.string().max(40).optional(),
  /** "none" = traders no partner has */
  attributed: z.enum(['yes', 'none']).optional(),
  method: z.preprocess(csv, z.array(z.enum(['COOKIE', 'REFERRAL_CODE', 'PROMO_CODE', 'MANUAL'])).optional()),
  customer: z.enum(['yes', 'no']).optional(),
  country: countryCode.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(50),
});
export type TradersQuery = z.infer<typeof tradersQuery>;

export function tradersWhere(q: TradersQuery): Prisma.TraderWhereInput {
  const and: Prisma.TraderWhereInput[] = [];
  if (q.q) {
    and.push(
      q.q.includes('@')
        ? { emailHash: emailHash(q.q) }
        : { OR: [{ externalId: { contains: q.q, mode: 'insensitive' } }, { id: q.q }] },
    );
  }
  if (q.affiliateId) and.push({ affiliateId: q.affiliateId });
  if (q.attributed === 'none') and.push({ affiliateId: null });
  if (q.attributed === 'yes') and.push({ affiliateId: { not: null } });
  if (q.method?.length) and.push({ attributionMethod: { in: q.method } });
  if (q.customer === 'yes') and.push({ firstPurchaseAt: { not: null } });
  if (q.customer === 'no') and.push({ firstPurchaseAt: null });
  if (q.country) and.push({ country: q.country });
  if (q.from || q.to)
    and.push({
      createdAt: {
        ...(q.from && { gte: q.from }),
        ...(q.to && { lt: new Date(q.to.getTime() + 86_400_000) }),
      },
    });
  return and.length ? { AND: and } : {};
}

export interface TraderTotals {
  purchases: number;
  revenueCents: number;
  refunds: number;
  refundedCents: number;
  commissionCents: number;
}

/** Purchases (incl. resets), refunds (incl. chargebacks) and net commission per trader, base currency. */
export async function traderTotals(db: Db, traderIds: string[]): Promise<Map<string, TraderTotals>> {
  const out = new Map<string, TraderTotals>(
    traderIds.map((id) => [
      id,
      { purchases: 0, revenueCents: 0, refunds: 0, refundedCents: 0, commissionCents: 0 },
    ]),
  );
  if (!traderIds.length) return out;
  const [events, commissions] = await Promise.all([
    db.platformEvent.groupBy({
      by: ['traderId', 'type'],
      where: {
        traderId: { in: traderIds },
        type: { in: ['PURCHASE', 'RESET', 'REFUND', 'CHARGEBACK'] },
        status: { in: ['PROCESSED', 'UNATTRIBUTED'] },
      },
      _count: { _all: true },
      _sum: { netBaseCents: true },
    }),
    db.commission.groupBy({
      by: ['traderId'],
      where: { traderId: { in: traderIds }, status: { notIn: ['REJECTED', 'CANCELLED', 'REVERSED'] } },
      _sum: { amountCents: true, reversedCents: true },
    }),
  ]);
  for (const e of events) {
    const t = e.traderId ? out.get(e.traderId) : undefined;
    if (!t) continue;
    if (e.type === 'PURCHASE' || e.type === 'RESET') {
      t.purchases += e._count._all;
      t.revenueCents += e._sum.netBaseCents ?? 0;
    } else {
      t.refunds += e._count._all;
      t.refundedCents += e._sum.netBaseCents ?? 0;
    }
  }
  for (const c of commissions) {
    const t = c.traderId ? out.get(c.traderId) : undefined;
    if (t) t.commissionCents = (c._sum.amountCents ?? 0) - (c._sum.reversedCents ?? 0);
  }
  return out;
}

export async function listTraders(db: Db, q: TradersQuery, ids: string[] | null = null) {
  // Staff data scope (ROL-3): traders of the partners the caller sees; unattributed ones are
  // shown only to staff who see every partner
  const where = ids ? { AND: [tradersWhere(q), { affiliateId: { in: ids } }] } : tradersWhere(q);
  const [total, rows] = await Promise.all([
    db.trader.count({ where }),
    db.trader.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      select: {
        id: true,
        platform: true,
        externalId: true,
        country: true,
        attributionMethod: true,
        promoCode: true,
        signedUpAt: true,
        firstPurchaseAt: true,
        createdAt: true,
        affiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
        click: { select: { createdAt: true, campaign: { select: { key: true } }, s1: true } },
      },
    }),
  ]);
  const totals = await traderTotals(
    db,
    rows.map((r) => r.id),
  );
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id,
      platform: r.platform,
      externalId: r.externalId,
      country: r.country,
      method: r.attributionMethod,
      promoCode: r.promoCode,
      signedUpAt: r.signedUpAt,
      firstPurchaseAt: r.firstPurchaseAt,
      createdAt: r.createdAt,
      partner: r.affiliate
        ? { id: r.affiliate.id, name: r.affiliate.user.name, code: r.affiliate.referralCode }
        : null,
      click: r.click
        ? { at: r.click.createdAt, campaign: r.click.campaign?.key ?? null, s1: r.click.s1 }
        : null,
      ...(totals.get(r.id) as TraderTotals),
    })),
  };
}

// ─── Manual events (EVT-9) ───────────────────────────────────────────

export const manualEventInput = z
  .object({
    type: z.enum(['PURCHASE', 'RESET', 'REFUND', 'CHARGEBACK']),
    /** Amount in the currency, e.g. 99.00 */
    amount: z.coerce.number().positive('Enter the amount').max(1_000_000),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, 'Use a three-letter currency code'),
    occurredAt: z.coerce.date(),
    /** The order on the platform; for a refund, the purchase it reverses */
    orderId: z.string().trim().min(1, 'Enter the order ID').max(128),
    productExternalId: z.string().trim().max(128).optional(),
    note: z.string().trim().min(3, 'Say why this is entered by hand').max(500),
  })
  .refine((v) => v.occurredAt.getTime() <= Date.now() + 5 * 60_000, {
    message: 'The date cannot be in the future',
    path: ['occurredAt'],
  });
export type ManualEventInput = z.infer<typeof manualEventInput>;
