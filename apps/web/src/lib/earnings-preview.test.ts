import { conditionFailure, qualificationFailure } from '@fb/engine';
import { describe, expect, it } from 'vitest';
import { earningReason } from './earnings-preview';

const at = new Date('2026-12-01T00:00:00Z');
const sale = {
  traderCountry: 'GB',
  product: { id: 'p1', type: 'CHALLENGE', steps: 2, accountSize: 10_000 },
  netBaseCents: 5_000,
  clickOrSignupAt: at,
  firstPurchaseAt: at,
} as unknown as Parameters<typeof qualificationFailure>[1];
const says = (reason: string | null) => {
  expect(reason, 'the engine refuses it').not.toBeNull();
  return earningReason([{ kind: 'ALL', reason: reason as string }]);
};

describe('why a sale pays nothing, in the partner’s words', () => {
  it('knows every condition of a plan', () => {
    expect(says(qualificationFailure({ minPurchaseCents: 9_000 }, sale))).toMatch(/below the minimum/);
    expect(says(qualificationFailure({ allowCountries: ['DE'] }, sale))).toMatch(/from this country/);
    expect(says(qualificationFailure({ allowCountries: ['DE'] }, { ...sale, traderCountry: null }))).toMatch(
      /from this country/,
    );
    expect(says(qualificationFailure({ blockCountries: ['GB'] }, sale))).toMatch(/from this country/);
    expect(says(qualificationFailure({ includeProductIds: ['x'] }, sale))).toMatch(/this challenge/);
    expect(says(qualificationFailure({ excludeProductIds: ['p1'] }, sale))).toMatch(/this challenge/);
    expect(
      says(
        qualificationFailure(
          { maxDaysClickToPurchase: 3 },
          { ...sale, firstPurchaseAt: new Date('2026-12-09T00:00:00Z') },
        ),
      ),
    ).toMatch(/too long after the click/);
  });

  it('knows a target that is not reached, whatever the target is called', () => {
    const rule = { kpi: 'firstPurchases', op: 'gte' as const, value: 10, days: 30 };
    for (const match of ['ALL', 'ANY'] as const)
      expect(
        says(
          conditionFailure({ conditions: [{ appliesTo: [], match, rules: [rule] }] }, null, {
            firstPurchases: 2,
          }),
        ),
      ).toMatch(/not reached a target/);
    expect(
      says(conditionFailure({ conditions: [{ appliesTo: [], match: 'ALL', rules: [rule] }] }, null, {})),
    ).toMatch(/check by your manager/);
  });

  it('never repeats the engine’s own words', () => {
    for (const reason of ['not the first purchase', 'product excluded by the plan', 'something new 123'])
      expect(says(reason)).not.toContain(reason);
    expect(earningReason([])).toMatch(/pays nothing/);
  });
});
