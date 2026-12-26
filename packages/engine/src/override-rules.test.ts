import { describe, expect, it } from 'vitest';
import {
  carriesSale,
  MAX_OVERRIDE_LEVELS,
  overrideLine,
  overrideRate,
  overridesSchema,
  overridesText,
  readOverrides,
  signedPercentOf,
} from './override-rules';

const rules = (o: unknown) => overridesSchema.parse(o);
const src = (over: Partial<Parameters<typeof overrideLine>[2]> = {}) => ({
  kind: 'REVSHARE',
  amountCents: 3_000,
  baseCents: 20_000,
  revision: 0,
  carriesSale: true,
  ...over,
});

describe('override rules', () => {
  it('validates levels, the deeper rate and the basis', () => {
    expect(rules({ levels: ['10', '5'] })).toMatchObject({ basis: 'COMMISSION', levels: ['10', '5'] });
    expect(rules({ levels: [], deeper: 2 })).toMatchObject({ levels: [], deeper: '2' });
    expect(overridesSchema.safeParse({ levels: [] }).success).toBe(false);
    expect(overridesSchema.safeParse({ levels: ['0', null] }).success).toBe(false);
    expect(overridesSchema.safeParse({ levels: ['101'] }).success).toBe(false);
    expect(overridesSchema.safeParse({ levels: ['10'], basis: 'GROSS' }).success).toBe(false);
    expect(overridesSchema.safeParse({ levels: Array(MAX_OVERRIDE_LEVELS + 1).fill('1') }).success).toBe(
      false,
    );
    expect(overridesSchema.safeParse({ levels: ['10'], extra: 1 }).success).toBe(false);
    expect(readOverrides(null)).toBeNull();
    expect(readOverrides({ levels: 'x' })).toBeNull();
  });

  it('gives the rate of each level, the deeper rate below the list, and none above', () => {
    const o = rules({ levels: ['10', null, '3'], deeper: '1' });
    expect(overrideRate(o, 0)).toBeNull();
    expect(overrideRate(o, 1)).toBe('10');
    expect(overrideRate(o, 2)).toBeNull();
    expect(overrideRate(o, 3)).toBe('3');
    expect(overrideRate(o, 4)).toBe('1');
    expect(overrideRate(o, 250)).toBe('1');
    expect(overrideRate(rules({ levels: ['10'] }), 2)).toBeNull();
  });

  it('pays a share of each commission, either sign, rounded half away from zero', () => {
    const o = rules({ levels: ['10', '5'], deeper: '2.5' });
    expect(overrideLine(o, 1, src())).toMatchObject({ amountCents: 300, baseCents: 3_000, rate: 0.1 });
    expect(overrideLine(o, 2, src())?.amountCents).toBe(150);
    expect(overrideLine(o, 7, src({ amountCents: 1_001 }))?.amountCents).toBe(25);
    // A deduction or a correction down takes the override down too
    expect(overrideLine(o, 1, src({ kind: 'PAYOUT_DEDUCTION', amountCents: -1_005 }))?.amountCents).toBe(
      -101,
    );
    expect(overrideLine(o, 1, src({ amountCents: -450, revision: 1 }))?.amountCents).toBe(-45);
    expect(overrideLine(o, 1, src({ amountCents: 4 }))).toBeNull();
    expect(signedPercentOf(-5, '10')).toBe(-1);
  });

  it('pays a share of the sale once on the net-revenue basis', () => {
    const o = rules({ basis: 'NET_REVENUE', levels: ['2'] });
    expect(overrideLine(o, 1, src())).toMatchObject({ amountCents: 400, baseCents: 20_000 });
    // Not on a second line of the same sale, a correction, a bonus or a deduction
    expect(overrideLine(o, 1, src({ kind: 'CPA', carriesSale: false }))).toBeNull();
    expect(overrideLine(o, 1, src({ revision: 1 }))).toBeNull();
    expect(overrideLine(o, 1, src({ kind: 'MILESTONE', baseCents: null, carriesSale: false }))).toBeNull();
    expect(carriesSale('REVSHARE', ['CPA', 'REVSHARE'])).toBe(true);
    expect(carriesSale('CPA', ['CPA', 'REVSHARE'])).toBe(false);
    expect(carriesSale('CPA', ['CPA', 'BOOST'])).toBe(true);
    expect(carriesSale('BOOST', ['BOOST'])).toBe(false);
  });

  it('describes the rates', () => {
    expect(overridesText(rules({ levels: ['10', null, '3'], deeper: '1' }))).toBe(
      "L1 10%, L3 3%, L4+ 1% of subs' commission",
    );
    expect(overridesText(rules({ basis: 'NET_REVENUE', levels: ['2'] }))).toBe("L1 2% of subs' net revenue");
    expect(overridesText(null)).toBe('');
  });
});
