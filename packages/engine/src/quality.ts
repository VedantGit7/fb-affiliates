/**
 * Customer quality rules against the database (SPEC DRM-1). The rules are in quality-rules.ts.
 *
 *   qualityRules(db, brandId)        the brand's enabled rules
 *   holdForQuality(tx, eventId, …)   after the fraud check, a sale a rule matches is held: review
 *                                    status PENDING and a fraud_reviews row with heldFor
 *                                    "quality_window", the rules as they were and when the wait
 *                                    ends. It earns nothing and does not count toward tiers.
 *   qualityResult(db, reviewId)      once the wait is over: each rule's check against what the
 *                                    customer did in its window (refunds, trades)
 *
 * Deciding the outcome (release, review or reject) is in @fb/ingest reviews.ts, which also runs
 * the commission engine and queues the notices.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import {
  holdUntil,
  type QualityOutcome,
  type QualityRuleShape,
  type QualitySale,
  readQualitySnapshot,
  ruleCheck,
  ruleMatches,
} from './quality-rules';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

export const QUALITY_WINDOW = 'quality_window';
export const QUALITY_FAILED = 'quality';
/** heldFor values that come from quality rules (not fraud) */
export const QUALITY_HELD_FOR = [QUALITY_WINDOW, QUALITY_FAILED] as const;

/** A sale type the rules can hold */
const HOLDABLE = ['PURCHASE', 'RESET'];

type RuleRow = {
  id: string;
  name: string;
  event: QualityRuleShape['event'];
  check: QualityRuleShape['check'];
  percent: Prisma.Decimal | null;
  minTrades: number | null;
  durationHours: number;
  action: QualityRuleShape['action'];
  countries: string[];
  productTypes: string[];
  minAmountCents: number | null;
  trustLevels: string[];
  partnerMessage: string | null;
};

export function qualityRuleShape(r: RuleRow): QualityRuleShape {
  return {
    id: r.id,
    name: r.name,
    event: r.event,
    check: r.check,
    percent: r.percent == null ? null : r.percent.toString(),
    minTrades: r.minTrades,
    durationHours: r.durationHours,
    action: r.action,
    countries: r.countries,
    productTypes: r.productTypes,
    minAmountCents: r.minAmountCents,
    trustLevels: r.trustLevels,
    partnerMessage: r.partnerMessage,
  };
}

/** The brand's enabled rules, oldest first. */
export async function qualityRules(db: Db, brandId: string): Promise<QualityRuleShape[]> {
  const rows = await db.qualityRule.findMany({
    where: { brandId, enabled: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(qualityRuleShape);
}

export interface QualityHold {
  until: Date;
  rules: QualityRuleShape[];
}

/**
 * Holds a processed sale that one of the rules matches. Not for a sale that is already held or
 * decided (the fraud check comes first), or one without a partner or a trader.
 */
export async function holdForQuality(
  tx: Tx,
  eventId: string,
  opts: { rules?: QualityRuleShape[] } = {},
): Promise<QualityHold | null> {
  const ev = await tx.platformEvent.findUniqueOrThrow({
    where: { id: eventId },
    select: {
      id: true,
      brandId: true,
      type: true,
      status: true,
      isFirstPurchase: true,
      netBaseCents: true,
      occurredAt: true,
      reviewStatus: true,
      affiliateId: true,
      trader: { select: { country: true } },
      product: { select: { type: true } },
      affiliate: { select: { trustLevel: true } },
    },
  });
  if (
    ev.status !== 'PROCESSED' ||
    ev.reviewStatus ||
    !ev.affiliateId ||
    !ev.affiliate ||
    !ev.trader ||
    !HOLDABLE.includes(ev.type)
  )
    return null;
  const rules = opts.rules ?? (await qualityRules(tx, ev.brandId));
  const sale: QualitySale = {
    type: ev.type,
    isFirstPurchase: ev.isFirstPurchase,
    country: ev.trader.country,
    productType: ev.product?.type ?? null,
    netBaseCents: ev.netBaseCents,
    trustLevel: ev.affiliate.trustLevel,
  };
  const matched = rules.filter((r) => ruleMatches(r, sale));
  if (!matched.length) return null;
  const until = holdUntil(ev.occurredAt, matched);
  const snapshot = matched as unknown as Prisma.InputJsonArray;
  await tx.platformEvent.update({ where: { id: ev.id }, data: { reviewStatus: 'PENDING' } });
  await tx.fraudReview.upsert({
    where: { eventId: ev.id },
    create: {
      brandId: ev.brandId,
      eventId: ev.id,
      affiliateId: ev.affiliateId,
      score: 0,
      reasons: [],
      heldFor: QUALITY_WINDOW,
      threshold: 0,
      holdUntil: until,
      rules: snapshot,
    },
    update: {
      score: 0,
      reasons: [],
      heldFor: QUALITY_WINDOW,
      threshold: 0,
      holdUntil: until,
      rules: snapshot,
      status: 'PENDING',
      note: null,
      partnerNote: null,
      decidedAt: null,
      decidedById: null,
    },
  });
  return { until, rules: matched };
}

export interface RuleResult extends QualityOutcome {
  rule: QualityRuleShape;
}

/**
 * Each held rule's check against what the customer did within the rule's own window from the
 * sale: refunds and chargebacks of this order, and trades opened.
 */
export async function qualityResult(db: Db, reviewId: string): Promise<RuleResult[]> {
  const review = await db.fraudReview.findUniqueOrThrow({
    where: { id: reviewId },
    select: {
      rules: true,
      event: {
        select: {
          id: true,
          brandId: true,
          traderId: true,
          externalId: true,
          orderId: true,
          amountCents: true,
          occurredAt: true,
        },
      },
    },
  });
  const ev = review.event;
  const rules = readQualitySnapshot(review.rules);
  const out: RuleResult[] = [];
  for (const rule of rules) {
    const end = new Date(ev.occurredAt.getTime() + rule.durationHours * 3_600_000);
    const window = { gte: ev.occurredAt, lt: end };
    const orders = [...new Set([ev.externalId, ev.orderId].filter((v): v is string => !!v))];
    // One after the other: this runs inside a transaction (one connection)
    const refunds =
      rule.check === 'REFUND' && ev.traderId
        ? await db.platformEvent.aggregate({
            where: {
              brandId: ev.brandId,
              traderId: ev.traderId,
              type: { in: ['REFUND', 'CHARGEBACK'] },
              status: 'PROCESSED',
              orderId: { in: orders },
              occurredAt: window,
            },
            _sum: { amountCents: true },
          })
        : null;
    const trades =
      rule.check === 'NO_TRADING' && ev.traderId
        ? await db.trade.count({ where: { traderId: ev.traderId, openedAt: window } })
        : 0;
    out.push({
      rule,
      ...ruleCheck(rule, {
        saleCents: Math.abs(ev.amountCents ?? 0),
        refundedCents: Math.abs(refunds?._sum.amountCents ?? 0),
        trades,
      }),
    });
  }
  return out;
}
