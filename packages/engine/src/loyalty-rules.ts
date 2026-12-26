/**
 * Loyalty rewards (SPEC GAM-1) as rules without the database: checking a plan's rules, which
 * reward a partner has at a moment (LoyaltyTrack), and what a level adds to a sale. The decision
 * at the end of a period is in @fb/shared/loyalty, shared with the portal.
 */
import { KPI_KEY_PATTERN } from '@fb/shared/kpi';
import {
  BONUS_TIMES,
  DOWN_MODES,
  LOYALTY_OPS,
  LOYALTY_PERIODS,
  type LoyaltyRewards,
  type LoyaltyRules,
  type LoyaltyVersion,
  levelIndex,
  MAX_LOYALTY_LEVELS,
  PLACEMENTS,
  versionAt,
} from '@fb/shared/loyalty';
import { z } from 'zod';
import { type AssignmentInput, type Calculation, type CommissionLine, percentOf } from './calc';

const PERCENT = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) > 0 && Number(v) <= 100, {
    message: 'a percentage above 0 and up to 100, with at most two decimals',
  });
const CENTS = z.number().int().min(1).max(100_000_000);

export const loyaltyConditionsSchema = z
  .object({
    match: z.enum(['ALL', 'ANY']).default('ALL'),
    rules: z
      .array(
        z
          .object({
            kpi: z.string().regex(KPI_KEY_PATTERN, 'not a KPI key'),
            op: z.enum(LOYALTY_OPS),
            value: z.number().finite(),
          })
          .strict(),
      )
      .max(10),
  })
  .strict();

export const loyaltyRewardsSchema = z
  .object({
    revSharePercent: PERCENT.nullable().default(null),
    cpaCents: CENTS.nullable().default(null),
    commissionPercent: PERCENT.nullable().default(null),
    bonusCents: CENTS.nullable().default(null),
    bonusWhen: z.enum(BONUS_TIMES).default('FIRST_TIME'),
    planId: z.string().min(1).max(60).nullable().default(null),
  })
  .strict();

export const loyaltyRulesSchema = z
  .object({
    period: z.enum(LOYALTY_PERIODS),
    window: z.number().int().min(1).max(12),
    grace: z.number().int().min(0).max(12),
    down: z.enum(DOWN_MODES),
    placement: z.enum(PLACEMENTS),
    passedBonuses: z.boolean(),
    bonusHoldDays: z.number().int().min(0).max(365).nullable(),
    planForExisting: z.boolean(),
    planOverOwn: z.boolean(),
    levels: z
      .array(
        z
          .object({
            id: z.string().min(1).max(60),
            enter: loyaltyConditionsSchema,
            keep: loyaltyConditionsSchema.nullable(),
            rewards: loyaltyRewardsSchema,
          })
          .strict(),
      )
      .min(1)
      .max(MAX_LOYALTY_LEVELS),
  })
  .strict()
  .superRefine((r, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    const ids = r.levels.map((l) => l.id);
    if (new Set(ids).size !== ids.length) issue(['levels'], 'a level is listed twice');
    r.levels.forEach((l, i) => {
      // Every level above one without conditions would be reached by everybody
      if (i > 0 && !l.enter.rules.length && (r.levels[i - 1]?.enter.rules.length ?? 0) > 0)
        issue(['levels', i, 'enter'], 'needs a condition: the level below it has one');
    });
  }) satisfies z.ZodType<LoyaltyRules, unknown>;

export function readLoyaltyRules(value: unknown): LoyaltyRules | null {
  const r = loyaltyRulesSchema.safeParse(value);
  return r.success ? r.data : null;
}

// ─── A partner's levels over time ─────────────────────────────────

export interface LoyaltyStay {
  levelId: string | null;
  fromAt: Date;
  toAt: Date | null;
}
/** One plan a partner is or was in: its versions and the partner's levels under it. */
export interface LoyaltyTrack {
  planId: string;
  planName: string;
  levelNames: Readonly<Record<string, string>>;
  versions: readonly LoyaltyVersion[];
  stays: readonly LoyaltyStay[];
}

export interface LoyaltyReward {
  planId: string;
  planName: string;
  levelId: string;
  levelName: string;
  rewards: LoyaltyRewards;
  rules: LoyaltyRules;
}

/** The level, with its rewards under the rules of that moment, or null. */
export function rewardAt(tracks: readonly LoyaltyTrack[], at: Date): LoyaltyReward | null {
  for (const t of tracks) {
    // The last one listed wins where two touch (a level changed twice in one moment)
    const stay = t.stays.filter((s) => s.fromAt <= at && (!s.toAt || at < s.toAt)).at(-1);
    if (!stay) continue;
    const v = versionAt(t.versions, at);
    if (!v) continue;
    const level = v.rules.levels[levelIndex(stay.levelId, v.rules, t.versions)];
    if (!level) continue;
    return {
      planId: t.planId,
      planName: t.planName,
      levelId: level.id,
      levelName: t.levelNames[level.id] ?? '',
      rewards: level.rewards,
      rules: v.rules,
    };
  }
  return null;
}

/**
 * The commission plans the partner's levels give, as plan assignments: from when to when. A
 * partner who keeps the same plan through two levels, or a change of rules, has it since the
 * first of them (it matters for "new traders only").
 */
export function levelAssignments(tracks: readonly LoyaltyTrack[], affiliateId: string): AssignmentInput[] {
  const out: AssignmentInput[] = [];
  for (const t of tracks) {
    const changes = t.versions.map((v) => v.effectiveFrom);
    for (const s of t.stays) {
      const cuts = [
        s.fromAt,
        ...changes.filter((c) => c > s.fromAt && (!s.toAt || c < s.toAt)).sort((a, b) => +a - +b),
      ];
      cuts.forEach((from, i) => {
        const to = cuts[i + 1] ?? s.toAt;
        if (to && to <= from) return;
        const r = rewardAt([{ ...t, stays: [s] }], from);
        if (!r?.rewards.planId) return;
        const last = out.at(-1);
        if (
          last &&
          last.planId === r.rewards.planId &&
          last.effectiveTo?.getTime() === from.getTime() &&
          last.appliesToExisting === r.rules.planForExisting &&
          last.loyalty === (r.rules.planOverOwn ? 'OVER_OWN' : 'AFTER_OWN')
        ) {
          last.effectiveTo = to;
          return;
        }
        out.push({
          id: `loyalty:${t.planId}:${from.getTime()}`,
          planId: r.rewards.planId,
          campaignId: null,
          affiliateId,
          partnerGroupId: null,
          country: null,
          regionId: null,
          effectiveFrom: from,
          effectiveTo: to,
          appliesToExisting: r.rules.planForExisting,
          createdAt: from,
          loyalty: r.rules.planOverOwn ? 'OVER_OWN' : 'AFTER_OWN',
        });
      });
    }
  }
  return out;
}

// ─── The extra rate on a sale ─────────────────────────────────────

const PERCENT_OF_COMMISSION = ['CPA', 'REVSHARE', 'CPL'];

/**
 * What the partner's level adds to what the plan paid for a sale or sign-up: extra RevShare
 * points on the RevShare line's base, an extra amount where the plan paid a CPA, and a percentage
 * of the commission itself. Nothing when the plan paid nothing.
 */
export function calculateLoyalty(
  reward: LoyaltyReward | null,
  lines: readonly CommissionLine[],
): Calculation {
  if (!reward) return { lines: [], skipped: [] };
  const { revSharePercent, cpaCents, commissionPercent } = reward.rewards;
  if (revSharePercent == null && cpaCents == null && commissionPercent == null)
    return { lines: [], skipped: [] };
  const revshare = lines.find((l) => l.kind === 'REVSHARE');
  const cpa = lines.find((l) => l.kind === 'CPA');
  const own = lines.filter((l) => PERCENT_OF_COMMISSION.includes(l.kind) && l.amountCents > 0);
  const extraRevShare =
    revSharePercent != null && revshare ? percentOf(revshare.baseCents, revSharePercent) : 0;
  const extraCpa = cpaCents != null && cpa ? cpaCents : 0;
  const ownCents = own.reduce((s, l) => s + l.amountCents, 0);
  const extraPercent = commissionPercent != null ? percentOf(ownCents, commissionPercent) : 0;
  const total = extraRevShare + extraCpa + extraPercent;
  if (total <= 0)
    return {
      lines: [],
      skipped: [{ kind: 'LOYALTY', reason: 'the plan paid nothing the level adds to' }],
    };
  return {
    lines: [
      {
        kind: 'LOYALTY',
        amountCents: total,
        baseCents: revshare?.baseCents ?? cpa?.baseCents ?? own[0]?.baseCents ?? 0,
        rate: 0,
        calc: {
          loyaltyPlan: reward.planName,
          level: reward.levelName,
          ...(extraRevShare > 0 && { extraPercent: revSharePercent, extraRevShareCents: extraRevShare }),
          ...(extraCpa > 0 && { extraCpaCents: extraCpa }),
          ...(extraPercent > 0 && {
            commissionPercent,
            ofCommissionCents: ownCents,
            extraCommissionCents: extraPercent,
          }),
        },
      },
    ],
    skipped: [],
  };
}
