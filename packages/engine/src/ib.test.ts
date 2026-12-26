import { describe, expect, it } from 'vitest';
import {
  type IbRecord,
  type IbTrade,
  ibConditionFailure,
  ibHeadline,
  ibRecordSchema,
  ibRecordsSchema,
  ibTotals,
  readIbRecords,
  roundCents,
} from './ib';

const at = new Date('2026-12-01T12:00:00Z');
const trade = (over: Partial<IbTrade> = {}): IbTrade => ({
  tradingAccountId: 'acc1',
  symbol: 'EURUSD',
  stage: 'FUNDED',
  lotsHundredths: 150,
  volumeCents: 16_200_000, // $162,000
  spreadCents: 1_500,
  feeCents: 525,
  openedAt: new Date(at.getTime() - 3_600_000),
  closedAt: at,
  traderCountry: 'DE',
  ...over,
});
const rec = (r: Record<string, unknown>): IbRecord => ibRecordSchema.parse(r);
const groups = new Map([
  ['majors', new Set(['EURUSD', 'GBPUSD'])],
  ['metals', new Set(['XAUUSD'])],
]);

describe('IB records', () => {
  it('checks modes against KPIs', () => {
    expect(ibRecordSchema.safeParse({ kpi: 'LOTS', mode: 'PERCENT', rate: '5' }).success).toBe(false);
    expect(ibRecordSchema.safeParse({ kpi: 'LOTS', mode: 'PER_ACCOUNT', rate: '500' }).success).toBe(false);
    expect(ibRecordSchema.safeParse({ kpi: 'FEE', mode: 'PERCENT', rate: '101' }).success).toBe(false);
    expect(ibRecordSchema.safeParse({ kpi: 'SPREAD', mode: 'PERCENT', rate: '20' }).success).toBe(true);
    expect(ibRecordSchema.safeParse({ kpi: 'TRADES', mode: 'PER_ACCOUNT', rate: '500' }).success).toBe(true);
    expect(ibRecordSchema.safeParse({ kpi: 'LOTS', mode: 'PER_UNIT', rate: '-1' }).success).toBe(false);
    expect(ibRecordSchema.safeParse({ kpi: 'LOTS', mode: 'PER_UNIT', rate: '1', extra: 1 }).success).toBe(
      false,
    );
  });

  it('refuses a country both allowed and blocked, and an empty version', () => {
    expect(
      ibRecordSchema.safeParse({
        kpi: 'LOTS',
        mode: 'PER_UNIT',
        rate: '1',
        conditions: { allowCountries: ['de'], blockCountries: ['DE'] },
      }).success,
    ).toBe(false);
    expect(ibRecordsSchema.safeParse([]).success).toBe(false);
    expect(readIbRecords('nonsense').error).toMatch(/cannot be read/);
  });
});

describe('IB conditions', () => {
  it('filters by instrument group, stage, duration and country', () => {
    const t = trade();
    expect(ibConditionFailure({ instrumentGroupIds: ['majors'] }, t, groups)).toBeNull();
    expect(ibConditionFailure({ instrumentGroupIds: ['metals'] }, t, groups)).toMatch(
      /not in the instrument groups/,
    );
    expect(ibConditionFailure({ stages: ['PHASE_1', 'PHASE_2'] }, t, groups)).toMatch(/FUNDED/);
    expect(
      ibConditionFailure(
        { minDurationSeconds: 120 },
        trade({ openedAt: new Date(at.getTime() - 60_000) }),
        groups,
      ),
    ).toMatch(/under 120s/);
    expect(ibConditionFailure({ allowCountries: ['GB'] }, t, groups)).toMatch(/not from GB/);
    expect(ibConditionFailure({ allowCountries: ['GB'] }, trade({ traderCountry: null }), groups)).toMatch(
      /not from/,
    );
    expect(ibConditionFailure({ blockCountries: ['DE'] }, t, groups)).toMatch(/DE are excluded/);
    expect(ibConditionFailure({ blockCountries: ['DE'] }, trade({ traderCountry: null }), groups)).toBeNull();
  });
});

describe('IB totals', () => {
  it('pays per lot, with master levels', () => {
    const r = [rec({ kpi: 'LOTS', mode: 'PER_UNIT', rate: '800', masterRates: ['200', '50'] })];
    const out = ibTotals(r, [trade(), trade({ lotsHundredths: 50 })], { groups });
    // 2 lots × $8, × $2, × $0.50
    expect(out.cents.map(roundCents)).toEqual([1600, 400, 100]);
    expect(out.records[0]).toMatchObject({ trades: 2, units: 2 });
  });

  it('pays per million of volume and a percent of spread and fees', () => {
    const r = [
      rec({ kpi: 'VOLUME', mode: 'PER_UNIT', rate: '2000', divisor: 1_000_000 }),
      rec({ kpi: 'SPREAD', mode: 'PERCENT', rate: '25' }),
      rec({ kpi: 'FEE', mode: 'PERCENT', rate: '50' }),
    ];
    const out = ibTotals(r, [trade()], { groups });
    // $162,000 at $20 per $1M = 324¢; 25% of 1500¢ = 375¢; 50% of 525¢ = 262.5¢
    expect(out.records.map((x) => x.cents[0])).toEqual([324, 375, 262.5]);
    expect(roundCents(out.cents[0])).toBe(962); // 961.5 rounds half away from zero
  });

  it('pays per trade only for trades meeting the conditions, and says why the others did not', () => {
    const r = [
      rec({
        kpi: 'TRADES',
        mode: 'PER_UNIT',
        rate: '100',
        conditions: { instrumentGroupIds: ['majors'], minDurationSeconds: 300 },
      }),
    ];
    const out = ibTotals(
      r,
      [trade(), trade({ symbol: 'XAUUSD' }), trade({ openedAt: new Date(at.getTime() - 10_000) })],
      { groups },
    );
    expect(out.cents[0]).toBe(100);
    expect(out.skipped.map((s) => s.reason)).toEqual([
      'record 1: XAUUSD is not in the instrument groups',
      'record 1: open 10s, under 300s',
    ]);
  });

  it('pays a fixed amount once per account, also across runs', () => {
    const r = [rec({ kpi: 'TRADES', mode: 'PER_ACCOUNT', rate: '2500', masterRates: ['500'] })];
    const paidAccounts = new Set<string>(['0|old']);
    const out = ibTotals(
      r,
      [trade(), trade(), trade({ tradingAccountId: 'acc2' }), trade({ tradingAccountId: 'old' })],
      { groups, paidAccounts },
    );
    expect(out.cents).toEqual([5000, 1000]);
    expect(out.records[0].units).toBe(2);
    expect(paidAccounts.has('0|acc2')).toBe(true);
  });

  it('waits for the rate on money KPIs and pays lots meanwhile', () => {
    const r = [
      rec({ kpi: 'VOLUME', mode: 'PERCENT', rate: '0.001' }),
      rec({ kpi: 'LOTS', mode: 'PER_UNIT', rate: '100' }),
    ];
    const out = ibTotals(r, [trade({ volumeCents: null })], { groups });
    expect(out.waitingForRate).toBe(1);
    expect(out.cents[0]).toBe(150);
  });

  it('keeps fractions until the end', () => {
    const r = [rec({ kpi: 'LOTS', mode: 'PER_UNIT', rate: '0.3333' })];
    const out = ibTotals(
      r,
      Array.from({ length: 30 }, () => trade({ lotsHundredths: 100 })),
      { groups },
    );
    expect(roundCents(out.cents[0])).toBe(10);
  });
});

describe('IB headline', () => {
  it('reads as a sentence', () => {
    expect(
      ibHeadline([
        rec({ kpi: 'LOTS', mode: 'PER_UNIT', rate: '800' }),
        rec({ kpi: 'VOLUME', mode: 'PER_UNIT', rate: '2000', divisor: 1_000_000 }),
        rec({ kpi: 'FEE', mode: 'PERCENT', rate: '50' }),
        rec({ kpi: 'TRADES', mode: 'PER_ACCOUNT', rate: '2500' }),
      ]),
    ).toBe(
      "Earn $8.00 per lot + $20.00 per $1,000,000 of volume + 50% of trading fees + $25.00 per trading account on your traders' closed trades",
    );
  });
});
