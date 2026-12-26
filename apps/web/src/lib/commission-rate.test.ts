import { describe, expect, it } from 'vitest';
import { planHeadline } from './commission-rate';

describe('planHeadline', () => {
  const plan = (p: Partial<Parameters<typeof planHeadline>[0]>) => ({
    type: 'REVSHARE' as const,
    cpaCents: null,
    revSharePercent: null,
    revShareScope: null,
    ...p,
  });
  it('says what the engine plan pays', () => {
    expect(planHeadline(plan({ revSharePercent: '15.0000', revShareScope: 'FIRST_PURCHASE' }))).toBe(
      "Earn 15% of each new trader's first challenge purchase",
    );
    expect(planHeadline(plan({ revSharePercent: '12.5', revShareScope: 'ALL_PURCHASES' }))).toBe(
      'Earn 12.5% of every challenge your traders buy',
    );
    expect(planHeadline(plan({ type: 'CPA', cpaCents: 5_000 }))).toBe(
      'Earn $50.00 for each new trader who buys a challenge',
    );
    expect(
      planHeadline(
        plan({ type: 'HYBRID', cpaCents: 2_000, revSharePercent: '10', revShareScope: 'ALL_PURCHASES' }),
      ),
    ).toBe('Earn $20.00 per new buying trader plus 10% of every challenge your traders buy');
    expect(planHeadline(plan({ type: 'CPA' }))).toBe('Earn commission on the challenges your traders buy');
  });
});
