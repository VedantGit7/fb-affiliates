/**
 * P3 step 1 plan types (COM-14, COM-19, COM-20): CPL on sign-up with caps, CPC per day, the
 * high-water mark month by month, and formula plans. Edge cases at the caps and the peak.
 */
import { describe, expect, it } from 'vitest';
import type { PlanInput } from './calc';
import {
  calculateLead,
  capRoom,
  capsSchema,
  clickDay,
  formulaAmount,
  formulaKpis,
  formulaPlanSchema,
  highWaterMark,
  type LeadInput,
  readCaps,
  readFormula,
} from './plan-rules';

const plan = (p: Partial<PlanInput> = {}): PlanInput => ({
  id: 'plan',
  version: 1,
  name: 'Leads',
  type: 'CPL',
  cpaCents: null,
  revSharePercent: null,
  revShareScope: null,
  durationMonths: null,
  qualification: {},
  holdDays: null,
  carryNegative: false,
  cplCents: 500,
  ...p,
});

const lead = (l: Partial<LeadInput> = {}): LeadInput => ({
  occurredAt: new Date('2026-11-05T10:00:00Z'),
  traderCountry: 'GB',
  alreadyPaid: false,
  paidToday: 0,
  paidThisMonth: 0,
  ...l,
});

describe('caps', () => {
  it('needs a day cap no higher than the month cap; empty caps are no caps', () => {
    expect(readCaps({})).toBeNull();
    expect(capsSchema.safeParse({ perDay: 10, perMonth: 5 }).success).toBe(false);
    expect(capsSchema.safeParse({ perDay: 5, perMonth: 5 }).success).toBe(true);
    expect(readCaps(null)).toBeNull();
    expect(readCaps({ perDay: 'x' })).toBeNull();
  });
  it('leaves the smaller of the day and month room', () => {
    expect(capRoom(null, 100, 1000)).toBe(Number.POSITIVE_INFINITY);
    expect(capRoom({ perDay: 10 }, 7, 500)).toBe(3);
    expect(capRoom({ perDay: 10, perMonth: 50 }, 2, 48)).toBe(2);
    expect(capRoom({ perMonth: 50 }, 0, 60)).toBe(0);
  });
});

describe('CPL on sign-up', () => {
  it('pays the fixed amount once per trader', () => {
    const r = calculateLead(plan(), lead());
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ kind: 'CPL', amountCents: 500 });
    expect(calculateLead(plan(), lead({ alreadyPaid: true })).lines).toHaveLength(0);
  });
  it('pays nothing on plans of other types', () => {
    expect(calculateLead(plan({ type: 'CPA', cpaCents: 5000 }), lead()).lines).toHaveLength(0);
  });
  it('stops at the day and month caps, exactly at the limit', () => {
    const capped = plan({ caps: { perDay: 2, perMonth: 3 } });
    expect(calculateLead(capped, lead({ paidToday: 1, paidThisMonth: 1 })).lines).toHaveLength(1);
    const day = calculateLead(capped, lead({ paidToday: 2, paidThisMonth: 2 }));
    expect(day.lines).toHaveLength(0);
    expect(day.skipped[0]?.reason).toContain('cap');
    expect(calculateLead(capped, lead({ paidToday: 0, paidThisMonth: 3 })).lines).toHaveLength(0);
  });
  it('applies the country rules to the trader', () => {
    const uk = plan({ qualification: { allowCountries: ['GB'] } });
    expect(calculateLead(uk, lead()).lines).toHaveLength(1);
    expect(calculateLead(uk, lead({ traderCountry: 'US' })).lines).toHaveLength(0);
    expect(calculateLead(uk, lead({ traderCountry: null })).lines).toHaveLength(0);
    const notUs = plan({ qualification: { blockCountries: ['US'] } });
    expect(calculateLead(notUs, lead({ traderCountry: 'US' })).lines).toHaveLength(0);
  });
  it('pays nothing when the amount is 0', () => {
    expect(calculateLead(plan({ cplCents: 0 }), lead()).lines).toHaveLength(0);
  });
});

describe('CPC per day', () => {
  it('pays every click without caps', () => {
    expect(clickDay({ cpcCents: 3, caps: null, clicks: 120, paidEarlierThisMonth: 0 })).toEqual({
      units: 120,
      amountCents: 360,
      capped: false,
    });
  });
  it('stops at the day cap and at what is left of the month', () => {
    expect(
      clickDay({ cpcCents: 3, caps: { perDay: 100 }, clicks: 120, paidEarlierThisMonth: 0 }),
    ).toMatchObject({
      units: 100,
      capped: true,
    });
    expect(
      clickDay({ cpcCents: 3, caps: { perDay: 100, perMonth: 250 }, clicks: 120, paidEarlierThisMonth: 200 }),
    ).toMatchObject({ units: 50, amountCents: 150, capped: true });
    expect(
      clickDay({ cpcCents: 3, caps: { perMonth: 250 }, clicks: 5, paidEarlierThisMonth: 250 }),
    ).toMatchObject({
      units: 0,
      amountCents: 0,
    });
  });
});

describe('high-water mark', () => {
  it('holds back a loss and releases it once RevShare passes the peak', () => {
    const steps = highWaterMark([
      { key: '2026-08', netCents: 1000 },
      { key: '2026-09', netCents: -400 },
      { key: '2026-10', netCents: 300 },
      { key: '2026-11', netCents: 300 },
    ]);
    expect(steps.map((s) => s.peakCents)).toEqual([1000, 1000, 1000, 1200]);
    expect(steps.map((s) => s.adjustedTotalCents)).toEqual([0, 400, 100, 0]);
    expect(steps.map((s) => s.adjustmentCents)).toEqual([0, 400, -300, -100]);
    // What the partner keeps never drops: cumulative + adjusted total = the peak
    for (const s of steps) expect(s.cumulativeCents + s.adjustedTotalCents).toBe(s.peakCents);
  });
  it('makes good a loss in the first month from later RevShare', () => {
    const steps = highWaterMark([
      { key: '2026-10', netCents: -500 },
      { key: '2026-11', netCents: 800 },
    ]);
    expect(steps.map((s) => s.adjustmentCents)).toEqual([500, -500]);
    expect(steps.at(-1)?.peakCents).toBe(300);
  });
  it('changes nothing while RevShare only grows', () => {
    const steps = highWaterMark([
      { key: '2026-10', netCents: 100 },
      { key: '2026-11', netCents: 0 },
      { key: '2026-12', netCents: 50 },
    ]);
    expect(steps.every((s) => s.adjustmentCents === 0)).toBe(true);
  });
});

describe('formula plans', () => {
  it('reads a stored formula and its KPIs', () => {
    const f = { expression: '30% * netRevenueCents + 2500 * funded', period: 'MONTH' };
    expect(readFormula(f)).toMatchObject({ period: 'MONTH', allowNegative: false });
    expect(formulaKpis(f).sort()).toEqual(['funded', 'netRevenueCents']);
    expect(readFormula({ expression: '' })).toBeNull();
  });
  it('refuses commission KPIs and bad expressions', () => {
    expect(formulaPlanSchema.safeParse({ expression: '10% * earnedCents' }).success).toBe(false);
    expect(formulaPlanSchema.safeParse({ expression: '2 * (clicks' }).success).toBe(false);
    expect(formulaPlanSchema.safeParse({ expression: 'clicks', period: 'WEEK' }).success).toBe(false);
  });
  it('rounds cents half away from zero', () => {
    const f = formulaPlanSchema.parse({ expression: 'clicks / 2', allowNegative: true });
    expect(formulaAmount(f, { clicks: 5 })).toMatchObject({ amountCents: 3 });
    expect(formulaAmount(f, { clicks: -5 })).toMatchObject({ amountCents: -3 });
  });
  it('pays 0 for a negative result unless the plan allows it', () => {
    const f = formulaPlanSchema.parse({ expression: 'netRevenueCents - 1000' });
    expect(formulaAmount(f, { netRevenueCents: 400 })).toMatchObject({ amountCents: 0, value: -600 });
    expect(formulaAmount({ ...f, allowNegative: true }, { netRevenueCents: 400 })).toMatchObject({
      amountCents: -600,
    });
  });
  it('says which KPIs had no value', () => {
    const f = formulaPlanSchema.parse({ expression: '10% * netRevenueCents + funded' });
    const r = formulaAmount(f, { netRevenueCents: 10_000 });
    expect(r).toMatchObject({ amountCents: 1000, missing: ['funded'] });
  });
});
