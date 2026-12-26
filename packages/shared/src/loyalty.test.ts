import { describe, expect, it } from 'vitest';
import {
  bonusLevels,
  decideLevel,
  exampleRules,
  type LoyaltyRules,
  levelIndex,
  levelReached,
  localText,
  loyaltyKpis,
  openLevel,
  progressOf,
  versionAt,
} from './loyalty';

const rules = exampleRules(['b', 's', 'g']);
const sales = (n: number) => ({ purchases: n });
const at = (level: number, missed = 0) => ({ level, missed });

describe('the example plan', () => {
  it('has a level everybody starts on and two to reach', () => {
    expect(rules.levels.map((l) => l.id)).toEqual(['b', 's', 'g']);
    expect(openLevel(rules)).toBe(0);
    expect(loyaltyKpis(rules)).toEqual(['purchases']);
    expect([0, 9, 10, 29, 30].map((n) => levelReached(rules, sales(n)))).toEqual([0, 0, 1, 1, 2]);
  });
});

describe('the decision at the end of a period', () => {
  it('moves up to what the results reach, several levels at once', () => {
    expect(decideLevel(rules, at(0), sales(12))).toEqual({ level: 1, missed: 0, outcome: 'UP' });
    expect(decideLevel(rules, at(0), sales(40))).toEqual({ level: 2, missed: 0, outcome: 'UP' });
    expect(decideLevel(rules, at(-1), sales(0))).toEqual({ level: 0, missed: 0, outcome: 'UP' });
  });

  it('keeps the level on the lower conditions to stay', () => {
    expect(decideLevel(rules, at(1), sales(8))).toEqual({ level: 1, missed: 0, outcome: 'KEPT' });
    expect(decideLevel(rules, at(2, 1), sales(25))).toEqual({ level: 2, missed: 0, outcome: 'KEPT' });
  });

  it('gives the grace periods before moving down, and starts counting again after a good one', () => {
    expect(decideLevel(rules, at(1), sales(7))).toEqual({ level: 1, missed: 1, outcome: 'GRACE' });
    expect(decideLevel(rules, at(1, 1), sales(7))).toEqual({ level: 0, missed: 0, outcome: 'DOWN' });
    expect(decideLevel({ ...rules, grace: 0 }, at(1), sales(7)).outcome).toBe('DOWN');
    expect(decideLevel({ ...rules, grace: 3 }, at(1, 2), sales(7))).toEqual({
      level: 1,
      missed: 3,
      outcome: 'GRACE',
    });
  });

  it('moves down to what the results keep, or one level at a time', () => {
    const none = { ...rules, grace: 0 };
    // 9 sales do not reach Silver (10) but are enough to stay on it (8)
    expect(decideLevel(none, at(2), sales(9)).level).toBe(1);
    expect(decideLevel(none, at(2), sales(0)).level).toBe(0);
    expect(decideLevel({ ...none, down: 'ONE' }, at(2), sales(0)).level).toBe(1);
  });

  it('never takes a level away that has no conditions to stay', () => {
    const life: LoyaltyRules = {
      ...rules,
      grace: 0,
      levels: rules.levels.map((l) => ({ ...l, keep: { match: 'ALL', rules: [] } })),
    };
    expect(decideLevel(life, at(2), sales(0))).toEqual({ level: 2, missed: 0, outcome: 'KEPT' });
  });

  it('has no level at all below the first condition', () => {
    const two: LoyaltyRules = { ...rules, grace: 0, levels: rules.levels.slice(1) };
    expect(openLevel(two)).toBe(-1);
    expect(decideLevel(two, at(-1), sales(3))).toEqual({ level: -1, missed: 0, outcome: 'NONE' });
    expect(decideLevel(two, at(0), sales(3))).toEqual({ level: -1, missed: 0, outcome: 'DOWN' });
  });

  it('reads any or all conditions, and a KPI that cannot be worked out never counts as met', () => {
    const gold = (match: 'ALL' | 'ANY'): LoyaltyRules => ({
      ...rules,
      levels: [
        rules.levels[0] as LoyaltyRules['levels'][number],
        {
          ...(rules.levels[1] as LoyaltyRules['levels'][number]),
          enter: {
            match,
            rules: [
              { kpi: 'purchases', op: 'gte', value: 10 },
              { kpi: 'refundRate', op: 'lt', value: 0.05 },
            ],
          },
        },
      ],
    });
    expect(levelReached(gold('ALL'), { purchases: 10, refundRate: 0.05 })).toBe(0);
    expect(levelReached(gold('ALL'), { purchases: 10, refundRate: 0.04 })).toBe(1);
    expect(levelReached(gold('ANY'), { purchases: 10, refundRate: 0.5 })).toBe(1);
    expect(levelReached(gold('ALL'), { purchases: 10, refundRate: null })).toBe(0);
  });
});

describe('which levels pay a bonus', () => {
  const when = (
    bonusWhen: 'FIRST_TIME' | 'EACH_TIME' | 'EACH_PERIOD',
    passedBonuses = true,
  ): LoyaltyRules => ({
    ...rules,
    passedBonuses,
    levels: rules.levels.map((l) => ({ ...l, rewards: { ...l.rewards, bonusWhen } })),
  });
  it('pays the level reached and, if wanted, those passed on the way', () => {
    expect(bonusLevels(when('FIRST_TIME'), 0, 2)).toEqual([1, 2]);
    expect(bonusLevels(when('EACH_TIME', false), 0, 2)).toEqual([2]);
    // Bronze has no bonus; staying and moving down pay nothing
    expect(bonusLevels(when('FIRST_TIME'), -1, 0)).toEqual([]);
    expect(bonusLevels(when('EACH_TIME'), 2, 2)).toEqual([]);
    expect(bonusLevels(when('EACH_TIME'), 2, 1)).toEqual([]);
  });
  it('pays every period at the level the period ends on', () => {
    expect(bonusLevels(when('EACH_PERIOD'), 2, 2)).toEqual([2]);
    expect(bonusLevels(when('EACH_PERIOD'), 2, 1)).toEqual([1]);
    expect(bonusLevels(when('EACH_PERIOD'), 0, 2)).toEqual([2]);
  });
});

describe('dated versions', () => {
  const v = (version: number, day: string, r = rules) => ({
    version,
    effectiveFrom: new Date(`${day}T00:00:00Z`),
    rules: r,
  });
  it('uses the one in force, and the newer of two on one day', () => {
    const list = [v(1, '2026-11-01'), v(2, '2027-01-01'), v(3, '2027-01-01')];
    expect(versionAt(list, new Date('2026-10-31'))).toBeNull();
    expect(versionAt(list, new Date('2026-12-31T23:59:59Z'))?.version).toBe(1);
    expect(versionAt(list, new Date('2027-01-01'))?.version).toBe(3);
  });
  it('puts partners of a level that was taken out on the next lower one', () => {
    const without = { ...rules, levels: rules.levels.filter((l) => l.id !== 's') };
    const list = [v(1, '2026-11-01'), v(2, '2027-01-01', without)];
    expect(levelIndex('g', without, list)).toBe(1);
    expect(levelIndex('s', without, list)).toBe(0);
    expect(levelIndex('s', rules, list)).toBe(1);
    expect(levelIndex('gone', rules, list)).toBe(-1);
    expect(levelIndex(null, rules, list)).toBe(-1);
  });
});

describe('what partners read', () => {
  it('shows each condition with the results so far', () => {
    expect(progressOf((rules.levels[1] as LoyaltyRules['levels'][number]).enter, sales(4))).toEqual([
      { kpi: 'purchases', op: 'gte', value: 10, now: 4, met: false },
    ]);
  });
  it('falls back to English where a text has no translation', () => {
    expect(localText('Gold', { es: 'Oro' }, 'es')).toBe('Oro');
    expect(localText('Gold', { es: ' ' }, 'es')).toBe('Gold');
    expect(localText('Gold', null, 'es')).toBe('Gold');
    expect(localText(null, {}, 'en')).toBe('');
  });
});
