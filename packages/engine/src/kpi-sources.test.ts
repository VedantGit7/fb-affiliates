import { describe, expect, it } from 'vitest';
import { kpiSources } from './kpis';

describe('a partner’s KPIs read only the sources they need (step 5.3)', () => {
  it('names the sources of built-in KPIs', () => {
    expect(kpiSources(['purchases'])).toEqual(new Set(['events']));
    expect(kpiSources(['netRevenueCents', 'firstPurchases'])).toEqual(new Set(['events', 'firstPurchases']));
    expect(kpiSources(['conversionRate'])).toEqual(new Set(['signups', 'clicks']));
    expect(kpiSources(['commissionCents'])).toEqual(new Set(['commissions', 'reversals']));
    expect(kpiSources(['revshareCents', 'lots'])).toEqual(new Set(['commissions', 'trades']));
  });

  it('reads everything for a formula KPI or one it does not know', () => {
    expect(kpiSources(['purchases', 'myFormula'])).toBeUndefined();
  });

  it('reads nothing when no KPI is asked for', () => {
    expect(kpiSources([])).toEqual(new Set());
  });
});
