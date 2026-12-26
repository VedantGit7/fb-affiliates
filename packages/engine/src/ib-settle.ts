/**
 * IB plans on trading data, settled per UTC day (SPEC IB-1..5, IB-7). For each ended day, the
 * day's closed trades are paid under the IB plan and version in force at each trade's close:
 * one commission per partner, plan and level (kind IB, tier_level 0 = the trader's partner,
 * 1+ = their masters), held and paid like every other commission.
 *
 * Each run works out what a day should pay and writes only the difference from what it has
 * paid, so running it again changes nothing, trades that arrive late (a sync, an import) are
 * paid on the next run, and a recalculation is the same run over older days. The last 3 ended
 * days are checked on every run.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { addDays } from './calc';
import {
  type IbGroups,
  type IbRecord,
  type IbTotals,
  type IbTrade,
  ibConditionFailure,
  ibGroupIds,
  ibTotals,
  readIbRecords,
  roundCents,
} from './ib';
import { chainOf } from './overrides';
import { dayPeriod } from './periodic';
import { createSplits } from './splits';
import type { Period } from './tier-rules';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const DAY_MS = 86_400_000;
const NOT_COUNTED = ['REJECTED', 'CANCELLED'] as const;
/** A recalculation goes back this many days at most */
export const IB_MAX_DAYS = 92;

export interface IbOptions {
  now?: Date;
  brandId?: string;
  planId?: string;
  /** The trader's partner (level 0); their masters are settled with them */
  affiliateId?: string;
  /** How many ended days to settle (default 3) */
  days?: number;
  /** Every ended day from this one (a recalculation; at most IB_MAX_DAYS) */
  from?: Date;
  /** One day: "2026-12-01" */
  dayKey?: string;
  /** Work out the differences without writing them */
  dryRun?: boolean;
}

export interface IbSettled {
  planId: string;
  affiliateId: string;
  level: number;
  /** The trader's partner, for a master's row */
  sourceAffiliateId: string | null;
  period: string;
  targetCents: number;
  paidCents: number;
  deltaCents: number;
  commissionId: string | null;
  skipped?: string;
}

/** The ended UTC days a run covers, oldest first. */
export function ibDays(o: IbOptions): Period[] {
  const now = o.now ?? new Date();
  const today = dayPeriod(now);
  if (o.dayKey) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.dayKey)) return [];
    const d = dayPeriod(new Date(`${o.dayKey}T00:00:00Z`));
    return d.key === o.dayKey && d.end <= now ? [d] : [];
  }
  if (o.from) {
    const first = dayPeriod(o.from);
    const n = Math.min(IB_MAX_DAYS, Math.round((today.start.getTime() - first.start.getTime()) / DAY_MS));
    return Array.from({ length: Math.max(0, n) }, (_, i) =>
      dayPeriod(new Date(first.start.getTime() + i * DAY_MS)),
    );
  }
  const n = o.days ?? 3;
  return Array.from({ length: n }, (_, i) => dayPeriod(new Date(today.start.getTime() - (n - i) * DAY_MS)));
}

type PlanRow = Prisma.IbPlanGetPayload<{ include: { versions: true } }>;
type AssignmentRow = Prisma.IbAssignmentGetPayload<object>;

/** Everything a brand's IB settlement needs that does not change during a run. */
export async function ibSetup(db: Db, brandId: string) {
  const [plans, assignments, groups, blocked, brand] = await Promise.all([
    db.ibPlan.findMany({ where: { brandId }, include: { versions: { orderBy: { version: 'asc' } } } }),
    db.ibAssignment.findMany({ where: { brandId } }),
    db.instrumentGroup.findMany({ where: { brandId }, select: { id: true, symbols: true } }),
    db.countrySetting.findMany({ where: { brandId, tradersBlocked: true }, select: { country: true } }),
    db.brand.findUniqueOrThrow({ where: { id: brandId }, select: { commissionHoldDays: true } }),
  ]);
  return {
    brandId,
    plans: new Map(plans.map((p) => [p.id, p])),
    assignments,
    groups: new Map(groups.map((g) => [g.id, new Set(g.symbols.map((s) => s.toUpperCase()))])) as IbGroups,
    blocked: new Set(blocked.map((b) => b.country)),
    holdDays: brand.commissionHoldDays,
  };
}
export type IbSetup = Awaited<ReturnType<typeof ibSetup>>;

const TARGET_RANK = (a: AssignmentRow) => (a.campaignId ? 0 : a.affiliateId ? 1 : a.partnerGroupId ? 2 : 3);

/** The IB plan for a partner (and campaign) at a moment: campaign, partner, group, everyone. */
export function ibPlanAt(
  s: Pick<IbSetup, 'assignments' | 'plans'>,
  who: { affiliateId: string; campaignId: string | null; partnerGroupId: string | null },
  at: Date,
): { plan: PlanRow; assignmentId: string } | null {
  const fits = s.assignments.filter(
    (a) =>
      a.effectiveFrom <= at &&
      (!a.effectiveTo || a.effectiveTo > at) &&
      (a.campaignId
        ? a.campaignId === who.campaignId
        : a.affiliateId
          ? a.affiliateId === who.affiliateId
          : a.partnerGroupId
            ? a.partnerGroupId === who.partnerGroupId
            : true),
  );
  fits.sort(
    (a, b) => TARGET_RANK(a) - TARGET_RANK(b) || b.effectiveFrom.getTime() - a.effectiveFrom.getTime(),
  );
  // By the assignment dates only, never the plan's status now: archiving a plan ends its
  // assignments, so days before it stay paid in a recalculation
  for (const a of fits) {
    const plan = s.plans.get(a.planId);
    if (plan) return { plan, assignmentId: a.id };
  }
  return null;
}

/** The version of a plan in force at a moment (the latest that started by then). */
export function ibVersionAt(plan: PlanRow, at: Date) {
  let found: PlanRow['versions'][number] | null = null;
  for (const v of plan.versions)
    if (v.effectiveFrom <= at && (!found || v.effectiveFrom >= found.effectiveFrom)) found = v;
  return found;
}

interface Target {
  planId: string;
  affiliateId: string;
  level: number;
  sourceAffiliateId: string | null;
  cents: number;
  versions: Set<number>;
  trades: number;
  records: Map<number, { kpi: string; mode: string; trades: number; units: number; cents: number }>;
  waitingForRate: number;
}

const keyOf = (t: Pick<Target, 'planId' | 'affiliateId' | 'level' | 'sourceAffiliateId'>) =>
  `${t.planId}|${t.affiliateId}|${t.level}|${t.sourceAffiliateId ?? ''}`;

type TradeRow = Prisma.TradeGetPayload<{
  select: typeof TRADE_SELECT;
}>;
const TRADE_SELECT = {
  id: true,
  tradingAccountId: true,
  symbol: true,
  lotsHundredths: true,
  notionalBaseCents: true,
  spreadBaseCents: true,
  feeBaseCents: true,
  openedAt: true,
  closedAt: true,
  tradingAccount: { select: { stage: true } },
  trader: {
    select: {
      country: true,
      affiliateId: true,
      click: { select: { campaignId: true, affiliateId: true } },
    },
  },
} as const;

export function toIbTrade(t: TradeRow): IbTrade {
  return {
    tradingAccountId: t.tradingAccountId,
    symbol: t.symbol,
    stage: t.tradingAccount.stage,
    lotsHundredths: t.lotsHundredths,
    volumeCents: t.notionalBaseCents == null ? null : Number(t.notionalBaseCents),
    spreadCents: t.spreadBaseCents == null ? null : Number(t.spreadBaseCents),
    feeCents: t.feeBaseCents == null ? null : Number(t.feeBaseCents),
    openedAt: t.openedAt,
    closedAt: t.closedAt,
    traderCountry: t.trader.country,
  };
}

/** What one day's trades should pay: every partner, plan and level. */
export async function ibDayTargets(db: Db, s: IbSetup, day: Period, o: IbOptions = {}): Promise<Target[]> {
  const trades = await db.trade.findMany({
    where: {
      brandId: s.brandId,
      closedAt: { gte: day.start, lt: day.end },
      trader: { affiliateId: o.affiliateId ? o.affiliateId : { not: null } },
    },
    select: TRADE_SELECT,
    orderBy: { closedAt: 'asc' },
  });
  if (!trades.length) return [];
  const affiliateIds = [...new Set(trades.map((t) => t.trader.affiliateId as string))];
  const affiliates = new Map(
    (
      await db.affiliate.findMany({
        where: { id: { in: affiliateIds } },
        select: { id: true, partnerGroupId: true },
      })
    ).map((a) => [a.id, a]),
  );

  // Trades by partner, plan and version
  const batches = new Map<
    string,
    { affiliateId: string; plan: PlanRow; version: number; records: IbRecord[]; trades: IbTrade[] }
  >();
  for (const t of trades) {
    const affiliateId = t.trader.affiliateId as string;
    const country = t.trader.country?.toUpperCase();
    if (country && s.blocked.has(country)) continue;
    const campaignId =
      t.trader.click?.affiliateId === affiliateId ? (t.trader.click?.campaignId ?? null) : null;
    const found = ibPlanAt(
      s,
      { affiliateId, campaignId, partnerGroupId: affiliates.get(affiliateId)?.partnerGroupId ?? null },
      t.closedAt,
    );
    if (!found || (o.planId && found.plan.id !== o.planId)) continue;
    const version = ibVersionAt(found.plan, t.closedAt);
    if (!version) continue;
    const key = `${affiliateId}|${found.plan.id}|${version.version}`;
    let b = batches.get(key);
    if (!b) {
      b = {
        affiliateId,
        plan: found.plan,
        version: version.version,
        records: readIbRecords(version.records).records,
        trades: [],
      };
      batches.set(key, b);
    }
    b.trades.push(toIbTrade(t));
  }

  const targets = new Map<string, Target>();
  const chains = new Map<string, Awaited<ReturnType<typeof chainOf>>>();
  for (const b of batches.values()) {
    const paidAccounts = await accountsPaidBefore(db, b, day, s.groups);
    const totals = ibTotals(b.records, b.trades, { groups: s.groups, paidAccounts });
    let chain = chains.get(b.affiliateId);
    if (!chain && totals.cents.length > 1) {
      chain = await chainOf(db, b.affiliateId);
      chains.set(b.affiliateId, chain);
    }
    totals.cents.forEach((_, level) => {
      // Level n is the master n levels up; only active masters earn
      const master = level === 0 ? null : chain?.find((m) => m.depth === level);
      if (level > 0 && !master?.active) return;
      const t: Target = {
        planId: b.plan.id,
        affiliateId: level === 0 ? b.affiliateId : (master?.id as string),
        level,
        sourceAffiliateId: level === 0 ? null : b.affiliateId,
        cents: 0,
        versions: new Set(),
        trades: 0,
        records: new Map(),
        waitingForRate: 0,
      };
      const k = keyOf(t);
      const into = targets.get(k) ?? t;
      targets.set(k, into);
      add(into, totals, level, b.version);
    });
  }
  return [...targets.values()];
}

function add(t: Target, totals: IbTotals, level: number, version: number) {
  t.cents += totals.cents[level] ?? 0;
  t.versions.add(version);
  t.trades += totals.trades;
  t.waitingForRate += totals.waitingForRate;
  for (const r of totals.records) {
    if (!r.trades) continue;
    const g = t.records.get(r.record) ?? { kpi: r.kpi, mode: r.mode, trades: 0, units: 0, cents: 0 };
    g.trades += r.trades;
    g.units += r.units;
    g.cents += r.cents[level] ?? 0;
    t.records.set(r.record, g);
  }
}

/**
 * For once-per-account records: the accounts trading today that already had a trade meeting
 * the record's conditions before today ("record|account").
 */
async function accountsPaidBefore(
  db: Db,
  b: { records: IbRecord[]; trades: IbTrade[] },
  day: Period,
  groups: IbGroups,
): Promise<Set<string>> {
  const out = new Set<string>();
  const perAccount = b.records.map((r, i) => [r, i] as const).filter(([r]) => r.mode === 'PER_ACCOUNT');
  if (!perAccount.length) return out;
  const accounts = [...new Set(b.trades.map((t) => t.tradingAccountId))];
  const earlier = await db.trade.findMany({
    where: { tradingAccountId: { in: accounts }, closedAt: { lt: day.start } },
    select: TRADE_SELECT,
  });
  for (const row of earlier) {
    const t = toIbTrade(row);
    for (const [r, i] of perAccount)
      if (!ibConditionFailure(r.conditions, t, groups)) out.add(`${i}|${t.tradingAccountId}`);
  }
  return out;
}

/** Settles IB commissions for ended days (or works out the differences, with dryRun). */
export async function settleIbDays(prisma: PrismaClient, o: IbOptions = {}): Promise<IbSettled[]> {
  const now = o.now ?? new Date();
  const brands = o.brandId
    ? [o.brandId]
    : (await prisma.ibPlan.findMany({ distinct: ['brandId'], select: { brandId: true } })).map(
        (b) => b.brandId,
      );
  const out: IbSettled[] = [];
  for (const brandId of brands) {
    const s = await ibSetup(prisma, brandId);
    if (!s.plans.size) continue;
    for (const day of ibDays({ ...o, now })) {
      const targets = await ibDayTargets(prisma, s, day, o);
      const paid = await prisma.commission.findMany({
        where: {
          brandId,
          kind: 'IB',
          period: day.key,
          ...(o.planId && { ibPlanId: o.planId }),
          ...(o.affiliateId && {
            OR: [{ affiliateId: o.affiliateId, tierLevel: 0 }, { sourceAffiliateId: o.affiliateId }],
          }),
        },
        select: {
          ibPlanId: true,
          affiliateId: true,
          tierLevel: true,
          sourceAffiliateId: true,
          amountCents: true,
          status: true,
        },
      });
      const already = new Map<string, { cents: number; rejected: boolean }>();
      for (const p of paid) {
        const k = keyOf({
          planId: p.ibPlanId as string,
          affiliateId: p.affiliateId,
          level: p.tierLevel,
          sourceAffiliateId: p.sourceAffiliateId,
        });
        const g = already.get(k) ?? { cents: 0, rejected: false };
        if (p.status === 'REJECTED') g.rejected = true;
        if (!(NOT_COUNTED as readonly string[]).includes(p.status)) g.cents += p.amountCents;
        already.set(k, g);
      }
      const byKey = new Map(targets.map((t) => [keyOf(t), t]));
      // Paid before but nothing now (trades gone, plan changed): taken back to 0
      for (const p of paid) {
        const k = keyOf({
          planId: p.ibPlanId as string,
          affiliateId: p.affiliateId,
          level: p.tierLevel,
          sourceAffiliateId: p.sourceAffiliateId,
        });
        if (!byKey.has(k))
          byKey.set(k, {
            planId: p.ibPlanId as string,
            affiliateId: p.affiliateId,
            level: p.tierLevel,
            sourceAffiliateId: p.sourceAffiliateId,
            cents: 0,
            versions: new Set(),
            trades: 0,
            records: new Map(),
            waitingForRate: 0,
          });
      }
      for (const [k, t] of [...byKey].sort(([a], [b]) => a.localeCompare(b))) {
        const before = already.get(k) ?? { cents: 0, rejected: false };
        const targetCents = roundCents(t.cents);
        const base = {
          planId: t.planId,
          affiliateId: t.affiliateId,
          level: t.level,
          sourceAffiliateId: t.sourceAffiliateId,
          period: day.key,
          targetCents,
          paidCents: before.cents,
        };
        if (before.rejected) {
          out.push({
            ...base,
            deltaCents: 0,
            commissionId: null,
            skipped: 'staff rejected a commission for this day',
          });
          continue;
        }
        const delta = targetCents - before.cents;
        if (delta === 0 || o.dryRun) {
          out.push({ ...base, deltaCents: delta, commissionId: null });
          continue;
        }
        const plan = s.plans.get(t.planId) as PlanRow;
        out.push(
          await prisma.$transaction((tx) => writeIbDelta(tx, { s, plan, t, day, targetCents, now }), {
            timeout: 30_000,
          }),
        );
      }
    }
  }
  return out;
}

async function writeIbDelta(
  tx: Tx,
  a: { s: IbSetup; plan: PlanRow; t: Target; day: Period; targetCents: number; now: Date },
): Promise<IbSettled> {
  const { plan, t, day, now } = a;
  await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${t.affiliateId} FOR NO KEY UPDATE`;
  // Read again under the lock: another run may have written in between
  const rows = await tx.commission.findMany({
    where: {
      ibPlanId: plan.id,
      affiliateId: t.affiliateId,
      tierLevel: t.level,
      sourceAffiliateId: t.sourceAffiliateId,
      kind: 'IB',
      period: day.key,
    },
    select: { amountCents: true, status: true },
  });
  const paid = rows
    .filter((r) => !(NOT_COUNTED as readonly string[]).includes(r.status))
    .reduce((n, r) => n + r.amountCents, 0);
  const base = {
    planId: plan.id,
    affiliateId: t.affiliateId,
    level: t.level,
    sourceAffiliateId: t.sourceAffiliateId,
    period: day.key,
    targetCents: a.targetCents,
    paidCents: paid,
  };
  if (rows.some((r) => r.status === 'REJECTED'))
    return {
      ...base,
      deltaCents: 0,
      commissionId: null,
      skipped: 'staff rejected a commission for this day',
    };
  const delta = a.targetCents - paid;
  if (delta === 0) return { ...base, deltaCents: 0, commissionId: null };
  const affiliate = await tx.affiliate.findUniqueOrThrow({
    where: { id: t.affiliateId },
    select: { userId: true },
  });
  const holdDays = plan.holdDays ?? a.s.holdDays;
  const maturesAt = addDays(day.end, holdDays);
  const versions = [...t.versions].sort((x, y) => x - y);
  const row = await tx.commission.create({
    data: {
      brandId: plan.brandId,
      affiliateId: t.affiliateId,
      userId: affiliate.userId,
      ibPlanId: plan.id,
      planVersion: versions.at(-1) ?? null,
      kind: 'IB',
      tierLevel: t.level,
      sourceAffiliateId: t.sourceAffiliateId,
      amountCents: delta,
      rate: 0,
      period: day.key,
      earnedAt: new Date(day.end.getTime() - 1),
      maturesAt,
      status: maturesAt <= now ? 'READY' : 'PENDING',
      calc: {
        ibPlan: plan.name,
        versions,
        day: day.key,
        level: t.level,
        trades: t.trades,
        records: [...t.records].map(([i, r]) => ({
          record: i + 1,
          kpi: r.kpi,
          mode: r.mode,
          trades: r.trades,
          units: Math.round(r.units * 10_000) / 10_000,
          cents: Math.round(r.cents * 10_000) / 10_000,
        })),
        waitingForRate: t.waitingForRate,
        targetCents: a.targetCents,
        alreadyPaidCents: paid,
        holdDays,
      } as Prisma.InputJsonObject,
    },
    select: { id: true },
  });
  // A partner who splits with their master shares their IB day too (MT-4)
  if (t.level === 0) await createSplits(tx, [row.id]);
  return { ...base, deltaCents: delta, commissionId: row.id };
}

// ─── The trade simulator (IB-5) ───────────────────────────────────

export interface SimulatedTrade {
  symbol: string;
  lots: number;
  /** Notional volume, base-currency cents */
  volumeCents?: number | null;
  spreadCents?: number | null;
  feeCents?: number | null;
  stage?: IbTrade['stage'];
  durationSeconds?: number;
  traderCountry?: string | null;
  /** Trades with the same account label are one trading account (once-per-account records) */
  account?: string;
}

export interface IbSimulation {
  plan: { id: string; name: string; version: number; effectiveFrom: Date } | null;
  levels: {
    level: number;
    affiliate: { id: string; referralCode: string; name: string } | null;
    active: boolean;
    cents: number;
    records: { record: number; kpi: string; mode: string; trades: number; units: number; cents: number }[];
  }[];
  totalCents: number;
  skipped: { reason: string; trades: number }[];
  error?: string;
}

/**
 * What sample trades would pay the partner and each master under the IB plan in force at `at`
 * (or the plan given). Nothing is written.
 */
export async function simulateIbTrades(
  db: Db,
  a: { brandId: string; affiliateId: string; planId?: string | null; at?: Date; trades: SimulatedTrade[] },
): Promise<IbSimulation> {
  const at = a.at ?? new Date();
  const s = await ibSetup(db, a.brandId);
  const affiliate = await db.affiliate.findUniqueOrThrow({
    where: { id: a.affiliateId },
    select: { id: true, referralCode: true, partnerGroupId: true, user: { select: { name: true } } },
  });
  const plan = a.planId
    ? (s.plans.get(a.planId) ?? null)
    : (ibPlanAt(
        s,
        { affiliateId: affiliate.id, campaignId: null, partnerGroupId: affiliate.partnerGroupId },
        at,
      )?.plan ?? null);
  const empty = { levels: [], totalCents: 0, skipped: [] };
  if (!plan) return { plan: null, ...empty, error: 'no IB plan in force for this partner' };
  const version = ibVersionAt(plan, at);
  if (!version) return { plan: null, ...empty, error: `${plan.name} has no version in force then` };
  const { records, error } = readIbRecords(version.records);
  if (error) return { plan: null, ...empty, error };
  const trades: IbTrade[] = a.trades.map((t) => ({
    tradingAccountId: t.account ?? 'A',
    symbol: t.symbol,
    stage: t.stage ?? 'FUNDED',
    lotsHundredths: Math.round(t.lots * 100),
    volumeCents: t.volumeCents ?? null,
    spreadCents: t.spreadCents ?? null,
    feeCents: t.feeCents ?? null,
    openedAt: new Date(at.getTime() - (t.durationSeconds ?? 3600) * 1000),
    closedAt: at,
    traderCountry: t.traderCountry ?? null,
  }));
  const totals = ibTotals(records, trades, { groups: s.groups });
  const chain = totals.cents.length > 1 ? await chainOf(db, affiliate.id) : [];
  const levels = totals.cents.map((c, level) => {
    const m = level === 0 ? null : chain.find((x) => x.depth === level);
    return {
      level,
      affiliate:
        level === 0
          ? { id: affiliate.id, referralCode: affiliate.referralCode, name: affiliate.user.name }
          : m
            ? { id: m.id, referralCode: m.referralCode, name: m.name }
            : null,
      active: level === 0 || !!m?.active,
      cents: roundCents(c),
      records: totals.records
        .filter((r) => r.trades)
        .map((r) => ({
          record: r.record + 1,
          kpi: r.kpi,
          mode: r.mode,
          trades: r.trades,
          units: r.units,
          cents: Math.round((r.cents[level] ?? 0) * 10_000) / 10_000,
        })),
    };
  });
  return {
    plan: { id: plan.id, name: plan.name, version: version.version, effectiveFrom: version.effectiveFrom },
    levels,
    totalCents: levels.filter((l) => l.affiliate && l.active).reduce((n, l) => n + l.cents, 0),
    skipped: totals.skipped,
  };
}

/** Exported for the plan screen: the groups a version names that do not exist. */
export function unknownGroups(records: readonly IbRecord[], groups: IbGroups): string[] {
  return ibGroupIds(records).filter((g) => !groups.has(g));
}
