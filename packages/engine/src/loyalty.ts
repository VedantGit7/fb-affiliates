/**
 * Loyalty levels against the database (SPEC GAM-1, PRT-15). The rules are in
 * @fb/shared/loyalty (which level) and loyalty-rules.ts (what it earns).
 *
 *   settleLoyalty     run by the worker, and at once when staff start a plan: places partners when
 *                     a plan starts, takes in those who join later, decides every partner's level
 *                     once a period has ended, pays the levels' bonuses, and closes plans that end.
 *                     Run again it writes only what changed. The last ended period is looked at
 *                     again once a day, so a late sale or a review decision is caught.
 *   setLoyaltyLevel   staff give a partner a level and fix it, with a reason (or let go of it)
 *   loyaltyStatus     a partner's level and how far the next one is (portal)
 *
 * A new level counts from the moment it is decided: sales made before are never paid again
 * differently. Bonuses are settled by difference: what the period's decision is worth now, less
 * what was written for it. They are commissions without an event, with the hold, approval and
 * ledger of any other; one that staff rejected is left alone.
 *
 * Only active partners are decided on. A partner belongs to the first running plan, by priority,
 * that takes them; someone suspended keeps their level until they are back.
 */
import { Prisma, type PrismaClient } from '@fb/db';
import { fraudSettings, holdDaysFor } from '@fb/shared/fraud';
import {
  bonusLevels,
  decideLevel,
  type LoyaltyRules,
  type LoyaltyValues,
  levelIndex,
  levelReached,
  loyaltyKpis,
  type Outcome,
  openLevel,
  versionAt,
} from '@fb/shared/loyalty';
import { addDays } from './calc';
import { type KpiSource, kpiSources, partnerKpis } from './kpis';
import { readVersions, type StoredVersion } from './loyalty-track';
import { createOverrides } from './overrides';
import { endedPeriods, type Period, periodOf } from './tier-rules';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

/** How many ended periods to look back on (a worker that was off catches up this far) */
const PERIODS_BACK = 3;
const RECHECK_HOURS = 20;
const GONE = ['REJECTED', 'TERMINATED'];

export interface LoyaltyChange {
  kind: 'UP' | 'DOWN' | 'AT_RISK';
  planId: string;
  affiliateId: string;
  fromLevelId: string | null;
  toLevelId: string | null;
  bonusCents: number;
  /** For AT_RISK: periods left before the partner moves down, the next one included */
  periodsLeft: number | null;
  /** Names this change once, for emails */
  key: string;
  at: Date;
}
/** Told about every change, in its transaction (the emails; the engine sends none itself). */
export type LoyaltyNotifier = (tx: Tx, change: LoyaltyChange) => Promise<unknown>;

export interface SettleLoyaltyOptions {
  now?: Date;
  brandId?: string;
  planId?: string;
  /** Look at decided periods again now, not once a day */
  recheck?: boolean;
  notify?: LoyaltyNotifier;
}
export interface LoyaltyRun {
  placed: number;
  decided: number;
  /** Partners whose level changed */
  moved: number;
  /** Bonus commissions written */
  bonuses: number;
  bonusCents: number;
  ended: number;
}

// ─── Who takes part ───────────────────────────────────────────────

export interface TakesPart {
  affiliateIds: string[];
  partnerGroupIds: string[];
  countries: string[];
  excludedAffiliateIds: string[];
}
export interface Candidate {
  id: string;
  partnerGroupId: string | null;
  country: string | null;
}
export function takesPart(p: TakesPart, a: Candidate): boolean {
  if (p.excludedAffiliateIds.includes(a.id)) return false;
  if (!p.affiliateIds.length && !p.partnerGroupIds.length && !p.countries.length) return true;
  return (
    p.affiliateIds.includes(a.id) ||
    (!!a.partnerGroupId && p.partnerGroupIds.includes(a.partnerGroupId)) ||
    (!!a.country && p.countries.includes(a.country.toUpperCase()))
  );
}

/** Running plans in the order partners are taken in. */
export const runningPlans = (db: Db, brandId: string, now: Date) =>
  db.loyaltyPlan.findMany({
    where: { brandId, status: 'ACTIVE', startsAt: { lte: now } },
    orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    include: { versions: { where: { status: 'APPROVED' }, orderBy: { version: 'asc' } } },
  });
type PlanRow = Awaited<ReturnType<typeof runningPlans>>[number];

// ─── Results ──────────────────────────────────────────────────────

/** Where the results of `window` periods begin, when `last` is the last of them. */
export function windowStart(last: Period, window: number, period: LoyaltyRules['period']): Date {
  return window > 1 ? (endedPeriods(last.start, period, window - 1).at(-1) as Period).start : last.start;
}

/**
 * Partners with anything to count between two dates; everyone else's results are all zero. Sales,
 * other events and sign-ups always count; clicks, trades and banner views only when `need` (the
 * sources the rules' KPIs read, `kpiSources`) names them, or when it is left out. Each partner
 * comes back once from the database (step 5.3: a window of clicks was millions of rows).
 */
export async function partnersWithResults(
  db: Db,
  brandId: string,
  from: Date,
  to: Date,
  need?: ReadonlySet<KpiSource>,
): Promise<Set<string>> {
  const reads = (x: KpiSource) => !need || need.has(x);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const parts = [
    Prisma.sql`SELECT DISTINCT affiliate_id FROM events
      WHERE brand_id = ${brandId} AND affiliate_id IS NOT NULL AND occurred_at >= ${from} AND occurred_at < ${to}`,
    Prisma.sql`SELECT DISTINCT affiliate_id FROM traders
      WHERE brand_id = ${brandId} AND affiliate_id IS NOT NULL AND signed_up_at >= ${from} AND signed_up_at < ${to}`,
    ...(reads('clicks')
      ? [
          Prisma.sql`SELECT DISTINCT affiliate_id FROM clicks
            WHERE brand_id = ${brandId} AND created_at >= ${from} AND created_at < ${to}`,
        ]
      : []),
    ...(reads('trades')
      ? [
          Prisma.sql`SELECT DISTINCT t.affiliate_id FROM trades x JOIN traders t ON t.id = x.trader_id
            WHERE t.brand_id = ${brandId} AND t.affiliate_id IS NOT NULL AND x.closed_at >= ${from} AND x.closed_at < ${to}`,
        ]
      : []),
    ...(reads('impressions')
      ? [
          Prisma.sql`SELECT DISTINCT affiliate_id FROM impression_days
            WHERE brand_id = ${brandId} AND day >= ${day(from)}::date AND day < ${day(to)}::date`,
        ]
      : []),
  ];
  const rows = await db.$queryRaw<{ affiliate_id: string | null }[]>`${Prisma.join(parts, ' UNION ')}`;
  return new Set(rows.flatMap((r) => (r.affiliate_id ? [r.affiliate_id] : [])));
}

/** The values of the KPIs the rules use, for one partner ('' = a partner with no results). */
export async function loyaltyValues(
  db: Db,
  a: { brandId: string; affiliateId: string; rules: LoyaltyRules; from: Date; to: Date },
): Promise<Record<string, number | null>> {
  const keys = loyaltyKpis(a.rules);
  if (!keys.length) return {};
  const all = await partnerKpis(db, a);
  return Object.fromEntries(keys.map((k) => [k, all[k] ?? null]));
}

/** Values for many partners over one window, counting those without results only once. */
async function valuesFor(db: Db, a: { brandId: string; rules: LoyaltyRules; from: Date; to: Date }) {
  const busy = await partnersWithResults(db, a.brandId, a.from, a.to, kpiSources(loyaltyKpis(a.rules)));
  const none = await loyaltyValues(db, { ...a, affiliateId: '' });
  return (affiliateId: string): Promise<LoyaltyValues> =>
    busy.has(affiliateId) ? loyaltyValues(db, { ...a, affiliateId }) : Promise.resolve(none);
}

// ─── Settling ─────────────────────────────────────────────────────

export async function settleLoyalty(
  prisma: PrismaClient,
  opts: SettleLoyaltyOptions = {},
): Promise<LoyaltyRun> {
  const now = opts.now ?? new Date();
  const out: LoyaltyRun = { placed: 0, decided: 0, moved: 0, bonuses: 0, bonusCents: 0, ended: 0 };
  const brands = opts.brandId
    ? [opts.brandId]
    : (
        await prisma.loyaltyPlan.findMany({
          where: { status: 'ACTIVE' },
          distinct: ['brandId'],
          select: { brandId: true },
        })
      ).map((p) => p.brandId);
  for (const brandId of brands) {
    const plans = await runningPlans(prisma, brandId, now);
    if (!plans.length) continue;
    const partners = await prisma.affiliate.findMany({
      where: { brandId },
      select: { id: true, partnerGroupId: true, country: true, status: true },
      orderBy: { id: 'asc' },
    });
    const ending = (p: PlanRow) => !!p.endsAt && p.endsAt <= now;
    // The plan each partner belongs to now: the first that takes them
    const planOf = new Map<string, string>();
    for (const a of partners) {
      if (GONE.includes(a.status)) continue;
      const p = plans.find((x) => !ending(x) && takesPart(x, a));
      if (p) planOf.set(a.id, p.id);
    }
    const active = new Set(partners.filter((a) => a.status === 'ACTIVE').map((a) => a.id));
    const mine = plans.filter((p) => !opts.planId || p.id === opts.planId);
    // Ended periods first, for all plans: a partner who moves plans is paid for the period before
    for (const plan of mine) await decidePeriods(prisma, { plan, active, now, opts, out });
    for (const plan of mine) {
      const open = await prisma.loyaltyStanding.findMany({
        where: { planId: plan.id, toAt: null },
        select: { id: true, affiliateId: true },
      });
      const leaving = open.filter((s) => ending(plan) || planOf.get(s.affiliateId) !== plan.id);
      if (leaving.length)
        await prisma.loyaltyStanding.updateMany({
          where: { id: { in: leaving.map((s) => s.id) }, toAt: null },
          data: { toAt: now },
        });
      if (ending(plan)) {
        await prisma.loyaltyPlan.update({ where: { id: plan.id }, data: { status: 'ENDED' } });
        out.ended++;
        continue;
      }
      const inPlan = new Set(open.filter((s) => !leaving.includes(s)).map((s) => s.affiliateId));
      const joining = [...active].filter((id) => planOf.get(id) === plan.id && !inPlan.has(id));
      const first = await place(prisma, { plan, joining, now, opts, out });
      // Only now has the plan partners: periods that ended since its start (nothing ran then)
      if (first) await decidePeriods(prisma, { plan, active, now, opts, out });
    }
  }
  return out;
}

const startKey = (at: Date) => `start:${at.toISOString().slice(0, 10)}`;

/**
 * Partners new to a plan: by their results when the plan starts, else at its open level. True when
 * this was the plan's start.
 */
async function place(
  prisma: PrismaClient,
  a: { plan: PlanRow; joining: string[]; now: Date; opts: SettleLoyaltyOptions; out: LoyaltyRun },
): Promise<boolean> {
  const { plan, now, opts, out } = a;
  const versions = readVersions(plan.versions);
  const version = versionAt(versions, now);
  if (!version) return false;
  const { rules } = version;
  const startsAt = plan.startsAt as Date;
  const key = startKey(startsAt);
  const started = await prisma.loyaltyPeriodRun.findUnique({
    where: { planId_period: { planId: plan.id, period: key } },
  });
  const open = openLevel(rules);
  const last = endedPeriods(startsAt, rules.period, 1)[0] as Period;
  const values =
    !started && rules.placement !== 'NONE'
      ? await valuesFor(prisma, {
          brandId: plan.brandId,
          rules,
          from: windowStart(last, rules.window, rules.period),
          to: last.end,
        })
      : null;
  for (const affiliateId of a.joining) {
    const kpis = values ? await values(affiliateId) : {};
    const level = values ? Math.max(levelReached(rules, kpis), open) : open;
    const levelId = rules.levels[level]?.id ?? null;
    await prisma.$transaction(
      async (tx) => {
        await lockPartner(tx, affiliateId);
        if (await tx.loyaltyStanding.findFirst({ where: { planId: plan.id, affiliateId, toAt: null } }))
          return;
        await tx.loyaltyStanding.create({
          data: {
            brandId: plan.brandId,
            planId: plan.id,
            affiliateId,
            levelId,
            fromAt: now,
            createdAt: now,
            cause: started ? 'JOIN' : 'START',
            period: started ? null : key,
          },
        });
        out.placed++;
        if (started) return;
        await tx.loyaltyDecision.create({
          data: {
            brandId: plan.brandId,
            planId: plan.id,
            affiliateId,
            period: key,
            versionId: version.id,
            toLevelId: levelId,
            outcome: levelId ? 'UP' : 'NONE',
            kpiValues: kpis as Prisma.InputJsonObject,
            decidedAt: now,
          },
        });
        const bonus =
          rules.placement === 'LEVELS_AND_BONUS'
            ? await settleBonuses(tx, {
                plan,
                affiliateId,
                rules,
                period: key,
                earnedAt: now,
                levels: bonusLevels(rules, -1, level),
                now,
              })
            : [];
        count(out, bonus);
        // Being at the level everybody starts on is no news
        if (level > open && plan.notify)
          await opts.notify?.(tx, {
            kind: 'UP',
            planId: plan.id,
            affiliateId,
            fromLevelId: null,
            toLevelId: levelId,
            bonusCents: sum(bonus),
            periodsLeft: null,
            key: `${plan.id}:${key}`,
            at: now,
          });
      },
      { timeout: 30_000 },
    );
  }
  if (!started)
    await prisma.loyaltyPeriodRun.upsert({
      where: { planId_period: { planId: plan.id, period: key } },
      create: {
        planId: plan.id,
        brandId: plan.brandId,
        period: key,
        startsAt: last.start,
        endsAt: last.end,
        decidedAt: now,
        checkedAt: now,
      },
      update: {},
    });
  return !started;
}

/** Ended periods of a plan that its rules decide on, oldest first. */
export function periodsToDecide(
  plan: { startsAt: Date | null; endsAt: Date | null },
  versions: readonly StoredVersion[],
  now: Date,
): { period: Period; version: StoredVersion }[] {
  return (['MONTH', 'QUARTER'] as const)
    .flatMap((size) => endedPeriods(now, size, PERIODS_BACK).map((period) => ({ size, period })))
    .filter(
      ({ period }) =>
        !!plan.startsAt && period.end > plan.startsAt && (!plan.endsAt || period.end <= plan.endsAt),
    )
    .flatMap(({ size, period }) => {
      // The rules in force at the period's last moment decide it
      const version = versionAt(versions, new Date(period.end.getTime() - 1));
      return version && version.rules.period === size ? [{ period, version }] : [];
    })
    .sort((a, b) => +a.period.end - +b.period.end);
}

async function decidePeriods(
  prisma: PrismaClient,
  a: { plan: PlanRow; active: Set<string>; now: Date; opts: SettleLoyaltyOptions; out: LoyaltyRun },
): Promise<void> {
  const { plan, active, now, opts, out } = a;
  const versions = readVersions(plan.versions);
  const list = periodsToDecide(plan, versions, now);
  const runs = new Map(
    (await prisma.loyaltyPeriodRun.findMany({ where: { planId: plan.id } })).map((r) => [r.period, r]),
  );
  if (!runs.has(startKey(plan.startsAt as Date))) return; // nobody is placed yet
  for (const [i, { period, version }] of list.entries()) {
    const run = runs.get(period.key);
    if (run) {
      // A later period builds on this one: it is closed once that one was decided
      if (list.slice(i + 1).some((x) => runs.has(x.period.key))) continue;
      if (!opts.recheck && now.getTime() - run.checkedAt.getTime() < RECHECK_HOURS * 3_600_000) continue;
    }
    const standings = await prisma.loyaltyStanding.findMany({
      where: { planId: plan.id, toAt: null },
      select: { affiliateId: true },
      orderBy: { affiliateId: 'asc' },
    });
    // In the plan before the period ended (those placed at its start count from the start)
    const since = new Set(
      (
        await prisma.loyaltyStanding.findMany({
          where: { planId: plan.id, OR: [{ fromAt: { lt: period.end } }, { cause: 'START' }] },
          distinct: ['affiliateId'],
          select: { affiliateId: true },
        })
      ).map((s) => s.affiliateId),
    );
    const values = await valuesFor(prisma, {
      brandId: plan.brandId,
      rules: version.rules,
      from: windowStart(period, version.rules.window, version.rules.period),
      to: period.end,
    });
    for (const { affiliateId } of standings) {
      if (!active.has(affiliateId) || !since.has(affiliateId)) continue;
      const kpis = await values(affiliateId);
      await prisma.$transaction(
        (tx) => decideOne(tx, { plan, versions, version, period, affiliateId, kpis, now, opts, out }),
        { timeout: 30_000 },
      );
    }
    const id = { planId: plan.id, period: period.key };
    await prisma.loyaltyPeriodRun.upsert({
      where: { planId_period: id },
      create: {
        ...id,
        brandId: plan.brandId,
        startsAt: period.start,
        endsAt: period.end,
        decidedAt: now,
        checkedAt: now,
      },
      update: { checkedAt: now },
    });
  }
}

/** Whether staff's hold on a level still counts. */
export const isFixed = (s: { fixed: boolean; fixedUntil: Date | null }, at: Date): boolean =>
  s.fixed && (!s.fixedUntil || s.fixedUntil > at);

async function decideOne(
  tx: Tx,
  a: {
    plan: PlanRow;
    versions: StoredVersion[];
    version: StoredVersion;
    period: Period;
    affiliateId: string;
    kpis: LoyaltyValues;
    now: Date;
    opts: SettleLoyaltyOptions;
    out: LoyaltyRun;
  },
): Promise<void> {
  const { plan, versions, version, period, affiliateId, kpis, now, opts, out } = a;
  const { rules } = version;
  const who = { planId: plan.id, affiliateId };
  await lockPartner(tx, affiliateId);
  const open = await tx.loyaltyStanding.findFirst({ where: { ...who, toAt: null } });
  if (!open) return;
  const before = await tx.loyaltyDecision.findUnique({
    where: { planId_affiliateId_period: { ...who, period: period.key } },
  });
  if (
    before &&
    ((await tx.loyaltyDecision.findFirst({
      where: { ...who, decidedAt: { gt: before.decidedAt } },
      select: { id: true },
    })) ||
      // Staff set the level (or the partner came back) since: that stands
      (open.fromAt > before.decidedAt && open.cause !== 'CORRECTION'))
  )
    return;

  const last = before
    ? null
    : await tx.loyaltyDecision.findFirst({ where: who, orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }] });
  const fromLevelId = before ? before.fromLevelId : open.levelId;
  // Missed periods count on only while nothing else changed the level in between
  const missedBefore = before
    ? before.missedBefore
    : last && last.toLevelId === open.levelId && open.fromAt <= last.decidedAt
      ? last.missed
      : 0;
  const from = levelIndex(fromLevelId, rules, versions);
  const result: { level: number; missed: number; outcome: Outcome } = isFixed(open, now)
    ? { level: from, missed: 0, outcome: 'FIXED' }
    : decideLevel(rules, { level: from, missed: missedBefore }, kpis);
  const toLevelId = rules.levels[result.level]?.id ?? null;
  const same =
    !!before &&
    before.toLevelId === toLevelId &&
    before.outcome === result.outcome &&
    before.missed === result.missed;
  const decided = {
    versionId: version.id,
    toLevelId,
    outcome: result.outcome,
    missed: result.missed,
    kpiValues: kpis as Prisma.InputJsonObject,
  };
  if (before)
    await tx.loyaltyDecision.update({
      where: { id: before.id },
      data: { ...decided, ...(!same && { correctedAt: now }) },
    });
  else {
    await tx.loyaltyDecision.create({
      data: {
        ...who,
        brandId: plan.brandId,
        period: period.key,
        fromLevelId,
        missedBefore,
        decidedAt: now,
        ...decided,
      },
    });
    out.decided++;
  }
  if (open.levelId !== toLevelId) {
    await tx.loyaltyStanding.update({ where: { id: open.id }, data: { toAt: now } });
    await tx.loyaltyStanding.create({
      data: {
        ...who,
        brandId: plan.brandId,
        levelId: toLevelId,
        fromAt: now,
        createdAt: now,
        cause: before ? 'CORRECTION' : 'PERIOD',
        period: period.key,
      },
    });
    out.moved++;
  }
  const bonus = await settleBonuses(tx, {
    plan,
    affiliateId,
    rules,
    period: period.key,
    // The period's last moment: it counts on the period's last day
    earnedAt: new Date(period.end.getTime() - 1),
    levels: bonusLevels(rules, from, result.level),
    now,
  });
  count(out, bonus);
  if (!plan.notify || !opts.notify) return;
  const was = levelIndex(open.levelId, rules, versions);
  const kind =
    result.level > was
      ? 'UP'
      : result.level < was
        ? 'DOWN'
        : result.outcome === 'GRACE' && !same
          ? 'AT_RISK'
          : null;
  if (kind)
    await opts.notify(tx, {
      kind,
      ...who,
      fromLevelId: open.levelId,
      toLevelId,
      bonusCents: Math.max(0, sum(bonus)),
      periodsLeft: kind === 'AT_RISK' ? rules.grace - result.missed + 1 : null,
      key: `${plan.id}:${period.key}${before ? `:${now.getTime()}` : ''}`,
      at: now,
    });
}

// ─── Bonuses ──────────────────────────────────────────────────────

interface Written {
  id: string;
  amountCents: number;
}
const sum = (rows: Written[]) => rows.reduce((s, r) => s + r.amountCents, 0);
const count = (out: LoyaltyRun, rows: Written[]) => {
  out.bonuses += rows.length;
  out.bonusCents += sum(rows);
};
const lockPartner = (tx: Tx, id: string) =>
  tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${id} FOR NO KEY UPDATE`;

/** Writes what the levels' bonuses for a period come to, less what was written for it before. */
async function settleBonuses(
  tx: Tx,
  a: {
    plan: { id: string; brandId: string; name: string };
    affiliateId: string;
    rules: LoyaltyRules;
    period: string;
    earnedAt: Date;
    /** Indexes of the levels that pay */
    levels: number[];
    now: Date;
  },
): Promise<Written[]> {
  const written = await tx.commission.findMany({
    where: {
      loyaltyPlanId: a.plan.id,
      affiliateId: a.affiliateId,
      kind: 'LOYALTY_BONUS',
      tierLevel: 0,
      status: { not: 'CANCELLED' },
    },
    select: { loyaltyLevelId: true, period: true, amountCents: true, status: true },
  });
  const target = new Map<string, number>();
  for (const i of a.levels) {
    const l = a.rules.levels[i];
    if (!l?.rewards.bonusCents) continue;
    // Once per partner: not if it was earned in another period (or refused there by staff)
    const elsewhere = written
      .filter((c) => c.loyaltyLevelId === l.id && c.period !== a.period)
      .reduce((s, c) => s + c.amountCents, 0);
    if (l.rewards.bonusWhen === 'FIRST_TIME' && elsewhere > 0) continue;
    target.set(l.id, l.rewards.bonusCents);
  }
  const here = written.filter((c) => c.period === a.period);
  const ids = new Set([...target.keys(), ...here.map((c) => c.loyaltyLevelId as string)]);
  if (!ids.size) return [];
  const affiliate = await tx.affiliate.findUniqueOrThrow({
    where: { id: a.affiliateId },
    select: { userId: true, riskLevel: true, trustLevel: true },
  });
  const brand = await tx.brand.findUniqueOrThrow({
    where: { id: a.plan.brandId },
    select: { commissionHoldDays: true, fraudSettings: true },
  });
  const names = await tx.loyaltyLevel.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true },
  });
  const holdDays = holdDaysFor(
    a.rules.bonusHoldDays ?? brand.commissionHoldDays,
    affiliate,
    fraudSettings(brand.fraudSettings),
  );
  const maturesAt = addDays(a.earnedAt, holdDays);
  const out: Written[] = [];
  for (const levelId of ids) {
    const rows = here.filter((c) => c.loyaltyLevelId === levelId);
    if (rows.some((c) => c.status === 'REJECTED')) continue;
    const already = rows.reduce((s, c) => s + c.amountCents, 0);
    const due = target.get(levelId) ?? 0;
    if (due === already) continue;
    out.push(
      await tx.commission.create({
        data: {
          brandId: a.plan.brandId,
          affiliateId: a.affiliateId,
          userId: affiliate.userId,
          kind: 'LOYALTY_BONUS',
          amountCents: due - already,
          rate: 0,
          period: a.period,
          earnedAt: a.earnedAt,
          maturesAt,
          status: maturesAt <= a.now ? 'READY' : 'PENDING',
          loyaltyPlanId: a.plan.id,
          loyaltyLevelId: levelId,
          calc: {
            loyaltyPlan: a.plan.name,
            level: names.find((n) => n.id === levelId)?.name ?? '',
            period: a.period,
            bonusCents: due,
            alreadyWrittenCents: already,
            holdDays,
          },
        },
        select: { id: true, amountCents: true },
      }),
    );
  }
  // The masters' overrides on them (MT-2)
  await createOverrides(
    tx,
    out.map((r) => r.id),
  );
  return out;
}

// ─── Staff give a level ───────────────────────────────────────────

export class LoyaltyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LoyaltyError';
  }
}

export interface SetLevelInput {
  planId: string;
  affiliateId: string;
  /** null: no level; leave out to keep the one they have */
  levelId?: string | null;
  /** Results do not move the partner, until `until` (null: until staff let go) */
  fixed: boolean;
  until?: Date | null;
  note: string;
  payBonus?: boolean;
  by: string | null;
  now?: Date;
  notify?: LoyaltyNotifier;
}

/** Gives a partner a level from now, fixed or not. Returns the change and the bonus written. */
export async function setLoyaltyLevel(
  prisma: PrismaClient,
  input: SetLevelInput,
): Promise<{ fromLevelId: string | null; toLevelId: string | null; bonusCents: number }> {
  const now = input.now ?? new Date();
  return prisma.$transaction(
    async (tx) => {
      await lockPartner(tx, input.affiliateId);
      const plan = await tx.loyaltyPlan.findUnique({
        where: { id: input.planId },
        include: { versions: { where: { status: 'APPROVED' }, orderBy: { version: 'asc' } } },
      });
      const who = { planId: input.planId, affiliateId: input.affiliateId };
      const open = await tx.loyaltyStanding.findFirst({ where: { ...who, toAt: null } });
      if (plan?.status !== 'ACTIVE' || !open)
        throw new LoyaltyError(409, 'The partner is not in this loyalty plan');
      const versions = readVersions(plan.versions);
      const version = versionAt(versions, now);
      if (!version) throw new LoyaltyError(409, 'The plan has no rules in force');
      const { rules } = version;
      const from = levelIndex(open.levelId, rules, versions);
      const to =
        input.levelId === undefined
          ? from
          : input.levelId === null
            ? -1
            : rules.levels.findIndex((l) => l.id === input.levelId);
      if (input.levelId && to < 0) throw new LoyaltyError(400, 'That level is not in the plan now');
      const toLevelId = rules.levels[to]?.id ?? null;
      await tx.loyaltyStanding.update({ where: { id: open.id }, data: { toAt: now } });
      await tx.loyaltyStanding.create({
        data: {
          ...who,
          brandId: plan.brandId,
          levelId: toLevelId,
          fromAt: now,
          createdAt: now,
          cause: 'STAFF',
          fixed: input.fixed,
          fixedUntil: input.fixed ? (input.until ?? null) : null,
          note: input.note,
          createdById: input.by,
        },
      });
      const bonus =
        input.payBonus && to > from
          ? await settleBonuses(tx, {
              plan,
              affiliateId: input.affiliateId,
              rules,
              period: `staff:${now.toISOString().slice(0, 10)}`,
              earnedAt: now,
              // The bonuses of reaching it; one paid each period comes when the period ends
              levels: bonusLevels(rules, from, to).filter(
                (i) => rules.levels[i]?.rewards.bonusWhen !== 'EACH_PERIOD',
              ),
              now,
            })
          : [];
      if (to !== from && plan.notify)
        await input.notify?.(tx, {
          kind: to > from ? 'UP' : 'DOWN',
          ...who,
          fromLevelId: open.levelId,
          toLevelId,
          bonusCents: Math.max(0, sum(bonus)),
          periodsLeft: null,
          key: `${plan.id}:staff:${now.getTime()}`,
          at: now,
        });
      return { fromLevelId: open.levelId, toLevelId, bonusCents: sum(bonus) };
    },
    { timeout: 30_000 },
  );
}

// ─── Where a partner stands ───────────────────────────────────────

/** A partner's level now, the rules in force and their results in the running period. */
export async function loyaltyStatus(db: Db, a: { affiliateId: string; at?: Date }) {
  const at = a.at ?? new Date();
  const open = await db.loyaltyStanding.findFirst({
    where: { affiliateId: a.affiliateId, toAt: null, plan: { status: 'ACTIVE' } },
    orderBy: { fromAt: 'desc' },
    include: { plan: { include: { levels: true, versions: { where: { status: 'APPROVED' } } } } },
  });
  if (!open) return null;
  const { plan } = open;
  const versions = readVersions(plan.versions);
  const version = versionAt(versions, at);
  if (!version) return null;
  const { rules } = version;
  const period = periodOf(at, rules.period);
  const [values, last, history] = await Promise.all([
    loyaltyValues(db, {
      brandId: plan.brandId,
      affiliateId: a.affiliateId,
      rules,
      from: windowStart(period, rules.window, rules.period),
      to: new Date(at.getTime() + 1),
    }),
    db.loyaltyDecision.findFirst({
      where: { planId: plan.id, affiliateId: a.affiliateId },
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
    }),
    db.loyaltyStanding.findMany({
      where: { planId: plan.id, affiliateId: a.affiliateId },
      orderBy: [{ fromAt: 'desc' }, { createdAt: 'desc' }],
      select: { levelId: true, fromAt: true },
      take: 50,
    }),
  ]);
  // Since when at this level: a fix, or a correction that kept it, does not start it again
  let since = open.fromAt;
  for (const s of history) {
    if (s.levelId !== open.levelId) break;
    since = s.fromAt;
  }
  const level = levelIndex(open.levelId, rules, versions);
  const missed = last && last.toLevelId === open.levelId && open.fromAt <= last.decidedAt ? last.missed : 0;
  const fixed = isFixed(open, at);
  return {
    plan,
    versions,
    rules,
    period,
    level,
    since,
    fixed,
    fixedUntil: open.fixedUntil,
    values,
    missed,
    /** What the running period's results would decide if it ended now */
    ifEndedNow: fixed
      ? { level, missed: 0, outcome: 'FIXED' as Outcome }
      : decideLevel(rules, { level, missed }, values),
    /** The next change of the rules staff have planned */
    nextVersion:
      versions.filter((v) => v.effectiveFrom > at).sort((x, y) => +x.effectiveFrom - +y.effectiveFrom)[0] ??
      null,
  };
}
