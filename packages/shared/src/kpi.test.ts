import { describe, expect, it } from 'vitest';
import {
  BUILTIN_KPI_KEYS,
  BUILTIN_KPIS,
  checkFormulaKpis,
  computeKpis,
  evaluateFormula,
  parseFormula,
  unknownKpiRefs,
} from './kpi';
import { emptyTotals, MEASURES, VISIBLE_MEASURES, withDerived } from './reports';

const run = (src: string, vars: Record<string, number> = {}) => {
  const p = parseFormula(src);
  if (!p.ok) throw new Error(`${p.error} @${p.at}`);
  return evaluateFormula(p.ast, (k) => vars[k]);
};

describe('the built-in KPIs', () => {
  it('are every visible report measure, from data or derived', () => {
    expect(BUILTIN_KPIS.map((k) => k.key)).toEqual(VISIBLE_MEASURES.map((m) => m.key));
    // Lots are stored in hundredths (hidden) and shown as the derived measure
    expect(MEASURES.some((m) => m.key === 'lotsHundredths')).toBe(true);
    expect(BUILTIN_KPI_KEYS.has('lotsHundredths')).toBe(false);
    expect(BUILTIN_KPIS.find((k) => k.key === 'lots')?.kind).toBe('number');
    expect(BUILTIN_KPIS.find((k) => k.key === 'clicks')?.source).toBe('data');
    expect(BUILTIN_KPIS.find((k) => k.key === 'refundRate')?.source).toBe('derived');
    for (const k of ['refundRate', 'passRate', 'funded', 'netRevenueCents', 'milestoneCents'])
      expect(BUILTIN_KPI_KEYS.has(k)).toBe(true);
  });

  it('derive the prop-firm rates', () => {
    const t = withDerived({
      ...emptyTotals(),
      purchases: 10,
      refunds: 1,
      chargebacks: 1,
      passes: 3,
      fails: 1,
      funded: 2,
      firstPurchases: 8,
      revenueCents: 100_000,
      refundCents: 10_000,
      traderPayoutCents: 20_000,
      paymentFeeCents: 3_000,
    });
    expect(t.refundRate).toBe(0.2);
    expect(t.passRate).toBe(0.75);
    expect(t.fundedRate).toBe(0.25);
    expect(t.netAfterCostsCents).toBe(67_000);
  });
});

describe('parseFormula and evaluateFormula', () => {
  it('follows the usual precedence, left to right', () => {
    expect(run('1 + 2 * 3')).toBe(7);
    expect(run('(1 + 2) * 3')).toBe(9);
    expect(run('10 - 4 - 3')).toBe(3);
    expect(run('24 / 4 / 2')).toBe(3);
    expect(run('-2 * -3')).toBe(6);
    expect(run('- (1 + 1)')).toBe(-2);
    expect(run('+5')).toBe(5);
  });

  it('reads percentages and decimals', () => {
    expect(run('20%')).toBe(0.2);
    expect(run('.5 + 1.25')).toBe(1.75);
    expect(run('netRevenueCents * 95%', { netRevenueCents: 10_000 })).toBe(9_500);
  });

  it('uses KPI values, unknown ones as 0', () => {
    expect(run('revenueCents - refundCents', { revenueCents: 500, refundCents: 120 })).toBe(380);
    expect(run('missing + 1')).toBe(1);
  });

  it('has min, max, abs, round, floor and ceil', () => {
    expect(run('min(3, 1, 2)')).toBe(1);
    expect(run('max(3, 1, 2)')).toBe(3);
    expect(run('abs(-4)')).toBe(4);
    expect(run('round(2.5)')).toBe(3);
    expect(run('round(-2.5)')).toBe(-3);
    expect(run('floor(2.7) + ceil(2.1)')).toBe(5);
    expect(run('MAX(1, 2)')).toBe(2);
  });

  it('gives 0 for a division by zero, as the reports do', () => {
    expect(run('signups / uniqueClicks', { signups: 5, uniqueClicks: 0 })).toBe(0);
    expect(run('1 / (2 - 2) + 7')).toBe(7);
  });

  it('says what is wrong and where', () => {
    const bad = (src: string) => {
      const p = parseFormula(src);
      if (p.ok) throw new Error(`parsed: ${src}`);
      return p;
    };
    expect(bad('')).toMatchObject({ error: 'the formula is empty' });
    expect(bad('1 +')).toMatchObject({ error: 'the formula ends too early', at: 3 });
    expect(bad('(1 + 2')).toMatchObject({ error: 'expected ")"' });
    expect(bad('1 2')).toMatchObject({ error: expect.stringMatching(/expected an operator/), at: 2 });
    expect(bad('a ^ b')).toMatchObject({ error: '"^" is not allowed in a formula', at: 2 });
    expect(bad('eval(1)')).toMatchObject({ error: 'unknown function "eval"' });
    expect(bad('abs(1, 2)')).toMatchObject({ error: 'abs() takes 1 value' });
    expect(bad('min()')).toMatchObject({ error: 'min() takes 1 to 20 values' });
    expect(bad('1..2')).toMatchObject({ error: expect.stringMatching(/expected an operator/) });
  });

  it('cannot run code: no strings, properties, calls on values or assignments', () => {
    for (const src of [
      'constructor.constructor("return 1")()',
      'this.x',
      '"a"',
      "process['exit']",
      'a = 1',
      'a; b',
      '`x`',
    ])
      expect(parseFormula(src).ok).toBe(false);
  });

  it('refuses formulas too long or too deep', () => {
    expect(parseFormula(`1${' + 1'.repeat(150)}`).ok).toBe(false);
    expect(parseFormula(`${'('.repeat(40)}1${')'.repeat(40)}`).ok).toBe(false);
    expect(parseFormula(`${'('.repeat(10)}1${')'.repeat(10)}`).ok).toBe(true);
  });

  it('lists the KPIs a formula uses', () => {
    const p = parseFormula('revenueCents - refundCents + max(revenueCents, 0)');
    expect(p.ok && p.refs).toEqual(['revenueCents', 'refundCents']);
    expect(unknownKpiRefs('revenueCents + mine + theirs', ['mine'])).toEqual(['theirs']);
  });
});

describe('formula KPIs together', () => {
  it('works them out after the KPIs they use, whatever the order given', () => {
    const values = computeKpis({ revenueCents: 1_000, refundCents: 100, purchases: 4 }, [
      { key: 'perPurchase', formula: 'netSales / purchases' },
      { key: 'netSales', formula: 'revenueCents - refundCents' },
    ]);
    expect(values.netSales).toBe(900);
    expect(values.perPurchase).toBe(225);
  });

  it('finds unknown KPIs and loops; the rest still work', () => {
    const checked = checkFormulaKpis([
      { key: 'a', formula: 'b + 1' },
      { key: 'b', formula: 'a + 1' },
      { key: 'selfish', formula: 'selfish * 2' },
      { key: 'typo', formula: 'clickz + 1' },
      { key: 'usesTypo', formula: 'typo * 2' },
      { key: 'fine', formula: 'clicks * 2' },
      { key: 'clicks', formula: '1' },
      { key: 'broken', formula: '1 +' },
    ]);
    expect(checked.errors.a).toMatch(/uses itself: .*a/);
    expect(checked.errors.b).toMatch(/uses itself/);
    expect(checked.errors.selfish).toBe('uses itself: selfish → selfish');
    expect(checked.errors.typo).toBe('unknown KPI "clickz"');
    expect(checked.errors.usesTypo).toBe('uses "typo", which has a problem');
    expect(checked.errors.clicks).toBe('"clicks" is a built-in KPI');
    expect(checked.errors.broken).toMatch(/ends too early \(at character 4\)/);
    expect(checked.order.map((o) => o.key)).toEqual(['fine']);
    const values = computeKpis({ clicks: 3 }, checked);
    expect(values).toMatchObject({ clicks: 3, fine: 6, a: null, typo: null });
  });
});
