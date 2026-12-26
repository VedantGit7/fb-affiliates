import { describe, expect, it } from 'vitest';
import {
  type AssignmentInput,
  type AssignmentTarget,
  addMonths,
  calculate,
  matchProductRule,
  negativeWriteOff,
  type PlanInput,
  type ProductRuleInput,
  type PurchaseInput,
  percentOf,
  percentUnits,
  pickAssignment,
  proportion,
  qualificationFailure,
  readQualification,
  reversalTarget,
} from './calc';

const plan = (p: Partial<PlanInput> = {}): PlanInput => ({
  id: 'plan',
  version: 1,
  name: 'Test',
  type: 'REVSHARE',
  cpaCents: null,
  revSharePercent: '15',
  revShareScope: 'FIRST_PURCHASE',
  durationMonths: null,
  qualification: {},
  holdDays: null,
  carryNegative: false,
  ...p,
});

const T0 = new Date('2026-11-01T00:00:00Z');
const purchase = (p: Partial<PurchaseInput> = {}): PurchaseInput => ({
  type: 'PURCHASE',
  occurredAt: new Date('2026-11-05T00:00:00Z'),
  isFirstPurchase: true,
  netBaseCents: 29900,
  product: { id: 'p50k', type: 'CHALLENGE', accountSize: 50000 },
  traderCountry: 'GB',
  traderSince: T0,
  clickOrSignupAt: T0,
  firstPurchaseAt: new Date('2026-11-05T00:00:00Z'),
  alreadyPaid: { cpa: false, firstRevShare: false },
  ...p,
});

describe('money', () => {
  it('works out percentages exactly, rounding half up', () => {
    expect(percentUnits('15')).toBe(150000);
    expect(percentUnits('12.5')).toBe(125000);
    expect(percentUnits('0.0001')).toBe(1);
    expect(() => percentUnits('100.5')).toThrow(/over 100/);
    expect(() => percentUnits('abc')).toThrow(/not a percentage/);
    expect(percentOf(29900, '15')).toBe(4485);
    expect(percentOf(9999, '12.5')).toBe(1250); // 1249.875
    expect(percentOf(1, '50')).toBe(1); // 0.5 rounds up
    expect(percentOf(0, '15')).toBe(0);
    expect(percentOf(1_000_000_000, '33.3333')).toBe(333_333_000);
  });

  it('splits proportionally without drift', () => {
    expect(proportion(4485, 10000, 29900)).toBe(1500);
    expect(proportion(4485, 29900, 29900)).toBe(4485);
    expect(proportion(4485, 40000, 29900)).toBe(4485);
    expect(proportion(4485, 0, 29900)).toBe(0);
    // three partial refunds of a third end exactly at the full amount
    expect(reversalTarget(1000, 10000, 30000, true)).toBe(333);
    expect(reversalTarget(1000, 20000, 30000, true)).toBe(667);
    expect(reversalTarget(1000, 30000, 30000, true)).toBe(1000);
    expect(reversalTarget(1000, 0, 0, true)).toBe(1000);
    expect(reversalTarget(1000, 0, 30000, false)).toBe(0);
  });

  it('adds calendar months, clamping to the month end', () => {
    expect(addMonths(new Date('2026-01-31T10:00:00Z'), 1).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addMonths(new Date('2026-11-15T00:00:00Z'), 3).toISOString()).toBe('2027-02-15T00:00:00.000Z');
  });
});

describe('plan types (COM-1, COM-2)', () => {
  it('RevShare on the first purchase only', () => {
    const r = calculate(plan(), [], purchase());
    expect(r.lines).toEqual([
      expect.objectContaining({ kind: 'REVSHARE', amountCents: 4485, baseCents: 29900, rate: 15 }),
    ]);
    expect(calculate(plan(), [], purchase({ isFirstPurchase: false })).lines).toEqual([]);
    expect(
      calculate(plan(), [], purchase({ alreadyPaid: { cpa: false, firstRevShare: true } })).lines,
    ).toEqual([]);
  });

  it('RevShare on all purchases, resets included, within the duration', () => {
    const p = plan({ revShareScope: 'ALL_PURCHASES', durationMonths: 3 });
    expect(calculate(p, [], purchase({ type: 'RESET', isFirstPurchase: false })).lines).toHaveLength(1);
    const late = calculate(
      p,
      [],
      purchase({ isFirstPurchase: false, occurredAt: new Date('2027-02-01T00:00:00Z') }),
    );
    expect(late.lines).toEqual([]);
    expect(late.skipped[0].reason).toMatch(/RevShare ended 2027-02-01/);
  });

  it('CPA once per trader, on the first purchase', () => {
    const p = plan({ type: 'CPA', cpaCents: 5000, revSharePercent: null, revShareScope: null });
    expect(calculate(p, [], purchase()).lines).toEqual([
      expect.objectContaining({ kind: 'CPA', amountCents: 5000, rate: 0 }),
    ]);
    expect(calculate(p, [], purchase({ isFirstPurchase: false })).lines).toEqual([]);
    expect(calculate(p, [], purchase({ type: 'RESET' })).lines).toEqual([]);
    expect(
      calculate(p, [], purchase({ alreadyPaid: { cpa: true, firstRevShare: false } })).skipped[0].reason,
    ).toMatch(/already paid/);
  });

  it('Hybrid pays both', () => {
    const p = plan({ type: 'HYBRID', cpaCents: 2000, revSharePercent: '10', revShareScope: 'ALL_PURCHASES' });
    expect(calculate(p, [], purchase()).lines.map((l) => [l.kind, l.amountCents])).toEqual([
      ['CPA', 2000],
      ['REVSHARE', 2990],
    ]);
    expect(calculate(p, [], purchase({ isFirstPurchase: false })).lines.map((l) => l.kind)).toEqual([
      'REVSHARE',
    ]);
  });
});

describe('per-product rules (COM-3)', () => {
  const rules: ProductRuleInput[] = [
    {
      id: 'type',
      productType: 'CHALLENGE',
      productId: null,
      accountSize: null,
      cpaCents: 3000,
      revSharePercent: '12',
      excluded: false,
    },
    {
      id: 'size',
      productType: 'CHALLENGE',
      productId: null,
      accountSize: 100000,
      cpaCents: 8000,
      revSharePercent: null,
      excluded: false,
    },
    {
      id: 'prod',
      productType: null,
      productId: 'p200k',
      accountSize: null,
      cpaCents: 15000,
      revSharePercent: '20',
      excluded: false,
    },
    {
      id: 'addon',
      productType: 'ADDON',
      productId: null,
      accountSize: null,
      cpaCents: null,
      revSharePercent: null,
      excluded: true,
    },
  ];
  it('picks the most specific rule', () => {
    expect(matchProductRule(rules, { id: 'p200k', type: 'CHALLENGE', accountSize: 200000 })?.id).toBe('prod');
    expect(matchProductRule(rules, { id: 'p100k', type: 'CHALLENGE', accountSize: 100000 })?.id).toBe('size');
    expect(matchProductRule(rules, { id: 'p10k', type: 'CHALLENGE', accountSize: 10000 })?.id).toBe('type');
    expect(matchProductRule(rules, { id: 'r', type: 'RESET', accountSize: null })).toBeNull();
    expect(matchProductRule(rules, null)).toBeNull();
  });
  it('uses the rule amounts, falling back to the plan', () => {
    const p = plan({
      type: 'HYBRID',
      cpaCents: 1000,
      revSharePercent: '15',
      revShareScope: 'FIRST_PURCHASE',
    });
    const big = calculate(
      p,
      rules,
      purchase({ product: { id: 'p100k', type: 'CHALLENGE', accountSize: 100000 } }),
    );
    expect(big.lines.map((l) => [l.kind, l.amountCents, l.calc.rule])).toEqual([
      ['CPA', 8000, 'size'],
      ['REVSHARE', 4485, 'size'], // the size rule sets no percentage: the plan's 15%
    ]);
    const addon = calculate(p, rules, purchase({ product: { id: 'x', type: 'ADDON', accountSize: null } }));
    expect(addon.lines).toEqual([]);
    expect(addon.skipped[0].reason).toBe('product excluded by the plan');
  });
});

describe('qualification (COM-4)', () => {
  const base = {
    traderCountry: 'GB',
    product: { id: 'p1', type: 'CHALLENGE' as const, accountSize: 10000 },
    netBaseCents: 9900,
    clickOrSignupAt: T0,
    firstPurchaseAt: new Date('2026-11-20T00:00:00Z'),
  };
  it('checks each rule', () => {
    expect(qualificationFailure({}, base)).toBeNull();
    expect(qualificationFailure({ minPurchaseCents: 10000 }, base)).toMatch(/under the minimum/);
    expect(qualificationFailure({ allowCountries: ['US'] }, base)).toMatch(/GB is not allowed/);
    expect(qualificationFailure({ allowCountries: ['US'] }, { ...base, traderCountry: null })).toMatch(
      /unknown/,
    );
    expect(qualificationFailure({ blockCountries: ['GB'] }, base)).toMatch(/blocked/);
    expect(qualificationFailure({ includeProductTypes: ['RESET'] }, base)).toMatch(/not included/);
    expect(qualificationFailure({ includeProductIds: ['p2'] }, base)).toMatch(/not included/);
    expect(qualificationFailure({ excludeProductIds: ['p1'] }, base)).toMatch(/excluded/);
    expect(qualificationFailure({ maxDaysClickToPurchase: 30 }, base)).toBeNull();
    expect(qualificationFailure({ maxDaysClickToPurchase: 7 }, base)).toMatch(/19 days after/);
  });
  it('reads stored rules, normalising countries, and ignores unreadable ones', () => {
    expect(readQualification({ allowCountries: ['gb'] }).rules.allowCountries).toEqual(['GB']);
    expect(readQualification({ nope: 1 })).toMatchObject({ rules: {}, warning: expect.any(String) });
    expect(calculate(plan({ qualification: { blockCountries: ['GB'] } }), [], purchase()).lines).toEqual([]);
  });
});

describe('plan assignment (COM-5, COM-6)', () => {
  const a = (p: Partial<AssignmentInput> & { id: string }): AssignmentInput => ({
    planId: `plan-${p.id}`,
    campaignId: null,
    affiliateId: null,
    partnerGroupId: null,
    country: null,
    effectiveFrom: new Date('2026-01-01T00:00:00Z'),
    effectiveTo: null,
    appliesToExisting: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...p,
  });
  const target: AssignmentTarget = {
    campaignId: 'camp',
    affiliateId: 'aff',
    partnerGroupId: 'grp',
    country: 'de',
  };
  const at = new Date('2026-11-05T00:00:00Z');

  it('takes the most specific level', () => {
    const all = [
      a({ id: 'default' }),
      a({ id: 'country', country: 'DE' }),
      a({ id: 'group', partnerGroupId: 'grp' }),
      a({ id: 'aff', affiliateId: 'aff' }),
      a({ id: 'camp', campaignId: 'camp' }),
      a({ id: 'other', affiliateId: 'someone-else' }),
    ];
    const pick = (list: AssignmentInput[], t = target) => pickAssignment(list, t, at, at)?.assignment.id;
    expect(pick(all)).toBe('camp');
    expect(pick(all.slice(0, 4))).toBe('aff');
    expect(pick(all.slice(0, 3))).toBe('group');
    expect(pick(all.slice(0, 2))).toBe('country');
    expect(pick([all[0], all[5]])).toBe('default');
    expect(pick([all[4], all[0]], { ...target, campaignId: null })).toBe('default');
    expect(pickAssignment([], target, at, at)).toBeNull();
  });

  it('puts a region between the country and the programme default (SET-3)', () => {
    const def = a({ id: 'default' });
    const region = a({ id: 'region', regionId: 'latam' });
    const country = a({ id: 'country', country: 'DE' });
    const other = a({ id: 'other-region', regionId: 'emea' });
    const t: AssignmentTarget = { ...target, campaignId: null, partnerGroupId: null, regionId: 'latam' };
    const pick = (list: AssignmentInput[], tt: AssignmentTarget = t) =>
      pickAssignment(list, tt, at, at)?.assignment.id;
    expect(pick([def, region])).toBe('region');
    expect(pick([def, region, country])).toBe('country');
    expect(pick([def, other])).toBe('default');
    // A partner whose country is in no region gets the default
    expect(pick([def, region], { ...t, regionId: null })).toBe('default');
    // A group plan still wins over the region
    expect(
      pick([def, region, a({ id: 'group', partnerGroupId: 'grp' })], { ...t, partnerGroupId: 'grp' }),
    ).toBe('group');
    expect(pickAssignment([region], t, at, at)?.level).toBe('region');
  });

  it('follows effective dates and keeps the deal a trader came in on', () => {
    const old = a({ id: 'old', affiliateId: 'aff', effectiveTo: new Date('2026-10-01T00:00:00Z') });
    const next = a({ id: 'new', affiliateId: 'aff', effectiveFrom: new Date('2026-10-01T00:00:00Z') });
    const acquiredBefore = new Date('2026-09-01T00:00:00Z');
    const acquiredAfter = new Date('2026-10-15T00:00:00Z');
    expect(pickAssignment([old, next], target, at, acquiredAfter)?.assignment.id).toBe('new');
    expect(pickAssignment([old, next], target, at, acquiredBefore)?.assignment.id).toBe('old');
    const retro = { ...next, appliesToExisting: true };
    expect(pickAssignment([old, retro], target, at, acquiredBefore)?.assignment.id).toBe('new');
    // an event before the new plan started uses the old one
    expect(
      pickAssignment([old, next], target, new Date('2026-09-15T00:00:00Z'), acquiredBefore)?.assignment.id,
    ).toBe('old');
    // no affiliate plan when the trader came: the next level (the default) applies
    const def = a({ id: 'default' });
    expect(pickAssignment([next, def], target, at, acquiredBefore)?.assignment.id).toBe('default');
  });
});

describe('carry negative (COM-12)', () => {
  it('writes off a negative balance only when the plan does not carry it', () => {
    expect(negativeWriteOff(-2500, false)).toBe(2500);
    expect(negativeWriteOff(-2500, true)).toBe(0);
    expect(negativeWriteOff(1000, false)).toBe(0);
  });
});
