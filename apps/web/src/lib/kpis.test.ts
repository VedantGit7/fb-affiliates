import { describe, expect, it } from 'vitest';
import { resolvePeriod } from './kpis';

const now = new Date('2026-12-05T15:30:00Z');
const at = (period: string, extra: Record<string, string> = {}) =>
  resolvePeriod(new URLSearchParams({ period, ...extra }), now);
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('resolvePeriod (PRT-1, ADM-9)', () => {
  it('defaults to the last 30 days including today, against the 30 before', () => {
    const { period, previous, key } = resolvePeriod(new URLSearchParams(), now);
    expect(key).toBe('30d');
    expect([iso(period.from), iso(period.to)]).toEqual(['2026-11-06', '2026-12-06']);
    expect([iso(previous.from), iso(previous.to)]).toEqual(['2026-10-07', '2026-11-06']);
  });

  it('compares this month with the same days of last month', () => {
    const { period, previous } = at('mtd');
    expect([iso(period.from), iso(period.to)]).toEqual(['2026-12-01', '2026-12-06']);
    expect([iso(previous.from), iso(previous.to)]).toEqual(['2026-11-01', '2026-11-06']);
  });

  it('compares last month with the month before', () => {
    const { period, previous } = at('lastMonth');
    expect([iso(period.from), iso(period.to)]).toEqual(['2026-11-01', '2026-12-01']);
    expect([iso(previous.from), iso(previous.to)]).toEqual(['2026-10-01', '2026-11-01']);
  });

  it('compares this year with the same days of last year', () => {
    const { period, previous } = at('ytd');
    expect([iso(period.from), iso(period.to)]).toEqual(['2026-01-01', '2026-12-06']);
    expect([iso(previous.from), iso(previous.to)]).toEqual(['2025-01-01', '2025-12-06']);
  });

  it('takes a custom range of up to 400 days, otherwise falls back to 30 days', () => {
    const ok = at('custom', { from: '2026-10-01', to: '2026-10-31' });
    expect([iso(ok.period.from), iso(ok.period.to)]).toEqual(['2026-10-01', '2026-11-01']);
    expect(iso(ok.previous.from)).toBe('2026-08-31');
    expect(iso(at('custom', { from: '2024-01-01', to: '2026-01-01' }).period.from)).toBe('2026-11-06');
    expect(iso(at('custom', { from: 'x', to: 'y' }).period.from)).toBe('2026-11-06');
  });
});
