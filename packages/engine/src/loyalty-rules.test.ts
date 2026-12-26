import { exampleRules, type LoyaltyRewards, type LoyaltyRules, NO_REWARDS } from '@fb/shared/loyalty';
import { describe, expect, it } from 'vitest';
import { type AssignmentInput, type CommissionLine, pickAssignment } from './calc';
import {
  calculateLoyalty,
  type LoyaltyTrack,
  levelAssignments,
  loyaltyRulesSchema,
  rewardAt,
} from './loyalty-rules';

const day = (d: string) => new Date(`${d}T00:00:00Z`);
const base = exampleRules(['b', 's', 'g']);
const withRewards = (
  r: Partial<Record<'b' | 's' | 'g', Partial<LoyaltyRewards>>>,
  more: Partial<LoyaltyRules> = {},
): LoyaltyRules => ({
  ...base,
  ...more,
  levels: base.levels.map((l) => ({ ...l, rewards: { ...NO_REWARDS, ...r[l.id as 'b'] } })),
});
const track = (rules: LoyaltyRules, stays: LoyaltyTrack['stays'], later: LoyaltyTrack['versions'] = []) => ({
  planId: 'plan',
  planName: 'Partner Club',
  levelNames: { b: 'Bronze', s: 'Silver', g: 'Gold' },
  versions: [{ version: 1, effectiveFrom: day('2026-10-01'), rules }, ...later],
  stays,
});

describe('checking the rules', () => {
  const errors = (r: unknown) =>
    loyaltyRulesSchema.safeParse(r).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
  it('accepts the example', () => {
    expect(errors(base)).toEqual([]);
  });
  it('refuses a level without conditions above one that has some, and a level twice', () => {
    const [b, s, g] = base.levels as [
      LoyaltyRules['levels'][0],
      LoyaltyRules['levels'][0],
      LoyaltyRules['levels'][0],
    ];
    expect(errors({ ...base, levels: [b, s, { ...g, enter: b.enter }] })).toEqual([
      'levels.2.enter: needs a condition: the level below it has one',
    ]);
    expect(errors({ ...base, levels: [b, s, s] })).toEqual(['levels: a level is listed twice']);
    expect(errors({ ...base, levels: [] })).toHaveLength(1);
  });
  it('refuses percentages and amounts that make no sense', () => {
    for (const revSharePercent of ['0', '101', '2.345', 'x', '-1'])
      expect(errors(withRewards({ s: { revSharePercent } })), revSharePercent).toHaveLength(1);
    expect(errors(withRewards({ s: { bonusCents: 0 } }))).toHaveLength(1);
    expect(errors(withRewards({ s: { revSharePercent: '2.5', bonusCents: 1 } }))).toEqual([]);
  });
});

describe('the level’s reward at a moment', () => {
  const rules = withRewards({ s: { revSharePercent: '2' }, g: { revSharePercent: '5' } });
  const t = track(
    rules,
    [
      { levelId: 'b', fromAt: day('2026-10-01'), toAt: day('2026-11-01') },
      { levelId: 's', fromAt: day('2026-11-01'), toAt: null },
    ],
    [
      {
        version: 2,
        effectiveFrom: day('2026-12-01'),
        rules: withRewards({ s: { revSharePercent: '3' } }),
      },
    ],
  );
  it('follows the level and the rules in force', () => {
    const percent = (d: string) => rewardAt([t], day(d))?.rewards.revSharePercent;
    expect(rewardAt([t], day('2026-09-30'))).toBeNull();
    expect(percent('2026-10-31')).toBeNull();
    expect(percent('2026-11-01')).toBe('2');
    expect(percent('2026-12-01')).toBe('3');
  });
});

describe('what a level adds to a sale', () => {
  const reward = (r: Partial<LoyaltyRewards>) =>
    rewardAt(
      [track(withRewards({ s: r }), [{ levelId: 's', fromAt: day('2026-10-01'), toAt: null }])],
      day('2026-11-05'),
    );
  const line = (kind: CommissionLine['kind'], amountCents: number, baseCents = 50_000): CommissionLine => ({
    kind,
    amountCents,
    baseCents,
    rate: 0,
    calc: {},
  });
  it('adds the extra RevShare points, CPA and share of the commission in one line', () => {
    const out = calculateLoyalty(reward({ revSharePercent: '2', cpaCents: 1_000, commissionPercent: '10' }), [
      line('CPA', 5_000),
      line('REVSHARE', 10_000),
      line('BOOST', 700),
    ]);
    // 2% of 500.00 + 10.00 + 10% of 150.00 (a boost is not multiplied)
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatchObject({
      kind: 'LOYALTY',
      amountCents: 1_000 + 1_000 + 1_500,
      calc: { level: 'Silver', extraRevShareCents: 1_000, extraCpaCents: 1_000, extraCommissionCents: 1_500 },
    });
  });
  it('adds nothing when the plan paid nothing it applies to', () => {
    expect(calculateLoyalty(reward({ cpaCents: 1_000 }), [line('REVSHARE', 10_000)])).toMatchObject({
      lines: [],
      skipped: [{ kind: 'LOYALTY' }],
    });
    expect(calculateLoyalty(reward({ bonusCents: 5 }), [line('CPA', 1)])).toEqual({ lines: [], skipped: [] });
    expect(calculateLoyalty(null, [line('CPA', 1)]).lines).toEqual([]);
  });
});

describe('a level’s commission plan', () => {
  const rules = (more: Partial<LoyaltyRules> = {}) =>
    withRewards({ s: { planId: 'better' }, g: { planId: 'better' } }, more);
  const stays = [
    { levelId: 'b', fromAt: day('2026-10-01'), toAt: day('2026-11-01') },
    { levelId: 's', fromAt: day('2026-11-01'), toAt: day('2026-12-01') },
    { levelId: 'g', fromAt: day('2026-12-01'), toAt: null },
  ];
  const own: AssignmentInput = {
    id: 'own',
    planId: 'personal',
    campaignId: null,
    affiliateId: 'a1',
    partnerGroupId: null,
    country: null,
    effectiveFrom: day('2026-01-01'),
    effectiveTo: null,
    appliesToExisting: true,
    createdAt: day('2026-01-01'),
  };
  const everyone = { ...own, id: 'default', planId: 'standard', affiliateId: null };
  const pick = (list: AssignmentInput[], at: string, acquired = at) =>
    pickAssignment(
      list,
      { campaignId: 'c1', affiliateId: 'a1', partnerGroupId: null, country: null },
      day(at),
      day(acquired),
    )?.assignment.planId;

  it('counts as one plan through levels that share it', () => {
    const list = levelAssignments([track(rules(), stays)], 'a1');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ planId: 'better', effectiveFrom: day('2026-11-01'), effectiveTo: null });
  });
  it('replaces the usual plan, but not a campaign’s, and a personal one only if the plan says so', () => {
    const after = levelAssignments([track(rules(), stays)], 'a1');
    const over = levelAssignments([track(rules({ planOverOwn: true }), stays)], 'a1');
    expect(pick([everyone, ...after], '2026-10-15')).toBe('standard');
    expect(pick([everyone, ...after], '2026-11-15')).toBe('better');
    expect(pick([everyone, own, ...after], '2026-11-15')).toBe('personal');
    expect(pick([everyone, own, ...over], '2026-11-15')).toBe('better');
    expect(pick([{ ...own, campaignId: 'c1', affiliateId: null }, ...over], '2026-11-15')).toBe('personal');
  });
  it('leaves earlier traders on their deal when it is for new ones only', () => {
    const list = [everyone, ...levelAssignments([track(rules({ planForExisting: false }), stays)], 'a1')];
    expect(pick(list, '2026-12-15', '2026-10-20')).toBe('standard');
    expect(pick(list, '2026-12-15', '2026-11-20')).toBe('better');
  });
});
