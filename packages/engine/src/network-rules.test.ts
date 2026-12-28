import { describe, expect, it } from 'vitest';
import {
  binaryPair,
  binaryPeriodByKey,
  binarySchema,
  binaryText,
  endedBinaryPeriods,
  readBinary,
  splitPercentSchema,
  splitShare,
  weekOf,
} from './network-rules';
import { cappedShare, chosenShare } from './splits';

const rules = (o: Record<string, unknown> = {}) => binarySchema.parse({ percent: '10', ...o });

describe('the share a master chooses for a sub (MT-4)', () => {
  it('takes the sub’s own share, else their group’s, else the one for all', () => {
    expect(chosenShare({ own: '5', group: '15', all: '10' })).toEqual({ percent: '5', from: 'OWN' });
    expect(chosenShare({ own: '0', group: '15', all: '10' })).toEqual({ percent: '0', from: 'OWN' });
    expect(chosenShare({ own: null, group: '15', all: '10' })).toEqual({ percent: '15', from: 'GROUP' });
    expect(chosenShare({ own: null, group: null, all: '10' })).toEqual({ percent: '10', from: 'ALL' });
    expect(chosenShare({ own: null, group: null, all: null })).toEqual({ percent: null, from: 'NONE' });
  });

  it('caps it at the highest share; 0 or nothing is no split', () => {
    expect(cappedShare('25', '20')).toBe('20');
    expect(cappedShare('12.5', '20')).toBe('12.5');
    expect(cappedShare('20', '20')).toBe('20');
    expect(cappedShare('0', '20')).toBeNull();
    expect(cappedShare(null, '20')).toBeNull();
    expect(cappedShare('5', '0')).toBeNull();
  });
});

describe('split commission (MT-4)', () => {
  it('shares either sign, rounded once', () => {
    expect(splitShare(10_000, '30')).toBe(3000);
    expect(splitShare(-1001, '30')).toBe(-300);
    expect(splitShare(333, '12.5')).toBe(42);
    expect(splitShare(0, '50')).toBe(0);
  });
  it('takes a share above 0 and below 100', () => {
    expect(splitPercentSchema.safeParse('0').success).toBe(false);
    expect(splitPercentSchema.safeParse('100').success).toBe(false);
    expect(splitPercentSchema.safeParse('99.9999').success).toBe(true);
    expect(splitPercentSchema.safeParse('x').success).toBe(false);
  });
});

describe('binary bonus (BEY-12)', () => {
  it('pays on the weaker leg and carries the rest', () => {
    const r = binaryPair(rules(), { leftCents: 50_000, rightCents: 20_000, carryInLeft: 0, carryInRight: 0 });
    expect(r).toMatchObject({
      pairedCents: 20_000,
      bonusCents: 2000,
      carryOutLeft: 30_000,
      carryOutRight: 0,
    });
  });

  it('adds what was carried in', () => {
    const r = binaryPair(rules(), { leftCents: 0, rightCents: 40_000, carryInLeft: 30_000, carryInRight: 0 });
    expect(r).toMatchObject({
      pairedCents: 30_000,
      bonusCents: 3000,
      carryOutLeft: 0,
      carryOutRight: 10_000,
    });
  });

  it('caps a period and the carry, and flushes without carry-forward', () => {
    const capped = binaryPair(rules({ capCents: 1500, carryCapCents: 5000 }), {
      leftCents: 80_000,
      rightCents: 20_000,
      carryInLeft: 0,
      carryInRight: 0,
    });
    expect(capped).toMatchObject({ bonusCents: 1500, capped: true, carryOutLeft: 5000, carryOutRight: 0 });
    const flushed = binaryPair(rules({ carry: false }), {
      leftCents: 80_000,
      rightCents: 20_000,
      carryInLeft: 0,
      carryInRight: 0,
    });
    expect(flushed).toMatchObject({ bonusCents: 2000, carryOutLeft: 0, carryOutRight: 0 });
  });

  it('keeps a leg below zero after refunds, so later pairing pays it back', () => {
    const r = binaryPair(rules(), { leftCents: -5000, rightCents: 10_000, carryInLeft: 0, carryInRight: 0 });
    expect(r).toMatchObject({ pairedCents: 0, bonusCents: 0, carryOutLeft: -5000, carryOutRight: 10_000 });
    const next = binaryPair(rules(), {
      leftCents: 15_000,
      rightCents: 0,
      carryInLeft: -5000,
      carryInRight: 10_000,
    });
    expect(next).toMatchObject({ pairedCents: 10_000, bonusCents: 1000, carryOutLeft: 0, carryOutRight: 0 });
  });

  it('checks the rules and reads stored ones', () => {
    expect(binarySchema.safeParse({ percent: '0' }).success).toBe(false);
    expect(binarySchema.safeParse({ percent: '5', extra: 1 }).success).toBe(false);
    expect(readBinary({ percent: '5' })).toMatchObject({
      basis: 'NET_REVENUE',
      period: 'MONTH',
      carry: true,
    });
    expect(readBinary({ percent: 'x' })).toBeNull();
    expect(readBinary(null)).toBeNull();
  });

  it('describes the plan in words', () => {
    expect(binaryText(rules({ period: 'WEEK', capCents: 100_000 }))).toBe(
      "10% of your weaker binary leg's net revenue each week, up to $1,000.00, the rest carried forward",
    );
    expect(binaryText(rules({ basis: 'TRADING_VOLUME', carry: false }))).toBe(
      "10% of your weaker binary leg's trading volume each month",
    );
  });
});

describe('binary periods', () => {
  it('uses ISO weeks, Monday first', () => {
    expect(weekOf(new Date('2026-12-11T10:00:00Z'))).toMatchObject({ key: '2026-W50' });
    expect(weekOf(new Date('2026-12-11T10:00:00Z')).start.toISOString()).toBe('2026-12-07T00:00:00.000Z');
    // 1 January 2027 is a Friday: still the last week of 2026
    expect(weekOf(new Date('2027-01-01T00:00:00Z')).key).toBe('2026-W53');
    expect(weekOf(new Date('2027-01-04T00:00:00Z')).key).toBe('2027-W01');
  });

  it('reads keys back and lists ended periods oldest first', () => {
    expect(binaryPeriodByKey('2026-W50')?.start.toISOString()).toBe('2026-12-07T00:00:00.000Z');
    expect(binaryPeriodByKey('2026-11')?.end.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(binaryPeriodByKey('2025-W53')).toBeNull();
    expect(binaryPeriodByKey('nope')).toBeNull();
    const now = new Date('2026-12-11T10:00:00Z');
    expect(endedBinaryPeriods(now, 'WEEK', 2).map((p) => p.key)).toEqual(['2026-W48', '2026-W49']);
    expect(endedBinaryPeriods(now, 'MONTH', 2).map((p) => p.key)).toEqual(['2026-10', '2026-11']);
  });
});
