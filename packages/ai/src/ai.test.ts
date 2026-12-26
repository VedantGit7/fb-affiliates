import { describe, expect, it } from 'vitest';
import { allowedNumbers, display, type Facts, figure } from './facts';
import { checkNumbers, numbersIn } from './numbers';
import { citedRows, emailsIn, Placeholders } from './placeholders';
import { aiProvider, costMillicents, estimateMillicents } from './provider';

const facts: Facts = {
  report: 'countries',
  title: 'Countries',
  period: { label: 'Last month', from: '2026-11-01', to: '2026-11-30' },
  previousPeriod: { label: 'The month before', from: '2026-10-01', to: '2026-10-31' },
  figures: [
    figure({ key: 'firstPurchases', label: 'First purchases', kind: 'count' }, 70, 100),
    figure({ key: 'netRevenueCents', label: 'Net sales', kind: 'money' }, 1_234_56, 1_500_00),
    figure({ key: 'conversionRate', label: 'Conversion', kind: 'rate' }, 0.0425, 0.031),
  ],
  rows: [{ ref: 'R1', keys: { country: 'ES' }, values: { 'First purchases': '40', 'Net sales': '$800.00' } }],
  rowsTotal: 12,
};
const allowed = allowedNumbers(facts);

describe('figures', () => {
  it('writes each kind as the AI must copy it', () => {
    expect(display(123456, 'money')).toBe('$1,234.56');
    expect(display(-500, 'money')).toBe('-$5.00');
    expect(display(0.1234, 'rate')).toBe('12.3%');
    expect(display(1234, 'count')).toBe('1,234');
  });
  it('works out the change against the period before', () => {
    expect(facts.figures[0]).toMatchObject({
      display: '70',
      previousDisplay: '100',
      change: '-30.0%',
      difference: '-30',
    });
    expect(facts.figures[1]?.change).toBe('-17.7%');
    expect(facts.figures[2]?.change).toBe('+1.2 percentage points');
  });
});

describe('the number check', () => {
  it('passes a text that only uses the figures', () => {
    const r = checkNumbers(
      'First purchases fell 30% to 70 in Last month (2026-11-01 to 2026-11-30), mainly from {{PARTNER_1}} in ES [R1] with 40 and $800.00. Net sales were $1,234.56, conversion 4.3% (+1.2 percentage points).',
      allowed,
    );
    expect(r.wrong).toEqual([]);
    expect(r.ok).toBe(true);
  });
  it('accepts a figure rounded to fewer decimals', () => {
    expect(checkNumbers('Net sales were about $1,235.', allowed).ok).toBe(true);
    expect(checkNumbers('Conversion was 4%.', allowed).ok).toBe(true);
  });
  it('fails a made-up number, a sum of its own and a wrong unit', () => {
    expect(checkNumbers('First purchases fell 35%.', allowed).wrong).toEqual(['35%']);
    expect(checkNumbers('Together $2,034.56 in sales.', allowed).ok).toBe(false);
    expect(checkNumbers('70% of traders', allowed).ok).toBe(false);
    expect(checkNumbers('$70 in sales', allowed).ok).toBe(false);
    expect(checkNumbers('Net sales were $1,234.57.', allowed).ok).toBe(false);
  });
  it('does not read placeholders, row citations or parts of words as numbers', () => {
    expect(numbersIn('{{PARTNER_12}} [R3] 10K Two-Step v2')).toEqual([]);
    expect(numbersIn('on 2026-11-03').map((n) => n.value)).toEqual([2026]);
  });
});

describe('placeholders', () => {
  it('hides names and puts them back, and flags ones never sent', () => {
    const p = new Placeholders();
    expect(p.add('PARTNER', 'Acme Media')).toBe('{{PARTNER_1}}');
    expect(p.add('PARTNER', 'Acme Media')).toBe('{{PARTNER_1}}');
    expect(p.add('SUB', 'tiktok')).toBe('{{SUB_1}}');
    expect(p.scrub('Ann ann@example.com')).toBe('Ann {{EMAIL_1}}');
    const r = p.restore('{{PARTNER_1}} via {{SUB_1}} and {{PARTNER_9}}');
    expect(r.text).toBe('Acme Media via tiktok and {{PARTNER_9}}');
    expect(r.unknown).toEqual(['{{PARTNER_9}}']);
    expect(citedRows('see [R2] and [R1], [R2]')).toEqual([1, 2]);
    expect(emailsIn('write to bob@x.io')).toEqual(['bob@x.io']);
  });
});

describe('provider', () => {
  it('refuses live use unless switched on, and a simulator that is not on this server', () => {
    expect(() => aiProvider('anthropic', {})).toThrow(/switched off/);
    expect(() => aiProvider('anthropic', { AI_ALLOW_LIVE: 'true' })).toThrow(/No API key/);
    expect(() => aiProvider('simulator', { AI_SIMULATOR_URL: 'https://api.example.com' })).toThrow(
      /on this server/,
    );
    expect(aiProvider('simulator', {}).kind).toBe('simulator');
  });
  it('counts the cost in thousandths of a cent', () => {
    // 1M input tokens at $4 and 100k output at $20 = $6.00
    expect(
      costMillicents(
        { inputTokens: 1_000_000, outputTokens: 100_000 },
        { inputCents: 400, outputCents: 2000 },
      ),
    ).toBe(600_000);
    expect(
      estimateMillicents({ system: 'x'.repeat(300), user: '' }, { inputCents: 400, outputCents: 2000 }),
    ).toBe(8040);
  });
});
