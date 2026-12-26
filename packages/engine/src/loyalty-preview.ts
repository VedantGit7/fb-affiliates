/**
 * What a loyalty plan's rules would have done and cost over past periods (SPEC GAM-1), before
 * staff start or change it. Nothing is written. It runs the same decisions, rates and bonuses as
 * the real thing (decideLevel, planEvent, bonusLevels), as if the plan had started at the first of
 * the periods, with each new level counting from the moment a period ended.
 *
 * Costs are what partners would have earned on top, before later refunds and without the masters'
 * overrides on it.
 */
import type { PrismaClient } from '@fb/db';
import {
  bonusLevels,
  decideLevel,
  type LoyaltyRules,
  type LoyaltyValues,
  levelReached,
  loyaltyKpis,
  type Outcome,
  openLevel,
} from '@fb/shared/loyalty';
import { type EventRow, planEvent } from './apply';
import { kpiSources } from './kpis';
import {
  LoyaltyError,
  loyaltyValues,
  partnersWithResults,
  runningPlans,
  type TakesPart,
  takesPart,
  windowStart,
} from './loyalty';
import type { LoyaltyStay, LoyaltyTrack } from './loyalty-rules';
import { endedPeriods, type Period } from './tier-rules';

const EVENT_TYPES = ['SIGNUP', 'PURCHASE', 'RESET', 'CHALLENGE_PASSED', 'FUNDED', 'TRADER_PAYOUT'] as const;
export const PREVIEW_MAX_EVENTS = 20_000;
export const PREVIEW_MAX_PERIODS = 12;
const TOP_PARTNERS = 50;

export interface PreviewInput extends TakesPart {
  brandId: string;
  /** The plan being previewed, if saved: running plans before it take their partners first */
  planId?: string | null;
  priority: number;
  rules: LoyaltyRules;
  levelNames: Readonly<Record<string, string>>;
  periods: number;
  now?: Date;
  /** Only these partners */
  only?: string[];
}
export interface PreviewPeriod {
  key: string;
  /** The levels' extra rate on sales */
  rateCents: number;
  /** A level's commission plan instead of the usual one (may be less) */
  planCents: number;
  bonusCents: number;
  totalCents: number;
  /** Partners per level after the period (−1: none), as [level, partners] */
  levels: [number, number][];
  up: number;
  down: number;
}
export interface PreviewPartner {
  id: string;
  name: string;
  referralCode: string;
  costCents: number;
  path: { period: string; level: number; outcome: Outcome | 'START'; values: LoyaltyValues }[];
}
export interface LoyaltyPreview {
  periods: PreviewPeriod[];
  start: { level: number; partners: number }[];
  /** Bonuses paid when partners are placed */
  startBonusCents: number;
  totalCents: number;
  partners: number;
  /** Partners with results in these periods */
  active: number;
  top: PreviewPartner[];
  from: string;
  to: string;
}

const total = (lines: { amountCents: number }[]) => lines.reduce((s, l) => s + l.amountCents, 0);

export async function previewLoyalty(prisma: PrismaClient, input: PreviewInput): Promise<LoyaltyPreview> {
  const now = input.now ?? new Date();
  const { rules, brandId } = input;
  const back = Math.min(Math.max(input.periods, 1), PREVIEW_MAX_PERIODS);
  const periods = endedPeriods(now, rules.period, back).reverse();
  const first = periods[0] as Period;
  const end = (periods.at(-1) as Period).end;
  const before = endedPeriods(first.start, rules.period, 1)[0] as Period;

  const [people, running] = await Promise.all([
    prisma.affiliate.findMany({
      where: { brandId, status: 'ACTIVE', ...(input.only && { id: { in: input.only } }) },
      select: {
        id: true,
        partnerGroupId: true,
        country: true,
        referralCode: true,
        user: { select: { name: true } },
      },
      orderBy: { id: 'asc' },
    }),
    runningPlans(prisma, brandId, now),
  ]);
  const sooner = running.filter((p) => p.id !== input.planId && p.priority < input.priority);
  const partners = people.filter((a) => takesPart(input, a) && !sooner.some((p) => takesPart(p, a)));
  const busy = await partnersWithResults(
    prisma,
    brandId,
    windowStart(before, rules.window, rules.period),
    end,
    kpiSources(loyaltyKpis(rules)),
  );
  const active = partners.filter((p) => busy.has(p.id));

  const where = {
    brandId,
    status: 'PROCESSED' as const,
    OR: [{ reviewStatus: null }, { reviewStatus: 'APPROVED' as const }],
    type: { in: [...EVENT_TYPES] },
    occurredAt: { gte: first.start, lt: end },
  };
  const events = await prisma.platformEvent.count({
    where: { ...where, affiliateId: { in: active.map((a) => a.id) } },
  });
  if (events > PREVIEW_MAX_EVENTS)
    throw new LoyaltyError(
      400,
      `More than ${PREVIEW_MAX_EVENTS.toLocaleString('en')} sales and sign-ups in these periods: look at fewer periods`,
    );

  const totals = periods.map(() => ({
    rateCents: 0,
    planCents: 0,
    bonusCents: 0,
    levels: new Map<number, number>(),
    up: 0,
    down: 0,
  }));
  const start = new Map<number, number>();
  let startBonusCents = 0;
  const list: PreviewPartner[] = [];

  /** One partner from the first period to the last; `weight` partners went the same way. */
  const follow = async (who: (typeof partners)[number] | null, weight: number) => {
    const affiliateId = who?.id ?? '';
    const sales = who
      ? ((await prisma.platformEvent.findMany({
          where: { ...where, affiliateId },
          orderBy: [{ occurredAt: 'asc' }, { receivedAt: 'asc' }, { id: 'asc' }],
        })) as EventRow[])
      : [];
    const valuesOver = (p: Period) =>
      loyaltyValues(prisma, {
        brandId,
        affiliateId,
        rules,
        from: windowStart(p, rules.window, rules.period),
        to: p.end,
      });
    const paid = new Set<string>();
    const bonuses = (from: number, to: number) => {
      let cents = 0;
      for (const i of bonusLevels(rules, from, to)) {
        const l = rules.levels[i] as LoyaltyRules['levels'][number];
        if (l.rewards.bonusWhen === 'FIRST_TIME' && paid.has(l.id)) continue;
        paid.add(l.id);
        cents += l.rewards.bonusCents ?? 0;
      }
      return cents;
    };
    const placed = rules.placement === 'NONE' ? {} : await valuesOver(before);
    let level = Math.max(rules.placement === 'NONE' ? -1 : levelReached(rules, placed), openLevel(rules));
    let missed = 0;
    let cost = rules.placement === 'LEVELS_AND_BONUS' ? bonuses(-1, level) : 0;
    startBonusCents += cost * weight;
    start.set(level, (start.get(level) ?? 0) + weight);
    const path: PreviewPartner['path'] = [{ period: 'start', level, outcome: 'START', values: placed }];
    const stays: LoyaltyStay[] = [
      { levelId: rules.levels[level]?.id ?? null, fromAt: first.start, toAt: null },
    ];
    const track: LoyaltyTrack = {
      planId: input.planId ?? 'preview',
      planName: '',
      levelNames: input.levelNames,
      versions: [{ version: 1, effectiveFrom: new Date(0), rules }],
      stays,
    };
    for (const [n, period] of periods.entries()) {
      const t = totals[n] as (typeof totals)[number];
      const r = rules.levels[level]?.rewards;
      if (r && (r.revSharePercent || r.cpaCents || r.commissionPercent || r.planId))
        for (const ev of sales) {
          if (ev.occurredAt < period.start || ev.occurredAt >= period.end) continue;
          const recalc = { pending: new Map() };
          const { lines } = await planEvent(prisma, ev, { recalc, loyalty: [track] });
          const extra = total(lines.filter((l) => l.kind === 'LOYALTY'));
          // Another commission plan: the difference with the partner's usual one
          const usual = r.planId
            ? total((await planEvent(prisma, ev, { recalc, loyalty: [] })).lines)
            : total(lines) - extra;
          const plan = total(lines) - extra - usual;
          t.rateCents += extra;
          t.planCents += plan;
          cost += extra + plan;
        }
      const values = await valuesOver(period);
      const next = decideLevel(rules, { level, missed }, values);
      const bonus = bonuses(level, next.level);
      t.bonusCents += bonus * weight;
      cost += bonus;
      if (next.level > level) t.up += weight;
      if (next.level < level) t.down += weight;
      t.levels.set(next.level, (t.levels.get(next.level) ?? 0) + weight);
      if (next.level !== level) {
        (stays.at(-1) as LoyaltyStay).toAt = period.end;
        stays.push({ levelId: rules.levels[next.level]?.id ?? null, fromAt: period.end, toAt: null });
      }
      level = next.level;
      missed = next.missed;
      path.push({ period: period.key, level, outcome: next.outcome, values });
    }
    if (who)
      list.push({ id: who.id, name: who.user.name, referralCode: who.referralCode, costCents: cost, path });
  };

  for (const a of active) await follow(a, 1);
  // Partners without any results all go the same way
  if (partners.length > active.length) await follow(null, partners.length - active.length);

  const rows = totals.map((t, i) => ({
    key: (periods[i] as Period).key,
    rateCents: t.rateCents,
    planCents: t.planCents,
    bonusCents: t.bonusCents,
    totalCents: t.rateCents + t.planCents + t.bonusCents,
    levels: [...t.levels].sort((a, b) => a[0] - b[0]),
    up: t.up,
    down: t.down,
  }));
  const lastLevel = (p: PreviewPartner) => p.path.at(-1)?.level ?? -1;
  return {
    periods: rows,
    start: [...start].sort((a, b) => a[0] - b[0]).map(([level, n]) => ({ level, partners: n })),
    startBonusCents,
    totalCents: startBonusCents + rows.reduce((s, p) => s + p.totalCents, 0),
    partners: partners.length,
    active: active.length,
    top: list.sort((a, b) => b.costCents - a.costCents || lastLevel(b) - lastLevel(a)).slice(0, TOP_PARTNERS),
    from: first.start.toISOString(),
    to: end.toISOString(),
  };
}
