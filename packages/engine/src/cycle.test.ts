import { describe, expect, it } from 'vitest';
import {
  adhocLabel,
  carryReason,
  dueCycle,
  isoWeekLabel,
  nextCycleDate,
  payoutFee,
  readFeeRule,
} from './cycle';

const s = { day: 1, weekday: 1 };
const d = (iso: string) => new Date(iso);

describe('dueCycle', () => {
  it('monthly: the last cycle day at 00:00 UTC on or before now', () => {
    expect(dueCycle('MONTHLY', d('2026-12-05T10:00:00Z'), s)).toEqual({
      label: '2026-12',
      cutoff: d('2026-12-01T00:00:00Z'),
    });
    expect(dueCycle('MONTHLY', d('2026-12-01T00:00:00Z'), s)?.label).toBe('2026-12');
    expect(dueCycle('MONTHLY', d('2026-11-30T23:59:59Z'), s)?.label).toBe('2026-11');
    // Day 15: before it, last month's cycle is the due one, across a year end
    expect(dueCycle('MONTHLY', d('2027-01-10T00:00:00Z'), { day: 15, weekday: 1 })).toEqual({
      label: '2026-12',
      cutoff: d('2026-12-15T00:00:00Z'),
    });
  });

  it('weekly: the last cycle weekday, labelled by ISO week', () => {
    // 2026-12-05 is a Saturday; the Monday before is 2026-11-30 (ISO week 49)
    expect(dueCycle('WEEKLY', d('2026-12-05T12:00:00Z'), s)).toEqual({
      label: '2026-W49',
      cutoff: d('2026-11-30T00:00:00Z'),
    });
    expect(dueCycle('WEEKLY', d('2026-11-30T00:00:00Z'), s)?.cutoff).toEqual(d('2026-11-30T00:00:00Z'));
    // Friday cycles
    expect(dueCycle('WEEKLY', d('2026-12-05T12:00:00Z'), { day: 1, weekday: 5 })?.cutoff).toEqual(
      d('2026-12-04T00:00:00Z'),
    );
    expect(dueCycle('ADHOC', d('2026-12-05T12:00:00Z'), s)).toBeNull();
  });

  it('ISO week labels at year ends', () => {
    expect(isoWeekLabel(d('2026-12-31T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeekLabel(d('2027-01-03T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeekLabel(d('2027-01-04T00:00:00Z'))).toBe('2027-W01');
    expect(isoWeekLabel(d('2024-12-30T00:00:00Z'))).toBe('2025-W01');
  });

  it('next payment date', () => {
    expect(nextCycleDate('MONTHLY', d('2026-12-05T00:00:00Z'), s)).toEqual(d('2027-01-01T00:00:00Z'));
    expect(nextCycleDate('WEEKLY', d('2026-12-05T00:00:00Z'), s)).toEqual(d('2026-12-07T00:00:00Z'));
    expect(nextCycleDate('ADHOC', d('2026-12-05T00:00:00Z'), s)).toBeNull();
    expect(adhocLabel(d('2026-12-05T09:07:33Z'))).toBe('adhoc-20261205-0907');
  });
});

describe('fees and minimums', () => {
  it('reads fee rules leniently', () => {
    expect(readFeeRule({ paidBy: 'company' })).toEqual({ paidBy: 'company', fixedCents: 0, percent: 0 });
    expect(readFeeRule({ paidBy: 'affiliate', fixedCents: 150.4, percent: 250 })).toEqual({
      paidBy: 'affiliate',
      fixedCents: 150,
      percent: 100,
    });
    expect(readFeeRule(null)).toEqual({ paidBy: 'company', fixedCents: 0, percent: 0 });
    expect(readFeeRule({ fixedCents: -5, percent: 'x' })).toEqual({
      paidBy: 'company',
      fixedCents: 0,
      percent: 0,
    });
  });

  it('charges fixed plus percent, off the amount only when the affiliate pays', () => {
    const rule = { paidBy: 'affiliate' as const, fixedCents: 100, percent: 1.5 };
    expect(payoutFee(20_000, rule)).toEqual({ feeCents: 400, receivedCents: 19_600 });
    expect(payoutFee(20_000, { ...rule, paidBy: 'company' })).toEqual({
      feeCents: 400,
      receivedCents: 20_000,
    });
    expect(payoutFee(50, rule)).toEqual({ feeCents: 50, receivedCents: 0 });
    expect(payoutFee(0, rule)).toEqual({ feeCents: 0, receivedCents: 0 });
  });

  it('says why a payment carries over', () => {
    const m = { enabled: true, minAmountCents: 5_000 };
    expect(carryReason(5_000, m)).toBeNull();
    expect(carryReason(4_999, m)).toBe('under the payout minimum');
    expect(carryReason(0, { ...m, minAmountCents: 0 })).toBe('nothing to pay');
    expect(carryReason(9_000, null)).toBe('no payout account');
    expect(carryReason(9_000, { ...m, enabled: false })).toBe('the payout method is turned off');
  });
});
