/** Plan engine v2 (step 2.2): net revenue for RevShare, milestone bonuses, partner KPI rules. */
import { describe, expect, it } from 'vitest';
import {
  calculate,
  calculateMilestone,
  calculatePayoutDeduction,
  kpiRequirementFailure,
  kpiWindows,
  milestonesSchema,
  type PlanInput,
  type PurchaseInput,
  readMilestones,
  readQualification,
  revShareBase,
} from './calc';

const plan = (p: Partial<PlanInput> = {}): PlanInput => ({
  id: 'plan',
  version: 3,
  name: 'Prop RevShare',
  type: 'REVSHARE',
  cpaCents: null,
  revSharePercent: '20',
  revShareScope: 'ALL_PURCHASES',
  durationMonths: null,
  qualification: {},
  holdDays: null,
  carryNegative: true,
  ...p,
});

const T0 = new Date('2026-11-01T00:00:00Z');
const purchase = (p: Partial<PurchaseInput> = {}): PurchaseInput => ({
  type: 'PURCHASE',
  occurredAt: new Date('2026-11-05T00:00:00Z'),
  isFirstPurchase: true,
  netBaseCents: 10_000,
  product: { id: 'p50k', type: 'CHALLENGE', accountSize: 50000 },
  traderCountry: 'GB',
  traderSince: T0,
  clickOrSignupAt: T0,
  firstPurchaseAt: new Date('2026-11-05T00:00:00Z'),
  alreadyPaid: { cpa: false, firstRevShare: false },
  ...p,
});

describe('net revenue for RevShare (COM-18)', () => {
  it('is the sale when the plan takes no fees off', () => {
    expect(revShareBase(plan(), 10_000, 350)).toEqual({ baseCents: 10_000, feeCents: 0, feeFrom: null });
  });

  it("takes the event's fee off, else the plan's percentage, never below 0", () => {
    const p = plan({ deductPaymentFees: true, paymentFeePercent: '3.5' });
    expect(revShareBase(p, 10_000, 290)).toEqual({ baseCents: 9_710, feeCents: 290, feeFrom: 'event' });
    expect(revShareBase(p, 10_000, null)).toEqual({ baseCents: 9_650, feeCents: 350, feeFrom: 'plan' });
    expect(revShareBase(p, 100, 500)).toEqual({ baseCents: 0, feeCents: 100, feeFrom: 'event' });
    expect(revShareBase(plan({ deductPaymentFees: true }), 10_000, null)).toEqual({
      baseCents: 10_000,
      feeCents: 0,
      feeFrom: null,
    });
  });

  it('pays RevShare on the sale less its fee, and says so', () => {
    const c = calculate(
      plan({ deductPaymentFees: true, paymentFeePercent: '3' }),
      [],
      purchase({ feeBaseCents: 250 }),
    );
    expect(c.lines).toHaveLength(1);
    expect(c.lines[0]).toMatchObject({ kind: 'REVSHARE', amountCents: 1_950, baseCents: 9_750 });
    expect(c.lines[0]?.calc).toMatchObject({ feeCents: 250, feeFrom: 'event', netBaseCents: 10_000 });
  });

  it('takes a share of each trader payout back, while RevShare runs', () => {
    const p = plan({ deductTraderPayouts: true, durationMonths: 12 });
    const at = new Date('2027-01-10T00:00:00Z');
    const c = calculatePayoutDeduction(p, { occurredAt: at, payoutBaseCents: 80_000, traderSince: T0 });
    expect(c.lines).toEqual([
      expect.objectContaining({
        kind: 'PAYOUT_DEDUCTION',
        amountCents: -16_000,
        baseCents: 80_000,
        rate: 20,
      }),
    ]);
    const late = calculatePayoutDeduction(p, {
      occurredAt: new Date('2027-11-01T00:00:00Z'),
      payoutBaseCents: 80_000,
      traderSince: T0,
    });
    expect(late.lines).toEqual([]);
    expect(late.skipped[0]?.reason).toMatch(/RevShare ended 2027-11-01/);
  });

  it('takes nothing back unless the plan says so and pays RevShare', () => {
    const t = { occurredAt: T0, payoutBaseCents: 50_000, traderSince: T0 };
    expect(calculatePayoutDeduction(plan(), t).skipped[0]?.reason).toMatch(/does not take/);
    expect(
      calculatePayoutDeduction(
        plan({ type: 'CPA', cpaCents: 5_000, revSharePercent: null, deductTraderPayouts: true }),
        t,
      ).skipped[0]?.reason,
    ).toMatch(/no RevShare/);
    expect(
      calculatePayoutDeduction(plan({ deductTraderPayouts: true }), { ...t, payoutBaseCents: 1 }).skipped[0]
        ?.reason,
    ).toBe('the deduction is 0');
  });
});

describe('milestone bonuses (COM-17)', () => {
  const milestones = [
    { event: 'CHALLENGE_PASSED', amountCents: 1_000, oncePerTrader: true },
    { event: 'CHALLENGE_PASSED', stage: 'PHASE_2', amountCents: 2_500, oncePerTrader: true },
    { event: 'FUNDED', amountCents: 5_000, oncePerTrader: false },
  ];
  const p = plan({ milestones });
  const input = { traderCountry: 'GB', alreadyPaid: new Set<string>() };

  it('pays the most specific rule: a stage over any stage', () => {
    expect(
      calculateMilestone(p, { ...input, event: 'CHALLENGE_PASSED', stage: 'PHASE_2' }).lines[0],
    ).toMatchObject({
      kind: 'MILESTONE',
      amountCents: 2_500,
      calc: { milestone: 'CHALLENGE_PASSED:PHASE_2' },
    });
    expect(
      calculateMilestone(p, { ...input, event: 'CHALLENGE_PASSED', stage: 'PHASE_1' }).lines[0],
    ).toMatchObject({
      amountCents: 1_000,
      calc: { milestone: 'CHALLENGE_PASSED:ANY' },
    });
    expect(
      calculateMilestone(p, { ...input, event: 'CHALLENGE_PASSED', stage: null }).lines[0]?.amountCents,
    ).toBe(1_000);
    expect(calculateMilestone(p, { ...input, event: 'FUNDED', stage: 'FUNDED' }).lines[0]?.amountCents).toBe(
      5_000,
    );
  });

  it('pays once per trader when the rule says so', () => {
    const paid = new Set(['CHALLENGE_PASSED:PHASE_2', 'FUNDED:ANY']);
    const again = calculateMilestone(p, {
      ...input,
      alreadyPaid: paid,
      event: 'CHALLENGE_PASSED',
      stage: 'PHASE_2',
    });
    expect(again.lines).toEqual([]);
    expect(again.skipped[0]?.reason).toBe('CHALLENGE_PASSED:PHASE_2 already paid for this trader');
    // FUNDED is not once per trader
    expect(
      calculateMilestone(p, { ...input, alreadyPaid: paid, event: 'FUNDED', stage: 'FUNDED' }).lines,
    ).toHaveLength(1);
  });

  it("follows the plan's country rules and KPI requirements, not its product rules", () => {
    const blocked = plan({ milestones, qualification: { blockCountries: ['GB'], minPurchaseCents: 99_999 } });
    expect(calculateMilestone(blocked, { ...input, event: 'FUNDED', stage: null }).skipped[0]?.reason).toBe(
      'country GB is blocked',
    );
    const gated = plan({
      milestones,
      qualification: { partnerKpis: [{ kpi: 'refundRate', max: 0.2, days: 90 }] },
    });
    expect(
      calculateMilestone(gated, {
        ...input,
        event: 'FUNDED',
        stage: null,
        partnerKpis: { 'refundRate@90': 0.25 },
      }).skipped[0]?.reason,
    ).toBe('condition not met: refundRate 0.25 (needs ≤ 0.2, 90 days)');
    expect(
      calculateMilestone(gated, {
        ...input,
        event: 'FUNDED',
        stage: null,
        partnerKpis: { 'refundRate@90': 0.1 },
      }).lines,
    ).toHaveLength(1);
  });

  it('pays nothing without a rule', () => {
    expect(calculateMilestone(plan(), { ...input, event: 'FUNDED', stage: null }).skipped[0]?.reason).toBe(
      'the plan has no bonus for this',
    );
  });

  it('checks the rules staff enter', () => {
    expect(milestonesSchema.safeParse(milestones).success).toBe(true);
    expect(milestonesSchema.safeParse([{ event: 'FUNDED', stage: 'PHASE_1', amountCents: 1 }]).success).toBe(
      false,
    );
    expect(milestonesSchema.safeParse([{ event: 'CHALLENGE_FAILED', amountCents: 1 }]).success).toBe(false);
    expect(milestonesSchema.safeParse([{ event: 'FUNDED', amountCents: 0 }]).success).toBe(false);
    const twice = milestonesSchema.safeParse([
      { event: 'FUNDED', amountCents: 1 },
      { event: 'FUNDED', amountCents: 2 },
    ]);
    expect(twice.success).toBe(false);
    expect(readMilestones('nonsense')).toMatchObject({ rules: [], warning: expect.any(String) });
    expect(readMilestones(undefined)).toEqual({ rules: [] });
  });
});

describe('partner KPI requirements (COM-16)', () => {
  const reqs = [
    { kpi: 'refundRate', max: 0.2, days: 90 },
    { kpi: 'firstPurchases', min: 3, days: 30 },
  ];

  it('hold when every KPI is within its bounds', () => {
    expect(kpiRequirementFailure(reqs, { 'refundRate@90': 0.2, 'firstPurchases@30': 3 })).toBeNull();
    expect(kpiRequirementFailure(undefined, {})).toBeNull();
  });

  it('say which KPI failed and by how much', () => {
    expect(kpiRequirementFailure(reqs, { 'refundRate@90': 0.1, 'firstPurchases@30': 2 })).toBe(
      'partner KPI firstPurchases is 2 over the 30 days before, under the minimum 3',
    );
    expect(kpiRequirementFailure(reqs, { 'refundRate@90': null, 'firstPurchases@30': 5 })).toBe(
      'partner KPI refundRate could not be worked out',
    );
    // A plain key also works (the simulator later gives values without windows)
    expect(kpiRequirementFailure(reqs, { refundRate: 0.5, firstPurchases: 9 })).toMatch(/over the maximum/);
  });

  it('stop a purchase from earning', () => {
    const p = plan({ qualification: { partnerKpis: reqs } });
    const c = calculate(p, [], purchase({ partnerKpis: { 'refundRate@90': 0.3, 'firstPurchases@30': 5 } }));
    expect(c.lines).toEqual([]);
    expect(c.skipped).toEqual([
      { kind: 'ALL', reason: 'condition not met: refundRate 0.3 (needs ≤ 0.2, 90 days)' },
    ]);
  });

  it('are stored with the qualification rules and grouped by window', () => {
    expect(readQualification({ partnerKpis: reqs }).warning).toBeUndefined();
    expect(readQualification({ partnerKpis: [{ kpi: 'refundRate', days: 90 }] }).warning).toBeDefined();
    expect(readQualification({ partnerKpis: [{ kpi: 'x@y', max: 1, days: 9 }] }).warning).toBeDefined();
    expect(
      readQualification({ partnerKpis: [{ kpi: 'a1', min: 2, max: 1, days: 9 }] }).warning,
    ).toBeDefined();
    expect(
      kpiWindows(plan({ qualification: { partnerKpis: [...reqs, { kpi: 'clicks', min: 1, days: 90 }] } })),
    ).toEqual([
      { days: 90, keys: ['refundRate', 'clicks'] },
      { days: 30, keys: ['firstPurchases'] },
    ]);
  });
});
