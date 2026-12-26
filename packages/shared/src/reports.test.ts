import { describe, expect, it } from 'vitest';
import { isAffiliatePermission, isStaffPermission } from './permissions';
import {
  BASE_MEASURES,
  COHORT_METRIC_KEYS,
  COHORT_METRICS,
  DIMENSIONS,
  dayRanges,
  drillSource,
  emptyTotals,
  MEASURE_KEYS,
  MEASURES,
  NAMED_REPORTS,
  namedReport,
  PARTNER_MEASURE_KEYS,
  REPORT_LISTS,
  weekStart,
  withDerived,
} from './reports';

describe('report catalogue', () => {
  it('has unique measure keys and columns', () => {
    expect(new Set(MEASURE_KEYS).size).toBe(MEASURE_KEYS.length);
    const cols = BASE_MEASURES.map((m) => m.column);
    expect(new Set(cols).size).toBe(cols.length);
  });

  it('hides staff-only figures from partners', () => {
    for (const k of ['botClicks', 'passes', 'funded', 'traderPayouts', 'traderPayoutCents'])
      expect(PARTNER_MEASURE_KEYS).not.toContain(k);
    expect(PARTNER_MEASURE_KEYS).toContain('commissionCents');
    expect(DIMENSIONS.filter((d) => !d.partner).map((d) => d.key)).toEqual(['affiliate', 'manager']);
  });

  it('can trace every base measure back to its rows', () => {
    for (const m of BASE_MEASURES) expect(drillSource(m.key)).not.toBeNull();
    expect(drillSource('clicks')).toBe('clicks');
    expect(drillSource('signups')).toBe('signups');
    expect(drillSource('revenueCents')).toBe('events');
    expect(drillSource('commissionCents')).toBe('commissions');
    expect(drillSource('reversedCents')).toBe('reversals');
    expect(drillSource('conversionRate')).toBeNull();
  });

  it('names every report of REP-3, each with known measures, dimensions, lists and permissions', () => {
    expect(NAMED_REPORTS.map((r) => r.key)).toEqual([
      'daily',
      'affiliates',
      'campaigns',
      'subids',
      'countries',
      'products',
      'clicks',
      'traders',
      'transactions',
      'commissions',
      'cohorts',
      'subs',
      'postbacks',
      'payments',
      'statement',
    ]);
    const known = new Set(MEASURES.map((m) => m.key as string));
    const dims = new Set(DIMENSIONS.map((d) => d.key as string));
    for (const r of NAMED_REPORTS) {
      for (const m of r.measures) expect(known.has(m)).toBe(true);
      for (const g of r.groupBy) expect(dims.has(g)).toBe(true);
      expect(r.kind === 'list', r.key).toBe(!!r.list && (REPORT_LISTS as readonly string[]).includes(r.list));
      if (r.needs) expect(known.has(r.needs), r.key).toBe(true);
      if (r.staffPermission) expect(isStaffPermission(r.staffPermission), r.key).toBe(true);
      if (r.partnerPermission) expect(isAffiliatePermission(r.partnerPermission), r.key).toBe(true);
    }
    // Staff-only totals stay staff-only; the statement is for one partner
    expect(namedReport('affiliates')?.partner).toBe(false);
    expect(namedReport('statement')).toMatchObject({ onePartner: true, wholeAccount: true });
  });

  it('lists the cohort metrics, each needing a known measure', () => {
    const known = new Set(MEASURES.map((m) => m.key as string));
    expect(COHORT_METRIC_KEYS).toEqual([
      'buyers',
      'firstPurchases',
      'repeatPurchases',
      'netRevenueCents',
      'commissionCents',
    ]);
    for (const m of COHORT_METRICS) expect(known.has(m.needs), m.key).toBe(true);
  });
});

describe('withDerived', () => {
  it('works out net sales, commission, rates and averages', () => {
    const t = withDerived({
      ...emptyTotals(),
      clicks: 200,
      uniqueClicks: 100,
      signups: 10,
      firstPurchases: 4,
      purchases: 5,
      revenueCents: 50_000,
      refundCents: 10_000,
      earnedCents: 6_000,
      reversedCents: 1_000,
    });
    expect(t.netRevenueCents).toBe(40_000);
    expect(t.commissionCents).toBe(5_000);
    expect(t.conversionRate).toBeCloseTo(0.1);
    const banners = withDerived({ ...emptyTotals(), impressions: 400, bannerClicks: 10 });
    expect(banners.clickRate).toBeCloseTo(0.025);
    expect(t.firstPurchaseRate).toBeCloseTo(0.4);
    expect(t.epcCents).toBe(25);
    expect(t.averageOrderCents).toBe(10_000);
  });

  it('gives 0 instead of dividing by zero', () => {
    const t = withDerived(emptyTotals());
    expect([t.conversionRate, t.firstPurchaseRate, t.epcCents, t.averageOrderCents]).toEqual([0, 0, 0, 0]);
  });
});

describe('days', () => {
  it('starts weeks on Monday', () => {
    expect(weekStart('2026-03-01')).toBe('2026-02-23'); // a Sunday
    expect(weekStart('2026-03-02')).toBe('2026-03-02'); // a Monday
    expect(weekStart('2026-01-01')).toBe('2025-12-29'); // across the year end
  });

  it('merges days into the fewest ranges, ignoring repeats and bad values', () => {
    expect(dayRanges(['2026-03-03', '2026-03-01', '2026-03-02', '2026-03-02', '2026-03-10', 'x'])).toEqual([
      { from: '2026-03-01', to: '2026-03-04' },
      { from: '2026-03-10', to: '2026-03-11' },
    ]);
    expect(dayRanges(['2026-02-28', '2026-03-01'])).toEqual([{ from: '2026-02-28', to: '2026-03-02' }]);
    expect(dayRanges([])).toEqual([]);
  });
});
