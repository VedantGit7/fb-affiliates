/**
 * What a partner earns for a sale, a sign-up or a click, worked out before it happens (SPEC BEY-1):
 * the same plan rules, boosts and tiers as when it does (`simulateOwn` runs `planEvent`), less the
 * share they give their master (MT-4). Nothing is written.
 *
 * Formula plans pay for a whole month or quarter, so there a sale has no commission of its own: the
 * preview is what the period's commission comes to with the sale, less what it comes to without it.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { checkFormulaKpis, computeKpis } from '@fb/shared/kpi';
import { type BaseTotals, withDerived } from '@fb/shared/reports';
import { resolvePlan } from './apply';
import type { KindKey, PlanInput } from './calc';
import { partnerTotals } from './kpis';
import { splitShare } from './network-rules';
import { capRoom, countryFailure, formulaAmount, readCaps, readFormula } from './plan-rules';
import { type SimulationInput, simulateOwn } from './simulate';
import { splitAt } from './splits';
import { periodOf } from './tier-rules';
import { type TierStatus, tierStatus } from './tiers';

type Db = PrismaClient | Prisma.TransactionClient;

export interface EarningLine {
  kind: KindKey;
  /** Written when the sale comes in */
  amountCents: number;
  /** With the partner's tier this period, once the period is settled */
  atTierCents: number;
}

export interface Earning {
  /** What is written for the partner when it happens, their master's share taken off */
  nowCents: number;
  /** The same at the partner's tier so far this period (equal to nowCents without a tier) */
  atTierCents: number;
  lines: EarningLine[];
  /** Taken off for the master, at the rate now */
  masterCents: number;
  holdDays: number;
  /** Why nothing, or less, is paid (the engine's own words) */
  skipped: { kind: string; reason: string }[];
}

/** A partner's situation, looked up once for many previews. */
export interface EarningContext {
  brandId: string;
  affiliateId: string;
  campaignId: string | null;
  at: Date;
  plan: PlanInput | null;
  tier: TierStatus | null;
  /** The share of every commission that goes to the master, in percent */
  splitPercent: string | null;
  /** Formula plans: the period's totals so far */
  formula: {
    period: { key: string; start: Date; end: Date };
    totals: BaseTotals;
    kpis: Awaited<ReturnType<typeof formulaDefs>>;
    soFarCents: number;
  } | null;
}

const formulaDefs = async (db: Db, brandId: string) =>
  checkFormulaKpis(
    await db.kpiDefinition.findMany({
      where: { brandId, status: 'ACTIVE' },
      select: { key: true, formula: true },
    }),
  );

export async function earningContext(
  db: Db,
  a: { brandId: string; affiliateId: string; campaignId?: string | null; at?: Date },
): Promise<EarningContext> {
  const at = a.at ?? new Date();
  const campaignId = a.campaignId ?? null;
  const partner = await db.affiliate.findUniqueOrThrow({
    where: { id: a.affiliateId },
    select: { partnerGroupId: true, country: true },
  });
  const [resolved, tier, split] = await Promise.all([
    resolvePlan(db, a.brandId, {
      campaignId,
      affiliateId: a.affiliateId,
      partnerGroupId: partner.partnerGroupId,
      country: partner.country,
      at,
      acquiredAt: at,
    }),
    tierStatus(db, { brandId: a.brandId, affiliateId: a.affiliateId, at }),
    splitAt(db, a.affiliateId, at),
  ]);
  const master = split
    ? await db.affiliate.findUnique({
        where: { id: split.masterId },
        select: { status: true },
      })
    : null;
  const plan = resolved?.plan ?? null;
  const f = plan?.type === 'FORMULA' ? readFormula(plan.formula) : null;
  let formula: EarningContext['formula'] = null;
  if (f) {
    const p = periodOf(at, f.period);
    const [totals, kpis] = await Promise.all([
      partnerTotals(db, { brandId: a.brandId, affiliateId: a.affiliateId, from: p.start, to: p.end }),
      formulaDefs(db, a.brandId),
    ]);
    const r = formulaAmount(f, computeKpis(withDerived(totals), kpis));
    formula = { period: p, totals, kpis, soFarCents: 'error' in r ? 0 : r.amountCents };
  }
  return {
    brandId: a.brandId,
    affiliateId: a.affiliateId,
    campaignId,
    at,
    plan,
    tier,
    // As createSplits: a master who is not active gets nothing, and the partner keeps it all
    splitPercent: split && master?.status === 'ACTIVE' ? split.percent : null,
    formula,
  };
}

/** Each commission is split on its own and rounded on its own, as when it is written. */
const kept = (cents: number, percent: string | null) =>
  percent ? cents - splitShare(cents, percent) : cents;

function total(ctx: EarningContext, lines: EarningLine[]) {
  const sum = (f: (l: EarningLine) => number) => lines.reduce((s, l) => s + f(l), 0);
  const nowCents = sum((l) => kept(l.amountCents, ctx.splitPercent));
  return {
    nowCents,
    atTierCents: sum((l) => kept(l.atTierCents, ctx.splitPercent)),
    masterCents: sum((l) => l.amountCents) - nowCents,
    lines,
  };
}

export interface SampleSale {
  type: 'PURCHASE' | 'RESET';
  amountCents: number;
  feeCents?: number | null;
  productId?: string | null;
  isFirstPurchase: boolean;
  traderCountry?: string | null;
}

async function own(db: Db, ctx: EarningContext, input: Partial<SimulationInput>): Promise<Earning> {
  const r = await simulateOwn(
    db,
    {
      brandId: ctx.brandId,
      affiliateId: ctx.affiliateId,
      campaignId: ctx.campaignId,
      at: ctx.at,
      type: 'PURCHASE',
      amountCents: 0,
      isFirstPurchase: false,
      ...input,
    },
    { tier: ctx.tier },
  );
  const lines = r.lines.map((l) => ({
    kind: l.kind,
    amountCents: l.amountCents,
    atTierCents: l.atTierCents ?? l.amountCents,
  }));
  return { ...total(ctx, lines), holdDays: r.holdDays, skipped: r.skipped };
}

/** What one sale pays the partner. */
export async function saleEarning(db: Db, ctx: EarningContext, sale: SampleSale): Promise<Earning> {
  const f = ctx.plan?.type === 'FORMULA' ? readFormula(ctx.plan.formula) : null;
  const e = await own(db, ctx, sale);
  if (!f || !ctx.formula || !ctx.plan) return e;
  // Blocked countries and no plan stop the sale here too; the formula has no other conditions
  if (e.skipped.some((s) => /blocked for the programme/.test(s.reason))) return e;
  const t = { ...ctx.formula.totals };
  t.purchases += 1;
  if (sale.type === 'RESET') t.resets += 1;
  else if (sale.isFirstPurchase) t.firstPurchases += 1;
  t.revenueCents += sale.amountCents;
  t.paymentFeeCents += sale.feeCents ?? 0;
  const after = formulaAmount(f, computeKpis(withDerived(t), ctx.formula.kpis));
  const cents = 'error' in after ? 0 : after.amountCents - ctx.formula.soFarCents;
  return {
    ...total(ctx, cents ? [{ kind: 'FORMULA', amountCents: cents, atTierCents: cents }] : []),
    holdDays: e.holdDays,
    skipped: [],
  };
}

/** What one sign-up pays (only CPL plans pay for them). */
export const leadEarning = (db: Db, ctx: EarningContext, traderCountry: string | null): Promise<Earning> =>
  own(db, ctx, { type: 'SIGNUP', traderCountry });

/**
 * What one unique click pays under a CPC plan. Clicks are paid per finished day, so the caps count
 * the clicks already paid this month; today's are not settled yet.
 */
export async function clickEarning(
  db: Db,
  ctx: EarningContext,
  traderCountry: string | null,
): Promise<Earning> {
  const none: Earning = {
    nowCents: 0,
    atTierCents: 0,
    masterCents: 0,
    lines: [],
    holdDays: 0,
    skipped: [],
  };
  const plan = ctx.plan;
  if (plan?.type !== 'CPC') return none;
  const refuse = (reason: string) => ({ ...none, skipped: [{ kind: 'CPC', reason }] });
  // Clicks with no known country pass only a plan that names no allowed countries
  const country = countryFailure(plan, traderCountry);
  if (country) return refuse(country);
  const month = periodOf(ctx.at, 'MONTH');
  const rows = await db.commission.findMany({
    where: {
      planId: plan.id,
      affiliateId: ctx.affiliateId,
      tierLevel: 0,
      kind: 'CPC',
      status: { notIn: ['REJECTED', 'CANCELLED'] },
      earnedAt: { gte: month.start, lte: ctx.at },
    },
    select: { period: true, calc: true },
    orderBy: { createdAt: 'asc' },
  });
  const units = new Map(
    rows.map((r) => [r.period ?? '', Number((r.calc as { units?: number } | null)?.units ?? 0)]),
  );
  const paid = [...units.values()].reduce((s, n) => s + n, 0);
  if (capRoom(readCaps(plan.caps), 0, paid) < 1) return refuse("the plan's cap is reached");
  const cents = plan.cpcCents ?? 0;
  return { ...none, ...total(ctx, cents ? [{ kind: 'CPC', amountCents: cents, atTierCents: cents }] : []) };
}
