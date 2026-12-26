/**
 * Plan engine v3 (step 2.3): tiers on period KPIs (COM-10), AND/OR conditions (COM-11), boosts
 * (BEY-13). Edge cases at the thresholds and at the period boundaries.
 */
import { describe, expect, it } from 'vitest';
import {
  calculate,
  calculateBoost,
  calculateMilestone,
  conditionFailure,
  kpiWindows,
  type PlanInput,
  type PurchaseInput,
  readQualification,
} from './calc';
import {
  endedPeriods,
  levelReached,
  periodByKey,
  periodOf,
  rateAt,
  readTiers,
  settleTiers,
  type TierCommission,
  type Tiers,
  tierProgress,
  tiersSchema,
} from './tier-rules';

const plan = (p: Partial<PlanInput> = {}): PlanInput => ({
  id: 'plan',
  version: 1,
  name: 'Tiered',
  type: 'HYBRID',
  cpaCents: 5_000,
  revSharePercent: '15',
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

const tiers = (t: Partial<Tiers> = {}): Tiers =>
  tiersSchema.parse({
    kpi: 'firstPurchases',
    period: 'MONTH',
    mode: 'RETROACTIVE',
    // The SPEC's example: 15% below 10 first purchases, 20% for 10–25, 25% above 25
    levels: [
      { from: 10, revSharePercent: '20' },
      { from: 25, revSharePercent: '25' },
    ],
    ...t,
  });
const rates = { cpaCents: 5_000, revSharePercent: '15' };
const rev = (eventId: string, baseCents: number, p: Partial<TierCommission> = {}): TierCommission => ({
  eventId,
  kind: 'REVSHARE',
  grossCents: Math.round(baseCents * 0.15),
  netCents: Math.round(baseCents * 0.15),
  baseCents,
  tierable: true,
  ...p,
});

describe('tier periods (UTC calendar)', () => {
  it('start inclusive, end exclusive, for months and quarters', () => {
    expect(periodOf(new Date('2026-11-01T00:00:00Z'), 'MONTH').key).toBe('2026-11');
    expect(periodOf(new Date('2026-10-31T23:59:59.999Z'), 'MONTH').key).toBe('2026-10');
    expect(periodOf(new Date('2026-12-31T23:59:59.999Z'), 'MONTH').end.toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
    expect(periodOf(new Date('2026-09-30T23:59:59.999Z'), 'QUARTER').key).toBe('2026-Q3');
    expect(periodOf(new Date('2026-10-01T00:00:00Z'), 'QUARTER')).toEqual({
      key: '2026-Q4',
      start: new Date('2026-10-01T00:00:00Z'),
      end: new Date('2027-01-01T00:00:00Z'),
    });
  });

  it('finds periods by key and lists the ended ones, newest first', () => {
    expect(periodByKey('2026-02')?.end.toISOString()).toBe('2026-03-01T00:00:00.000Z');
    expect(periodByKey('2026-Q1')?.start.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(periodByKey('2026-13')).toBeNull();
    expect(periodByKey('2026-Q5')).toBeNull();
    expect(endedPeriods(new Date('2026-12-06T10:00:00Z'), 'MONTH', 2).map((p) => p.key)).toEqual([
      '2026-11',
      '2026-10',
    ]);
    // On the first instant of a month, the month before has just ended
    expect(endedPeriods(new Date('2027-01-01T00:00:00Z'), 'QUARTER', 1).map((p) => p.key)).toEqual([
      '2026-Q4',
    ]);
  });
});

describe('tier rules', () => {
  it('need ascending thresholds, a rate per level, and a growing KPI for marginal tiers', () => {
    expect(readTiers(null).tiers).toBeNull();
    expect(readTiers({ kpi: 'firstPurchases', levels: [] }).warning).toBe('unreadable tiers ignored');
    const r = tiersSchema.safeParse({
      kpi: 'refundRate',
      mode: 'MARGINAL',
      levels: [{ from: 10, revSharePercent: '20' }, { from: 10, cpaCents: 1 }, { from: 30 }],
    });
    expect(r.success).toBe(false);
    const messages = r.success ? [] : r.error.issues.map((i) => i.message);
    expect(messages).toContain('each tier starts above the one before');
    expect(messages).toContain('a tier needs a RevShare % or a CPA amount');
    expect(messages.join()).toMatch(/marginal tiers work on firstPurchases, purchases, revenueCents only/);
    expect(tiers()).toMatchObject({ period: 'MONTH', mode: 'RETROACTIVE' });
  });

  it('reach a level at the threshold (retroactive), and inherit rates from below', () => {
    const t = tiers();
    expect(levelReached(t.levels, null)).toBe(-1);
    expect(levelReached(t.levels, 9)).toBe(-1);
    expect(levelReached(t.levels, 10)).toBe(0);
    expect(levelReached(t.levels, 24.99)).toBe(0);
    expect(levelReached(t.levels, 25)).toBe(1);
    // CPA is not tiered here: every level keeps the plan's CPA
    expect(rateAt(t.levels, 1, 'CPA', rates)).toBe(5_000);
    expect(rateAt(t.levels, 1, 'REVSHARE', rates)).toBe('25');
    expect(rateAt(t.levels, -1, 'REVSHARE', rates)).toBe('15');
    const mixed = tiers({
      levels: [
        { from: 5, cpaCents: 6_000 },
        { from: 10, revSharePercent: '18' },
      ],
    });
    expect(rateAt(mixed.levels, 1, 'CPA', rates)).toBe(6_000);
    expect(rateAt(mixed.levels, 0, 'REVSHARE', rates)).toBe('15');
  });

  it('show the next threshold and what is missing', () => {
    expect(tierProgress(tiers(), 7)).toEqual({ level: -1, next: { level: 0, from: 10, missing: 3 } });
    expect(tierProgress(tiers(), 10)).toEqual({ level: 0, next: { level: 1, from: 25, missing: 15 } });
    expect(tierProgress(tiers(), 30)).toEqual({ level: 1, next: null });
    expect(tierProgress(tiers(), null).next?.missing).toBe(10);
  });
});

describe('settling a period (COM-10)', () => {
  it('retroactive: the level reached applies to the whole period', () => {
    const commissions = [rev('e1', 10_000), rev('e2', 20_000)];
    const below = settleTiers(tiers(), rates, { value: 9, sales: [], commissions });
    expect(below).toMatchObject({ level: -1, targetCents: 4_500, currentCents: 4_500, adjustmentCents: 0 });
    // Exactly at the threshold: 20% of 30,000 = 6,000, so 1,500 more
    const at = settleTiers(tiers(), rates, { value: 10, sales: [], commissions });
    expect(at).toMatchObject({ level: 0, targetCents: 6_000, adjustmentCents: 1_500, byLevel: { '0': 2 } });
    expect(settleTiers(tiers(), rates, { value: 25, sales: [], commissions }).adjustmentCents).toBe(3_000);
  });

  it('marginal by count: only sales above the threshold get the higher rate', () => {
    const t = tiers({ mode: 'MARGINAL', levels: [{ from: 2, revSharePercent: '20' }] });
    const sales = ['e1', 'e2', 'e3', 'e4'].map((eventId) => ({
      eventId,
      isFirstPurchase: true,
      netBaseCents: 10_000,
    }));
    // A reset does not move first purchases, so it stays at the level it falls in
    sales.splice(2, 0, { eventId: 'r1', isFirstPurchase: false, netBaseCents: 10_000 });
    const commissions = [...sales.map((s) => rev(s.eventId, 10_000))];
    const s = settleTiers(t, rates, { value: null, sales, commissions });
    // e1, e2 (positions 1, 2) and r1 (still 2) at 15%; e3, e4 (3, 4) at 20%: 2 × 500 more
    expect(s).toMatchObject({ level: 0, adjustmentCents: 1_000, byLevel: { '-1': 3, '0': 2 } });
  });

  it('marginal by money: a sale spanning a threshold is split, the last part takes the rounding', () => {
    const t = tiers({
      kpi: 'revenueCents',
      mode: 'MARGINAL',
      levels: [{ from: 15_000, revSharePercent: '20' }],
    });
    const sales = [
      { eventId: 'e1', isFirstPurchase: true, netBaseCents: 10_000 },
      { eventId: 'e2', isFirstPurchase: true, netBaseCents: 10_001 },
    ];
    const s = settleTiers(t, rates, {
      value: null,
      sales,
      commissions: [rev('e1', 10_000), rev('e2', 10_001, { grossCents: 1_500, netCents: 1_500 })],
    });
    // e2: 5,000 at 15% (750) + 5,001 at 20% (1,000) = 1,750 against 1,500 paid
    expect(s.adjustmentCents).toBe(250);
    expect(s.targetCents).toBe(1_500 + 1_750);
  });

  it('respects refunds, leaves product-rule rates and CPA-less levels alone', () => {
    const t = tiers({ levels: [{ from: 1, revSharePercent: '30' }] });
    const s = settleTiers(t, rates, {
      value: 1,
      sales: [],
      commissions: [
        // Half refunded: 30% of 10,000 = 3,000, half of it is left; 750 is left now
        rev('e1', 10_000, { grossCents: 1_500, netCents: 750 }),
        // Fully refunded: nothing at any tier
        rev('e2', 10_000, { grossCents: 1_500, netCents: 0 }),
        // A product rule's rate stays
        rev('e3', 10_000, { grossCents: 2_500, netCents: 2_500, tierable: false }),
        { eventId: 'e4', kind: 'CPA', grossCents: 5_000, netCents: 5_000, baseCents: 10_000, tierable: true },
      ],
    });
    expect(s.targetCents).toBe(1_500 + 0 + 2_500 + 5_000);
    expect(s.adjustmentCents).toBe(750);
  });

  it('is the same however often it runs, and moves down when the KPI falls', () => {
    const commissions = [rev('e1', 10_000)];
    const once = settleTiers(tiers(), rates, { value: 12, sales: [], commissions });
    expect(settleTiers(tiers(), rates, { value: 12, sales: [], commissions })).toEqual(once);
    // Settled at 20%, then refunds take the KPI under 10: the target falls back to 15%
    expect(settleTiers(tiers(), rates, { value: 8, sales: [], commissions }).targetCents).toBe(1_500);
  });
});

describe('AND/OR conditions (COM-11)', () => {
  const conditions = {
    conditions: [
      {
        appliesTo: ['CPA'],
        match: 'ALL',
        rules: [
          { kpi: 'netRevenueCents', op: 'gte', value: 100_000, days: 30 },
          { kpi: 'refundRate', op: 'lt', value: 0.1, days: 30 },
        ],
      },
      {
        appliesTo: [],
        match: 'ANY',
        rules: [
          { kpi: 'firstPurchases', op: 'gte', value: 3, days: 30 },
          { kpi: 'revenueCents', op: 'gt', value: 50_000, days: 90 },
        ],
      },
    ],
  };
  const q = readQualification(conditions).rules;
  const good = {
    'netRevenueCents@30': 100_000,
    'refundRate@30': 0.05,
    'firstPurchases@30': 3,
    'revenueCents@90': 0,
  };

  it('need every group, all rules of an ALL group and one rule of an ANY group', () => {
    expect(conditionFailure(q, 'CPA', good)).toBeNull();
    // A boundary: lt is strict
    expect(conditionFailure(q, 'CPA', { ...good, 'refundRate@30': 0.1 })).toBe(
      'condition not met: refundRate 0.1 (needs < 0.1, 30 days)',
    );
    // The ANY group holds through its second rule
    expect(
      conditionFailure(q, 'CPA', { ...good, 'firstPurchases@30': 2, 'revenueCents@90': 50_001 }),
    ).toBeNull();
    expect(
      conditionFailure(q, 'CPA', { ...good, 'firstPurchases@30': 2, 'revenueCents@90': 50_000 }),
    ).toMatch(/^no condition met: firstPurchases 2 \(needs ≥ 3, 30 days\); or revenueCents 50000/);
    expect(conditionFailure(q, 'CPA', { ...good, 'netRevenueCents@30': null })).toBe(
      'partner KPI netRevenueCents could not be worked out',
    );
  });

  it('apply a group only to the kinds it names', () => {
    // The CPA group does not hold, but RevShare and bonuses only need the ANY group
    const bad = { ...good, 'netRevenueCents@30': 0 };
    expect(conditionFailure(q, 'REVSHARE', bad)).toBeNull();
    expect(conditionFailure(q, 'MILESTONE', bad)).toBeNull();
    const p = plan({ qualification: conditions });
    const c = calculate(p, [], { ...purchase(), partnerKpis: bad });
    expect(c.lines.map((l) => l.kind)).toEqual(['REVSHARE']);
    expect(c.skipped).toEqual([
      { kind: 'CPA', reason: 'condition not met: netRevenueCents 0 (needs ≥ 100000, 30 days)' },
    ]);
    // A group for every kind that fails stops the whole purchase
    const none = calculate(p, [], { ...purchase(), partnerKpis: { ...good, 'firstPurchases@30': 0 } });
    expect(none.lines).toEqual([]);
    expect(none.skipped[0]?.kind).toBe('ALL');
    expect(c.lines[0]?.calc.rateFrom).toBe('plan');
  });

  it('read the older partner KPI rules as one ALL group, and ask for each window once', () => {
    const legacy = readQualification({ partnerKpis: [{ kpi: 'refundRate', max: 0.2, days: 90 }] }).rules;
    expect(conditionFailure(legacy, 'MILESTONE', { 'refundRate@90': 0.2 })).toBeNull();
    expect(conditionFailure(legacy, null, { 'refundRate@90': 0.21 })).toBe(
      'condition not met: refundRate 0.21 (needs ≤ 0.2, 90 days)',
    );
    expect(kpiWindows(plan({ qualification: conditions }))).toEqual([
      { days: 30, keys: ['netRevenueCents', 'refundRate', 'firstPurchases'] },
      { days: 90, keys: ['revenueCents'] },
    ]);
    const milestone = calculateMilestone(
      plan({
        qualification: {
          conditions: [
            { appliesTo: ['MILESTONE'], rules: [{ kpi: 'funded', op: 'gte', value: 1, days: 30 }] },
          ],
        },
        milestones: [{ event: 'FUNDED', amountCents: 10_000 }],
      }),
      {
        event: 'FUNDED',
        stage: null,
        traderCountry: 'GB',
        alreadyPaid: new Set(),
        partnerKpis: { 'funded@30': 0 },
      },
    );
    expect(milestone.skipped[0]?.reason).toBe('condition not met: funded 0 (needs ≥ 1, 30 days)');
  });

  it('refuse more than 5 groups or 10 rules in a group', () => {
    const rule = { kpi: 'purchases', op: 'gte', value: 1, days: 30 };
    expect(readQualification({ conditions: Array(6).fill({ rules: [rule] }) }).warning).toBe(
      'unreadable qualification rules ignored',
    );
    expect(readQualification({ conditions: [{ rules: Array(11).fill(rule) }] }).warning).toBe(
      'unreadable qualification rules ignored',
    );
  });
});

describe('boosts (BEY-13)', () => {
  const lines = calculate(plan(), [], purchase()).lines;

  it('add RevShare points on the base and CPA where the plan paid one, as one line', () => {
    const b = calculateBoost(
      [
        { id: 'b1', name: 'Weekend', revSharePercent: '5', cpaCents: null },
        { id: 'b2', name: 'Launch', revSharePercent: null, cpaCents: 1_000 },
      ],
      lines,
    );
    expect(b.lines).toEqual([
      {
        kind: 'BOOST',
        amountCents: 1_500,
        baseCents: 10_000,
        rate: 0,
        calc: { boosts: 'Weekend: 500; Launch: 1000', promotionIds: 'b1,b2' },
      },
    ]);
  });

  it('pay nothing when the plan paid nothing they apply to', () => {
    expect(calculateBoost([], lines)).toEqual({ lines: [], skipped: [] });
    const cpaOnly = calculate(plan({ type: 'CPA', revSharePercent: null }), [], purchase()).lines;
    expect(calculateBoost([{ id: 'b', name: 'RS', revSharePercent: '5', cpaCents: null }], cpaOnly)).toEqual({
      lines: [],
      skipped: [{ kind: 'BOOST', reason: 'the plan paid nothing a boost applies to' }],
    });
  });
});
