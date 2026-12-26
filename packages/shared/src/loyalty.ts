/**
 * Loyalty levels (SPEC GAM-1, PRT-15) as pure rules: what a plan's settings look like, and which
 * level a partner gets at the end of a period. The same code decides for real (the worker), in the
 * preview on past months and in the portal's progress, so the three cannot disagree.
 *
 * Everything in a plan is set by staff. The levels' names, colours and texts are kept apart from
 * the rules (loyalty_levels) and change at once; the rules are dated versions (LoyaltyRules), so
 * a change never touches what was already earned.
 */

export const LOYALTY_PERIODS = ['MONTH', 'QUARTER'] as const;
export type LoyaltyPeriod = (typeof LOYALTY_PERIODS)[number];
export const LOYALTY_OPS = ['gte', 'gt', 'lte', 'lt'] as const;
export type LoyaltyOp = (typeof LOYALTY_OPS)[number];
export const BONUS_TIMES = ['FIRST_TIME', 'EACH_TIME', 'EACH_PERIOD'] as const;
export type BonusTime = (typeof BONUS_TIMES)[number];
export const DOWN_MODES = ['RESULTS', 'ONE'] as const;
export const PLACEMENTS = ['NONE', 'LEVELS', 'LEVELS_AND_BONUS'] as const;
export const MAX_LOYALTY_LEVELS = 12;

export interface LoyaltyCondition {
  kpi: string;
  op: LoyaltyOp;
  /** In the KPI's own units: money in cents, rates 0–1 */
  value: number;
}
export interface LoyaltyConditions {
  match: 'ALL' | 'ANY';
  /** Empty: always met */
  rules: LoyaltyCondition[];
}
export interface LoyaltyRewards {
  /** Extra percentage points of the RevShare base, on every sale while at the level */
  revSharePercent: string | null;
  /** Extra amount where the plan pays a CPA */
  cpaCents: number | null;
  /** Extra on the partner's own commission of a sale, in percent of it */
  commissionPercent: string | null;
  bonusCents: number | null;
  bonusWhen: BonusTime;
  /** A commission plan instead of the partner's usual one while at the level */
  planId: string | null;
}
export interface LoyaltyLevelRules {
  /** loyalty_levels.id */
  id: string;
  enter: LoyaltyConditions;
  /** To stay; null: the same as to enter */
  keep: LoyaltyConditions | null;
  rewards: LoyaltyRewards;
}
export interface LoyaltyRules {
  period: LoyaltyPeriod;
  /** Results count over this many periods, the one that ends included */
  window: number;
  /** Periods below the conditions before a partner moves down */
  grace: number;
  /** Down to what the results reach, or one level at a time */
  down: (typeof DOWN_MODES)[number];
  /** At the start: from the results so far, with or without the levels' bonuses */
  placement: (typeof PLACEMENTS)[number];
  /** Moving up several levels at once pays the bonuses of the levels passed as well */
  passedBonuses: boolean;
  /** Days before a bonus can be paid; null: as for other commissions */
  bonusHoldDays: number | null;
  /** A level's commission plan also applies to traders the partner already had */
  planForExisting: boolean;
  /** … and replaces a plan given to the partner personally */
  planOverOwn: boolean;
  /** Lowest first */
  levels: LoyaltyLevelRules[];
}

export type Outcome = 'UP' | 'KEPT' | 'GRACE' | 'DOWN' | 'NONE' | 'FIXED';
export type LoyaltyValues = Readonly<Record<string, number | null | undefined>>;

export const ALWAYS: LoyaltyConditions = { match: 'ALL', rules: [] };
export const NO_REWARDS: LoyaltyRewards = {
  revSharePercent: null,
  cpaCents: null,
  commissionPercent: null,
  bonusCents: null,
  bonusWhen: 'FIRST_TIME',
  planId: null,
};

/** What a new plan starts from; staff change all of it. `ids` are the three levels' IDs. */
export const EXAMPLE_LEVELS = [
  { name: 'Bronze', colour: '#A9683A', icon: 'medal' },
  { name: 'Silver', colour: '#76818F', icon: 'award' },
  { name: 'Gold', colour: '#B8860B', icon: 'crown' },
] as const;
export function exampleRules(ids: readonly [string, string, string]): LoyaltyRules {
  const sales = (from: number, keep: number | null, rewards: Partial<LoyaltyRewards>, id: string) => ({
    id,
    enter: {
      match: 'ALL' as const,
      rules: from ? [{ kpi: 'purchases', op: 'gte' as const, value: from }] : [],
    },
    keep:
      keep == null
        ? null
        : { match: 'ALL' as const, rules: [{ kpi: 'purchases', op: 'gte' as const, value: keep }] },
    rewards: { ...NO_REWARDS, ...rewards },
  });
  return {
    period: 'MONTH',
    window: 1,
    grace: 1,
    down: 'RESULTS',
    placement: 'LEVELS',
    passedBonuses: true,
    bonusHoldDays: null,
    planForExisting: true,
    planOverOwn: false,
    levels: [
      sales(0, null, {}, ids[0]),
      sales(10, 8, { revSharePercent: '2', bonusCents: 10_000 }, ids[1]),
      sales(30, 25, { revSharePercent: '5', bonusCents: 50_000 }, ids[2]),
    ],
  };
}

export const LEVEL_ICONS = ['medal', 'award', 'crown', 'star', 'gem', 'trophy', 'shield', 'flame'] as const;
export type LevelIcon = (typeof LEVEL_ICONS)[number];

// ─── Conditions ───────────────────────────────────────────────────

function holds(op: LoyaltyOp, v: number, x: number): boolean {
  if (op === 'gte') return v >= x;
  if (op === 'gt') return v > x;
  if (op === 'lte') return v <= x;
  return v < x;
}

export const conditionMet = (c: LoyaltyCondition, values: LoyaltyValues): boolean => {
  const v = values[c.kpi];
  return v != null && holds(c.op, v, c.value);
};

export function conditionsMet(c: LoyaltyConditions, values: LoyaltyValues): boolean {
  if (!c.rules.length) return true;
  return c.match === 'ANY'
    ? c.rules.some((r) => conditionMet(r, values))
    : c.rules.every((r) => conditionMet(r, values));
}

/** Every KPI the rules use. */
export const loyaltyKpis = (rules: LoyaltyRules): string[] => [
  ...new Set(rules.levels.flatMap((l) => [...l.enter.rules, ...(l.keep?.rules ?? [])].map((r) => r.kpi))),
];

/** The highest level whose conditions to enter are met, or -1. */
export function levelReached(rules: LoyaltyRules, values: LoyaltyValues): number {
  for (let i = rules.levels.length - 1; i >= 0; i--)
    if (conditionsMet((rules.levels[i] as LoyaltyLevelRules).enter, values)) return i;
  return -1;
}

const stays = (rules: LoyaltyRules, i: number, values: LoyaltyValues): boolean => {
  const l = rules.levels[i] as LoyaltyLevelRules;
  return conditionsMet(l.keep ?? l.enter, values) || conditionsMet(l.enter, values);
};

/** The level everybody has from the first day: the highest of the lowest levels with no conditions. */
export function openLevel(rules: LoyaltyRules): number {
  let open = -1;
  for (const [i, l] of rules.levels.entries()) {
    if (l.enter.rules.length) break;
    open = i;
  }
  return open;
}

// ─── The decision at the end of a period ──────────────────────────

export interface LevelState {
  /** Index in the rules' levels, -1 for none */
  level: number;
  /** Periods in a row below the conditions to stay */
  missed: number;
}

/**
 * Up to the highest level the results reach. Otherwise the partner stays while the conditions to
 * stay are met, and for `grace` periods when they are not; then they move down.
 */
export function decideLevel(
  rules: LoyaltyRules,
  before: LevelState,
  values: LoyaltyValues,
): LevelState & { outcome: Outcome } {
  const reached = levelReached(rules, values);
  if (reached > before.level) return { level: reached, missed: 0, outcome: 'UP' };
  if (before.level < 0) return { level: -1, missed: 0, outcome: 'NONE' };
  if (stays(rules, before.level, values)) return { level: before.level, missed: 0, outcome: 'KEPT' };
  const missed = before.missed + 1;
  if (missed <= rules.grace) return { level: before.level, missed, outcome: 'GRACE' };
  let to = before.level - 1;
  if (rules.down === 'RESULTS') while (to > reached && !stays(rules, to, values)) to--;
  return { level: to, missed: 0, outcome: 'DOWN' };
}

/** The levels (indexes) whose bonus a decision pays, before "only the first time" is looked at. */
export function bonusLevels(rules: LoyaltyRules, from: number, to: number): number[] {
  const out: number[] = [];
  rules.levels.forEach((l, i) => {
    if (!l.rewards.bonusCents) return;
    if (l.rewards.bonusWhen === 'EACH_PERIOD') {
      if (i === to) out.push(i);
    } else if (to > from && (i === to || (rules.passedBonuses && i > from && i < to))) out.push(i);
  });
  return out;
}

// ─── Dated versions ───────────────────────────────────────────────

export interface LoyaltyVersion {
  version: number;
  effectiveFrom: Date;
  rules: LoyaltyRules;
}

/** The version in force at a moment: the latest date, and of two on one date the newer one. */
export function versionAt<T extends LoyaltyVersion>(versions: readonly T[], at: Date): T | null {
  let best: T | null = null;
  for (const v of versions) {
    if (v.effectiveFrom > at) continue;
    if (
      !best ||
      v.effectiveFrom > best.effectiveFrom ||
      (v.effectiveFrom.getTime() === best.effectiveFrom.getTime() && v.version > best.version)
    )
      best = v;
  }
  return best;
}

/**
 * Where a level is in some rules. A level staff took out counts as the next lower one that is
 * still there, looked up in the rules that last had it.
 */
export function levelIndex(
  levelId: string | null,
  rules: LoyaltyRules,
  versions: readonly LoyaltyVersion[],
): number {
  if (!levelId) return -1;
  const at = rules.levels.findIndex((l) => l.id === levelId);
  if (at >= 0) return at;
  const had = [...versions]
    .sort((a, b) => b.version - a.version)
    .find((v) => v.rules.levels.some((l) => l.id === levelId));
  if (!had) return -1;
  const before = had.rules.levels.slice(
    0,
    had.rules.levels.findIndex((l) => l.id === levelId),
  );
  for (const l of before.reverse()) {
    const i = rules.levels.findIndex((x) => x.id === l.id);
    if (i >= 0) return i;
  }
  return -1;
}

// ─── Progress (portal) ────────────────────────────────────────────

export interface ConditionProgress extends LoyaltyCondition {
  now: number | null;
  met: boolean;
}
export const progressOf = (c: LoyaltyConditions, values: LoyaltyValues): ConditionProgress[] =>
  c.rules.map((r) => ({ ...r, now: values[r.kpi] ?? null, met: conditionMet(r, values) }));

/** A name or text in a language; empty ones fall back to the English one. */
export function localText(text: string | null, translations: unknown, locale: string): string {
  const t =
    translations && typeof translations === 'object'
      ? (translations as Record<string, unknown>)[locale]
      : undefined;
  return typeof t === 'string' && t.trim() ? t : (text ?? '');
}
