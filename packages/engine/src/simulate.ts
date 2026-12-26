/**
 * The commission simulator (SPEC COM-15): staff enter a sample sale (or a stage passed, or a
 * trader payout) and see what each partner in the chain would earn under the plans in force,
 * including running boosts and the partner's tier this period. Nothing is written.
 *
 * The chain is the referring partner (level 0) and every master above them (MT-2, MT-3): each
 * master's override on each of the level-0 lines, at the master's plan. The result warns when the
 * overrides together come to more than the level-0 commission.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { type EventRow, planEvent, resolvePlan } from './apply';
import { type Calculation, type CommissionLine, percentOf } from './calc';
import { carriesSale, overrideLine, readOverrides } from './override-rules';
import { chainOf } from './overrides';
import { rateAt } from './tier-rules';
import { type TierStatus, tierStatus } from './tiers';

type Db = PrismaClient | Prisma.TransactionClient;

export const SIMULATED_EVENTS = [
  'SIGNUP',
  'PURCHASE',
  'RESET',
  'CHALLENGE_PASSED',
  'FUNDED',
  'TRADER_PAYOUT',
] as const;
export type SimulatedEvent = (typeof SIMULATED_EVENTS)[number];

export interface SimulationInput {
  brandId: string;
  affiliateId: string;
  type: SimulatedEvent;
  /** The sale's net amount (or the payout's), base currency */
  amountCents: number;
  /** Payment fee, base currency; null = the plan's fallback % */
  feeCents?: number | null;
  productId?: string | null;
  isFirstPurchase: boolean;
  traderCountry?: string | null;
  /** When the trader signed up (default: now) */
  signedUpAt?: Date | null;
  campaignId?: string | null;
  stage?: 'PHASE_1' | 'PHASE_2' | 'FUNDED' | null;
  at?: Date;
}

export interface SimulatedLine extends CommissionLine {
  /** What the line comes to at the partner's tier so far this period (settled after it ends) */
  atTierCents?: number;
}

export interface SimulationLevel {
  level: number;
  affiliateId: string;
  plan: { id: string; name: string; version: number } | null;
  lines: SimulatedLine[];
  skipped: Calculation['skipped'];
  totalCents: number;
  holdDays: number;
  tier: TierStatus | null;
}

export interface SimulationResult {
  chain: SimulationLevel[];
  /** Everyone together */
  totalCents: number;
  /** The masters' overrides together */
  overridesCents: number;
  /** When the overrides come to more than the level-0 commission */
  warning: string | null;
}

/** What the referring partner's own plan pays (level 0). `tier`: already looked up for this partner. */
export async function simulateOwn(
  db: Db,
  input: SimulationInput,
  known?: { tier: TierStatus | null },
): Promise<SimulationLevel> {
  const at = input.at ?? new Date();
  const ev = {
    id: 'simulation',
    brandId: input.brandId,
    source: 'simulation',
    connectorId: null,
    type: input.type,
    externalId: 'simulation',
    orderId: null,
    traderId: null,
    traderExternalId: null,
    traderPlatform: null,
    productId: input.productId ?? null,
    productExternalId: null,
    tradingAccountId: null,
    affiliateId: input.affiliateId,
    amountCents: input.amountCents,
    discountCents: 0,
    taxCents: 0,
    currency: null,
    fxRate: null,
    netBaseCents: input.amountCents,
    feeCents: input.feeCents ?? null,
    feeBaseCents: input.feeCents ?? null,
    coupon: null,
    paymentMethod: null,
    isFirstPurchase: input.type === 'PURCHASE' ? input.isFirstPurchase : false,
    occurredAt: at,
    receivedAt: at,
    processedAt: at,
    status: 'PROCESSED',
    error: null,
    riskScore: null,
    payload: {},
  } as unknown as EventRow;
  const signedUpAt = input.signedUpAt ?? at;
  const planned = await planEvent(db, ev, {
    trader: {
      country: input.traderCountry ?? null,
      signedUpAt,
      firstPurchaseAt: input.isFirstPurchase ? null : signedUpAt,
      click: input.campaignId ? { createdAt: signedUpAt, campaignId: input.campaignId } : null,
      stage: input.stage ?? null,
    },
  });
  const tier = known
    ? known.tier
    : planned.plan
      ? await tierStatus(db, { brandId: input.brandId, affiliateId: input.affiliateId, at })
      : null;
  const useTier = tier && tier.planId === planned.plan?.id && tier.level >= 0 ? tier : null;
  const plan = planned.plan;
  const lines: SimulatedLine[] = planned.lines.map((l) => {
    if (!useTier || !plan || (l.kind !== 'CPA' && l.kind !== 'REVSHARE') || l.calc.rateFrom !== 'plan')
      return l;
    const rate = rateAt(useTier.tiers.levels, useTier.level, l.kind, {
      cpaCents: plan.cpaCents,
      revSharePercent: plan.revSharePercent,
    });
    const atTierCents = l.kind === 'CPA' ? Number(rate ?? 0) : percentOf(l.baseCents ?? 0, rate ?? 0);
    return { ...l, atTierCents };
  });
  return {
    level: 0,
    affiliateId: input.affiliateId,
    plan: plan ? { id: plan.id, name: plan.name, version: plan.version } : null,
    lines,
    skipped: planned.skipped,
    totalCents: lines.reduce((s, l) => s + (l.atTierCents ?? l.amountCents), 0),
    holdDays: planned.holdDays,
    tier,
  };
}

export async function simulate(db: Db, input: SimulationInput): Promise<SimulationResult> {
  const at = input.at ?? new Date();
  const own = await simulateOwn(db, input);
  const { lines, holdDays } = own;

  // The masters: each one's override on each level-0 line, at the rate for their level
  const masters: SimulationLevel[] = [];
  const kinds = lines.map((l) => l.kind);
  for (const m of lines.length ? await chainOf(db, input.affiliateId) : []) {
    const level: SimulationLevel = {
      level: m.depth,
      affiliateId: m.id,
      plan: null,
      lines: [],
      skipped: [],
      totalCents: 0,
      holdDays,
      tier: null,
    };
    masters.push(level);
    if (!m.active) {
      level.skipped.push({ kind: 'ALL', reason: 'the partner is not active' });
      continue;
    }
    const resolved = await resolvePlan(db, input.brandId, {
      campaignId: null,
      affiliateId: m.id,
      partnerGroupId: m.partnerGroupId,
      country: m.country,
      at,
      acquiredAt: at,
    });
    if (!resolved) {
      level.skipped.push({ kind: 'ALL', reason: 'no plan assigned' });
      continue;
    }
    level.plan = { id: resolved.plan.id, name: resolved.plan.name, version: resolved.plan.version };
    const rules = readOverrides(resolved.plan.overrides);
    if (!rules) {
      level.skipped.push({ kind: 'ALL', reason: 'the plan pays no sub-affiliate overrides' });
      continue;
    }
    for (const l of lines) {
      const src = {
        kind: l.kind,
        amountCents: l.amountCents,
        baseCents: l.baseCents,
        revision: 0,
        carriesSale: carriesSale(l.kind, kinds),
      };
      const line = overrideLine(rules, m.depth, src);
      if (!line) continue;
      const atTier =
        l.atTierCents != null && rules.basis === 'COMMISSION'
          ? overrideLine(rules, m.depth, { ...src, amountCents: l.atTierCents })
          : null;
      level.lines.push({
        kind: l.kind,
        amountCents: line.amountCents,
        baseCents: line.baseCents,
        rate: line.rate,
        calc: line.calc,
        ...(l.atTierCents != null && { atTierCents: atTier?.amountCents ?? line.amountCents }),
      });
    }
    if (!level.lines.length)
      level.skipped.push({ kind: 'ALL', reason: `no override rate for level ${m.depth}` });
    level.totalCents = level.lines.reduce((s, l) => s + (l.atTierCents ?? l.amountCents), 0);
  }
  const overridesCents = masters.reduce((s, l) => s + l.totalCents, 0);
  return {
    chain: [own, ...masters],
    totalCents: own.totalCents + overridesCents,
    overridesCents,
    warning:
      overridesCents > Math.max(own.totalCents, 0)
        ? 'The overrides come to more than the partner’s own commission on this sale'
        : null,
  };
}
