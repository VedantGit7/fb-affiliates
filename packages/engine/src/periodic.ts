/**
 * Plans settled per period against the database (COM-14 CPC, COM-19 high-water mark, COM-20
 * formula plans). Like tier adjustments (tiers.ts), each run works out what an ended period should
 * pay a partner under a plan and writes only the difference from what the period has already been
 * paid, so runs can be repeated and late data is caught by the next run:
 *
 *   settleClickDays        CPC: a day's unique, non-bot clicks × the plan's amount, within its caps.
 *                          The last few ended days (UTC) are settled each run, as bot flags can
 *                          arrive late. One CPC commission per partner, plan and day (plus corrections)
 *   settleHighWaterMarks   for plans with a high-water mark: per ended month, the adjustment that
 *                          brings what the partner keeps of their RevShare to its previous peak
 *   settleFormulaPeriods   formula plans: per ended month or quarter, the formula over the partner's
 *                          KPIs for it. The partners are those whose plan at the period's end is
 *                          the formula plan and who had any activity (or were already paid for it)
 *   previewPlanPeriod      what any of these would pay a partner for a period (no writes)
 *
 * A commission staff rejected for a period stops that period from being settled again.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { resolvePlan } from './apply';
import { addDays, type KindKey, type PlanInput } from './calc';
import { partnerKpis } from './kpis';
import { createOverrides } from './overrides';
import {
  type Caps,
  clickDay,
  countryFailure,
  formulaAmount,
  formulaKpis,
  type HwmStep,
  highWaterMark,
  readCaps,
  readFormula,
} from './plan-rules';
import { endedPeriods, type Period, periodByKey, periodOf } from './tier-rules';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const NOT_COUNTED = ['REJECTED', 'CANCELLED'] as const;
const DAY_MS = 86_400_000;

/** Commissions settled per period, without an event (binary.ts settles BINARY the same way) */
export type PeriodKind = 'CPC' | 'HWM_ADJUSTMENT' | 'FORMULA' | 'BINARY';

export interface PeriodicOptions {
  now?: Date;
  brandId?: string;
  planId?: string;
  affiliateId?: string;
  /** CPC: how many ended days to settle (default 3); HWM and formulas: ended periods (default 2) */
  periods?: number;
  /** One period only: "2026-12-01" (a day, CPC), "2026-11" or "2026-Q4" */
  periodKey?: string;
}

export interface SettledPeriod {
  planId: string;
  affiliateId: string;
  kind: PeriodKind;
  period: string;
  targetCents: number;
  /** The new commission's amount (0 = nothing changed) */
  deltaCents: number;
  commissionId: string | null;
  skipped?: string;
}

/** A UTC day as a period: key "2026-12-01". */
export function dayPeriod(at: Date): Period {
  const start = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  return { key: start.toISOString().slice(0, 10), start, end: new Date(start.getTime() + DAY_MS) };
}

function dayByKey(key: string): Period | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const d = new Date(`${key}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== key ? null : dayPeriod(d);
}

/** The last `n` UTC days that have ended by `now`, newest first. */
function endedDays(now: Date, n: number): Period[] {
  const today = dayPeriod(now);
  return Array.from({ length: n }, (_, i) => dayPeriod(new Date(today.start.getTime() - (i + 1) * DAY_MS)));
}

type PlanRow = Prisma.CommissionPlanGetPayload<{ include: { productRules: true } }>;

function planInput(p: PlanRow): PlanInput {
  return {
    id: p.id,
    version: p.version,
    name: p.name,
    type: p.type,
    cpaCents: p.cpaCents,
    revSharePercent: p.revSharePercent?.toString() ?? null,
    revShareScope: p.revShareScope,
    durationMonths: p.durationMonths,
    qualification: p.qualification,
    holdDays: p.holdDays,
    carryNegative: p.carryNegative,
    cplCents: p.cplCents,
    cpcCents: p.cpcCents,
    caps: p.caps,
    formula: p.formula,
    highWaterMark: p.highWaterMark,
  };
}

/** The partner's plan in force at `at` (their own, group, country, region or the default). */
export async function planAt(
  db: Db,
  brandId: string,
  affiliateId: string,
  campaignId: string | null,
  at: Date,
) {
  const a = await db.affiliate.findUnique({
    where: { id: affiliateId },
    select: { partnerGroupId: true, country: true },
  });
  if (!a) return null;
  return resolvePlan(db, brandId, {
    campaignId,
    affiliateId,
    partnerGroupId: a.partnerGroupId,
    country: a.country,
    at,
    acquiredAt: at,
  });
}

/** What a period has been paid so far (counted commissions of this kind), and whether staff rejected one. */
export async function paidFor(
  db: Db,
  w: { planId: string; affiliateId: string; kind: PeriodKind; period: string },
) {
  const rows = await db.commission.findMany({
    where: { planId: w.planId, affiliateId: w.affiliateId, tierLevel: 0, kind: w.kind, period: w.period },
    select: { amountCents: true, status: true, calc: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const counted = rows.filter((r) => !(NOT_COUNTED as readonly string[]).includes(r.status));
  return {
    cents: counted.reduce((s, r) => s + r.amountCents, 0),
    rejected: rows.some((r) => r.status === 'REJECTED'),
    last: (counted.at(-1)?.calc ?? null) as Record<string, unknown> | null,
  };
}

/**
 * Writes the difference between what a period should pay and what it has been paid, as one
 * commission (no event) dated the period's last moment, held like the plan's other commissions,
 * with the masters' overrides on it (MT-2). Locks the partner first, as tier settlement does.
 */
export async function writeDelta(
  tx: Tx,
  a: {
    plan: PlanRow;
    affiliateId: string;
    kind: PeriodKind;
    period: Period;
    targetCents: number;
    calc: Record<string, string | number | boolean | null>;
    now: Date;
  },
): Promise<SettledPeriod> {
  const { plan, affiliateId, kind, period, now } = a;
  await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${affiliateId} FOR NO KEY UPDATE`;
  const base = { planId: plan.id, affiliateId, kind, period: period.key, targetCents: a.targetCents };
  const before = await paidFor(tx, { planId: plan.id, affiliateId, kind, period: period.key });
  if (before.rejected)
    return {
      ...base,
      deltaCents: 0,
      commissionId: null,
      skipped: 'staff rejected a commission for this period',
    };
  const delta = a.targetCents - before.cents;
  if (delta === 0) return { ...base, deltaCents: 0, commissionId: null };
  const [affiliate, brand] = await Promise.all([
    tx.affiliate.findUniqueOrThrow({ where: { id: affiliateId }, select: { userId: true } }),
    tx.brand.findUniqueOrThrow({ where: { id: plan.brandId }, select: { commissionHoldDays: true } }),
  ]);
  const holdDays = plan.holdDays ?? brand.commissionHoldDays;
  const maturesAt = addDays(period.end, holdDays);
  const row = await tx.commission.create({
    data: {
      brandId: plan.brandId,
      affiliateId,
      userId: affiliate.userId,
      planId: plan.id,
      planVersion: plan.version,
      kind,
      amountCents: delta,
      rate: 0,
      period: period.key,
      earnedAt: new Date(period.end.getTime() - 1),
      maturesAt,
      status: maturesAt <= now ? 'READY' : 'PENDING',
      calc: {
        ...a.calc,
        period: period.key,
        plan: plan.name,
        planVersion: plan.version,
        targetCents: a.targetCents,
        alreadyPaidCents: before.cents,
        holdDays,
      } as Prisma.InputJsonObject,
    },
    select: { id: true },
  });
  await createOverrides(tx, [row.id]);
  return { ...base, deltaCents: delta, commissionId: row.id };
}

async function plansOf(db: Db, where: Prisma.CommissionPlanWhereInput, opts: PeriodicOptions) {
  return db.commissionPlan.findMany({
    where: {
      ...where,
      ...(opts.brandId && { brandId: opts.brandId }),
      ...(opts.planId && { id: opts.planId }),
    },
    include: { productRules: true },
  });
}

// ─── CPC (COM-14) ─────────────────────────────────────────────────

export interface ClickDayTarget {
  clicks: number;
  units: number;
  amountCents: number;
  capped: boolean;
  paidEarlierThisMonth: number;
}

/**
 * Unique, non-bot clicks per partner and campaign on a day, with each group's plan. Clicks of a
 * campaign go to the campaign's plan, like sales.
 */
async function clickGroups(db: Db, brandId: string, day: Period, affiliateId?: string) {
  const rows = await db.click.groupBy({
    by: ['affiliateId', 'campaignId', 'country'],
    where: {
      brandId,
      isBot: false,
      isUnique: true,
      createdAt: { gte: day.start, lt: day.end },
      ...(affiliateId && { affiliateId }),
    },
    _count: { _all: true },
  });
  return rows.map((r) => ({
    affiliateId: r.affiliateId,
    campaignId: r.campaignId,
    country: r.country,
    clicks: r._count._all,
  }));
}

/** What one day's clicks should pay a partner under a CPC plan. */
export async function clickDayTarget(
  db: Db,
  a: { plan: PlanRow; affiliateId: string; day: Period; groups?: Awaited<ReturnType<typeof clickGroups>> },
): Promise<ClickDayTarget> {
  const { plan, affiliateId, day } = a;
  const groups = a.groups ?? (await clickGroups(db, plan.brandId, day, affiliateId));
  const input = planInput(plan);
  const at = new Date(day.end.getTime() - 1);
  let clicks = 0;
  const planByCampaign = new Map<string, string | null>();
  for (const g of groups) {
    if (g.affiliateId !== affiliateId) continue;
    const key = g.campaignId ?? '';
    if (!planByCampaign.has(key))
      planByCampaign.set(
        key,
        (await planAt(db, plan.brandId, affiliateId, g.campaignId, at))?.plan.id ?? null,
      );
    if (planByCampaign.get(key) !== plan.id) continue;
    if (countryFailure(input, g.country)) continue;
    clicks += g.clicks;
  }
  // Earlier days of the month: the clicks each was last settled for
  const month = periodOf(day.start, 'MONTH');
  const earlier = await db.commission.findMany({
    where: {
      planId: plan.id,
      affiliateId,
      tierLevel: 0,
      kind: 'CPC',
      status: { notIn: [...NOT_COUNTED] },
      earnedAt: { gte: month.start, lt: day.start },
    },
    select: { period: true, calc: true },
    orderBy: { createdAt: 'asc' },
  });
  const lastUnits = new Map<string, number>();
  for (const r of earlier) lastUnits.set(r.period ?? '', Number((r.calc as { units?: number })?.units ?? 0));
  const paidEarlierThisMonth = [...lastUnits.values()].reduce((s, n) => s + n, 0);
  const caps: Caps | null = readCaps(plan.caps);
  const r = clickDay({ cpcCents: plan.cpcCents ?? 0, caps, clicks, paidEarlierThisMonth });
  return { clicks, ...r, paidEarlierThisMonth };
}

export async function settleClickDays(
  prisma: PrismaClient,
  opts: PeriodicOptions = {},
): Promise<SettledPeriod[]> {
  const now = opts.now ?? new Date();
  const plans = await plansOf(prisma, { type: 'CPC', status: 'ACTIVE' }, opts);
  if (!plans.length) return [];
  const days = opts.periodKey
    ? [dayByKey(opts.periodKey)].filter((d): d is Period => !!d && d.end <= now)
    : endedDays(now, opts.periods ?? 3).reverse();
  const out: SettledPeriod[] = [];
  for (const day of days) {
    for (const brandId of new Set(plans.map((p) => p.brandId))) {
      const groups = await clickGroups(prisma, brandId, day, opts.affiliateId);
      for (const plan of plans.filter((p) => p.brandId === brandId)) {
        const paid = await prisma.commission.findMany({
          where: {
            planId: plan.id,
            kind: 'CPC',
            period: day.key,
            tierLevel: 0,
            ...(opts.affiliateId && { affiliateId: opts.affiliateId }),
          },
          distinct: ['affiliateId'],
          select: { affiliateId: true },
        });
        const affiliates = [
          ...new Set([...groups.map((g) => g.affiliateId), ...paid.map((p) => p.affiliateId)]),
        ].sort();
        for (const affiliateId of affiliates) {
          const t = await clickDayTarget(prisma, { plan, affiliateId, day, groups });
          // Nothing to pay and nothing paid: not this plan's partner that day
          if (t.amountCents === 0 && !paid.some((p) => p.affiliateId === affiliateId)) continue;
          out.push(
            await prisma.$transaction(
              (tx) =>
                writeDelta(tx, {
                  plan,
                  affiliateId,
                  kind: 'CPC',
                  period: day,
                  targetCents: t.amountCents,
                  calc: {
                    cpcCents: plan.cpcCents ?? 0,
                    clicks: t.clicks,
                    units: t.units,
                    capped: t.capped,
                    paidEarlierThisMonth: t.paidEarlierThisMonth,
                  },
                  now,
                }),
              { timeout: 30_000 },
            ),
          );
        }
      }
    }
  }
  return out;
}

// ─── High-water mark (COM-19) ─────────────────────────────────────

/**
 * A partner's RevShare under a plan, month by month (UTC) up to `until`: RevShare and payout
 * deductions by the month of their event, less reversals by the month of the refund.
 */
export async function revShareMonths(
  db: Db,
  a: { planId: string; affiliateId: string; until: Date },
): Promise<{ key: string; netCents: number }[]> {
  const rows = await db.$queryRaw<{ month: string; cents: bigint }[]>`
    SELECT to_char(date_trunc('month', at), 'YYYY-MM') AS month, SUM(cents)::bigint AS cents
    FROM (
      SELECT e.occurred_at AS at, c.amount_cents AS cents
      FROM commissions c JOIN events e ON e.id = c.event_id
      WHERE c.plan_id = ${a.planId} AND c.affiliate_id = ${a.affiliateId} AND c.tier_level = 0
        AND c.kind IN ('REVSHARE', 'PAYOUT_DEDUCTION') AND c.status NOT IN ('REJECTED', 'CANCELLED')
        AND e.occurred_at < ${a.until}
      UNION ALL
      SELECT re.occurred_at AS at, -x.amount_cents AS cents
      FROM commission_reversals x
      JOIN commissions c ON c.id = x.commission_id
      JOIN events re ON re.id = x.event_id
      WHERE c.plan_id = ${a.planId} AND c.affiliate_id = ${a.affiliateId} AND c.tier_level = 0
        AND c.kind IN ('REVSHARE', 'PAYOUT_DEDUCTION') AND c.status NOT IN ('REJECTED', 'CANCELLED')
        AND re.occurred_at < ${a.until}
    ) m
    GROUP BY 1 ORDER BY 1`;
  if (!rows.length) return [];
  // Every month from the first, so the peak is carried through quiet months
  const byMonth = new Map(rows.map((r) => [r.month, Number(r.cents)]));
  const out: { key: string; netCents: number }[] = [];
  let p = periodByKey(rows[0].month) as Period;
  while (p.start < a.until) {
    out.push({ key: p.key, netCents: byMonth.get(p.key) ?? 0 });
    p = periodOf(p.end, 'MONTH');
  }
  return out;
}

/** The high-water mark up to and including a month, and what that month's adjustment should be. */
export async function highWaterTarget(
  db: Db,
  a: { plan: PlanRow; affiliateId: string; month: Period },
): Promise<{ steps: HwmStep[]; targetCents: number; earlierCents: number }> {
  const steps = await revShareMonths(db, {
    planId: a.plan.id,
    affiliateId: a.affiliateId,
    until: a.month.end,
  }).then(highWaterMark);
  const step = steps.find((s) => s.key === a.month.key);
  // What earlier months' adjustments came to, as stored: this month makes up the rest, so the
  // adjustments so far always equal peak − cumulative, even after late data in an earlier month
  const earlier = await db.commission.aggregate({
    where: {
      planId: a.plan.id,
      affiliateId: a.affiliateId,
      tierLevel: 0,
      kind: 'HWM_ADJUSTMENT',
      status: { notIn: [...NOT_COUNTED] },
      earnedAt: { lt: a.month.start },
    },
    _sum: { amountCents: true },
  });
  const earlierCents = earlier._sum.amountCents ?? 0;
  return { steps, targetCents: step ? step.adjustedTotalCents - earlierCents : -earlierCents, earlierCents };
}

export async function settleHighWaterMarks(
  prisma: PrismaClient,
  opts: PeriodicOptions = {},
): Promise<SettledPeriod[]> {
  const now = opts.now ?? new Date();
  const plans = await plansOf(prisma, { highWaterMark: true }, opts);
  const out: SettledPeriod[] = [];
  const months = opts.periodKey
    ? [periodByKey(opts.periodKey)].filter((p): p is Period => !!p && !p.key.includes('Q') && p.end <= now)
    : endedPeriods(now, 'MONTH', opts.periods ?? 2).reverse();
  for (const plan of plans)
    for (const month of months) {
      const partners = await prisma.commission.findMany({
        where: {
          planId: plan.id,
          tierLevel: 0,
          kind: { in: ['REVSHARE', 'PAYOUT_DEDUCTION', 'HWM_ADJUSTMENT'] },
          OR: [{ event: { occurredAt: { lt: month.end } } }, { earnedAt: { lt: month.end } }],
          ...(opts.affiliateId && { affiliateId: opts.affiliateId }),
        },
        distinct: ['affiliateId'],
        select: { affiliateId: true },
      });
      for (const { affiliateId } of partners.sort((x, y) => x.affiliateId.localeCompare(y.affiliateId))) {
        const t = await highWaterTarget(prisma, { plan, affiliateId, month });
        const step = t.steps.find((s) => s.key === month.key);
        out.push(
          await prisma.$transaction(
            (tx) =>
              writeDelta(tx, {
                plan,
                affiliateId,
                kind: 'HWM_ADJUSTMENT',
                period: month,
                targetCents: t.targetCents,
                calc: {
                  netCents: step?.netCents ?? 0,
                  cumulativeCents: step?.cumulativeCents ?? 0,
                  peakCents: step?.peakCents ?? 0,
                  heldBackCents: step?.adjustedTotalCents ?? 0,
                  earlierAdjustmentsCents: t.earlierCents,
                },
                now,
              }),
            { timeout: 30_000 },
          ),
        );
      }
    }
  return out;
}

// ─── Formula plans (COM-20) ───────────────────────────────────────

export interface FormulaTarget {
  /** The plan is the partner's plan at the period's end */
  applies: boolean;
  amountCents: number;
  value: number;
  values: Record<string, number | null>;
  error?: string;
}

/** What a formula plan pays a partner for one period. */
export async function formulaTarget(
  db: Db,
  a: { plan: PlanRow; affiliateId: string; period: Period },
): Promise<FormulaTarget> {
  const f = readFormula(a.plan.formula);
  const empty = { amountCents: 0, value: 0, values: {} };
  if (!f) return { applies: false, ...empty, error: 'the plan has no readable formula' };
  const current = await planAt(db, a.plan.brandId, a.affiliateId, null, new Date(a.period.end.getTime() - 1));
  if (current?.plan.id !== a.plan.id) return { applies: false, ...empty };
  const kpis = await partnerKpis(db, {
    brandId: a.plan.brandId,
    affiliateId: a.affiliateId,
    from: a.period.start,
    to: a.period.end,
  });
  const r = formulaAmount(f, kpis);
  if ('error' in r) return { applies: true, ...empty, error: r.error };
  const used = Object.fromEntries(formulaKpis(f).map((k) => [k, kpis[k] ?? null]));
  return { applies: true, amountCents: r.amountCents, value: r.value, values: used };
}

export async function settleFormulaPeriods(
  prisma: PrismaClient,
  opts: PeriodicOptions = {},
): Promise<SettledPeriod[]> {
  const now = opts.now ?? new Date();
  const plans = await plansOf(prisma, { type: 'FORMULA', status: 'ACTIVE' }, opts);
  const out: SettledPeriod[] = [];
  for (const plan of plans) {
    const f = readFormula(plan.formula);
    if (!f) continue;
    let periods: Period[];
    if (opts.periodKey) {
      const p = periodByKey(opts.periodKey);
      periods = p && p.end <= now && p.key.includes('Q') === (f.period === 'QUARTER') ? [p] : [];
    } else periods = endedPeriods(now, f.period, opts.periods ?? 2).reverse();
    for (const period of periods) {
      const [active, paid] = await Promise.all([
        prisma.dailyStat.findMany({
          where: {
            brandId: plan.brandId,
            day: { gte: period.start, lt: period.end },
            ...(opts.affiliateId && { affiliateId: opts.affiliateId }),
          },
          distinct: ['affiliateId'],
          select: { affiliateId: true },
        }),
        prisma.commission.findMany({
          where: {
            planId: plan.id,
            kind: 'FORMULA',
            period: period.key,
            tierLevel: 0,
            ...(opts.affiliateId && { affiliateId: opts.affiliateId }),
          },
          distinct: ['affiliateId'],
          select: { affiliateId: true },
        }),
      ]);
      const affiliates = [...new Set([...active, ...paid].map((r) => r.affiliateId))].sort();
      for (const affiliateId of affiliates) {
        const t = await formulaTarget(prisma, { plan, affiliateId, period });
        const wasPaid = paid.some((p) => p.affiliateId === affiliateId);
        if (!t.applies && !wasPaid) continue;
        if (t.error) {
          out.push({
            planId: plan.id,
            affiliateId,
            kind: 'FORMULA',
            period: period.key,
            targetCents: 0,
            deltaCents: 0,
            commissionId: null,
            skipped: t.error,
          });
          continue;
        }
        out.push(
          await prisma.$transaction(
            (tx) =>
              writeDelta(tx, {
                plan,
                affiliateId,
                kind: 'FORMULA',
                period,
                // A partner moved to another plan before the period ended: what was paid is taken back
                targetCents: t.applies ? t.amountCents : 0,
                calc: {
                  expression: f.expression,
                  value: Math.round(t.value * 10_000) / 10_000,
                  allowNegative: f.allowNegative,
                  kpis: JSON.stringify(t.values),
                  applies: t.applies,
                },
                now,
              }),
            { timeout: 30_000 },
          ),
        );
      }
    }
  }
  return out;
}

/** All three, in order (the worker runs this with tier settlement). */
export async function settlePlanPeriods(prisma: PrismaClient, opts: PeriodicOptions = {}) {
  const clicks = await settleClickDays(prisma, opts);
  const formulas = await settleFormulaPeriods(prisma, opts);
  const highWater = await settleHighWaterMarks(prisma, opts);
  return { clicks, formulas, highWater };
}

// ─── Preview (the plan screen and the API) ────────────────────────

export interface PeriodPreview {
  kind: KindKey;
  period: string;
  targetCents: number;
  paidCents: number;
  detail: Record<string, unknown>;
}

/**
 * What a plan pays (or would pay) a partner for one period, and what is already paid for it:
 * CPC for a day, a formula plan for a month or quarter, the high-water mark for a month. The
 * period may still be running (a preview of it so far).
 */
export async function previewPlanPeriod(
  db: Db,
  a: { planId: string; affiliateId: string; period: string },
): Promise<PeriodPreview | { error: string }> {
  const plan = await db.commissionPlan.findUnique({
    where: { id: a.planId },
    include: { productRules: true },
  });
  if (!plan) return { error: 'plan not found' };
  if (plan.type === 'CPC') {
    const day = dayByKey(a.period);
    if (!day) return { error: 'a CPC plan is previewed per day: YYYY-MM-DD' };
    const t = await clickDayTarget(db, { plan, affiliateId: a.affiliateId, day });
    const paid = await paidFor(db, {
      planId: plan.id,
      affiliateId: a.affiliateId,
      kind: 'CPC',
      period: day.key,
    });
    return {
      kind: 'CPC',
      period: day.key,
      targetCents: t.amountCents,
      paidCents: paid.cents,
      detail: { ...t },
    };
  }
  if (plan.type === 'FORMULA') {
    const f = readFormula(plan.formula);
    const p = periodByKey(a.period);
    if (!f || !p || p.key.includes('Q') !== (f.period === 'QUARTER'))
      return {
        error: `this formula plan is settled per ${f?.period === 'QUARTER' ? 'quarter: YYYY-Q1' : 'month: YYYY-MM'}`,
      };
    const t = await formulaTarget(db, { plan, affiliateId: a.affiliateId, period: p });
    const paid = await paidFor(db, {
      planId: plan.id,
      affiliateId: a.affiliateId,
      kind: 'FORMULA',
      period: p.key,
    });
    return {
      kind: 'FORMULA',
      period: p.key,
      targetCents: t.applies ? t.amountCents : 0,
      paidCents: paid.cents,
      detail: {
        applies: t.applies,
        value: t.value,
        kpis: t.values,
        expression: f.expression,
        error: t.error ?? null,
      },
    };
  }
  if (plan.highWaterMark) {
    const p = periodByKey(a.period);
    if (!p || p.key.includes('Q')) return { error: 'the high-water mark is previewed per month: YYYY-MM' };
    const t = await highWaterTarget(db, { plan, affiliateId: a.affiliateId, month: p });
    const paid = await paidFor(db, {
      planId: plan.id,
      affiliateId: a.affiliateId,
      kind: 'HWM_ADJUSTMENT',
      period: p.key,
    });
    return {
      kind: 'HWM_ADJUSTMENT',
      period: p.key,
      targetCents: t.targetCents,
      paidCents: paid.cents,
      detail: { months: t.steps.slice(-12) },
    };
  }
  return { error: 'only CPC, formula and high-water-mark plans are settled per period' };
}
