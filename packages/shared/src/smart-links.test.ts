import { describe, expect, it } from 'vitest';
import {
  describeConditions,
  pickWeighted,
  preferredLanguage,
  routeVisitor,
  type SmartRule,
  smartRulesProblem,
  weightShare,
} from './smart-links';

const t = (name: string, weight = 1) => ({ name, weight });
const rule = (
  id: string,
  c: Partial<{ countries: string[]; devices: string[]; languages: string[] }>,
  ...targets: ReturnType<typeof t>[]
): SmartRule<ReturnType<typeof t>> => ({ id, countries: [], devices: [], languages: [], ...c, targets });
const visitor = (country: string | null, device = 'desktop', language: string | null = 'en') => ({
  country,
  device,
  language,
});

describe('smart link routing (TRK-11)', () => {
  const rules = [
    rule('de-phone', { countries: ['DE', 'AT'], devices: ['mobile'] }, t('de-mobile')),
    rule('de', { countries: ['DE', 'AT'] }, t('de')),
    rule('ar', { languages: ['ar'] }, t('ar')),
    rule('rest', {}, t('a', 3), t('b', 1)),
  ];
  const at = (v: ReturnType<typeof visitor>, point = 0) => routeVisitor(rules, v, () => point)?.target.name;

  it('uses the first rule whose conditions all match', () => {
    expect(at(visitor('DE', 'mobile'))).toBe('de-mobile');
    expect(at(visitor('DE', 'desktop'))).toBe('de');
    expect(at(visitor('AE', 'desktop', 'ar'))).toBe('ar');
    expect(at(visitor('DE', 'desktop', 'ar'))).toBe('de');
    expect(at(visitor('GB'))).toBe('a');
  });

  it('does not match a rule that asks for something unknown about the visitor', () => {
    expect(at(visitor(null, 'mobile', null))).toBe('a');
  });

  it('splits by weight', () => {
    expect(at(visitor('GB'), 0.74)).toBe('a');
    expect(at(visitor('GB'), 0.76)).toBe('b');
    expect(at(visitor('GB'), 1)).toBe('b');
    expect(pickWeighted([t('x', 0), t('y', 2)], 0)?.name).toBe('y');
    expect(pickWeighted([t('x', 0)], 0.5)).toBeNull();
    const counts = { a: 0, b: 0 } as Record<string, number>;
    for (let i = 0; i < 1000; i++) counts[at(visitor('GB'), i / 1000) as string] += 1;
    expect(counts).toEqual({ a: 750, b: 250 });
  });

  it('leaves out pages that cannot be used, and passes over a rule left with none', () => {
    const to = (bad: string[], v: ReturnType<typeof visitor>) =>
      routeVisitor(
        rules,
        v,
        () => 0.1,
        (x) => !bad.includes(x.name),
      )?.target.name;
    expect(to(['a'], visitor('GB'))).toBe('b');
    expect(to(['de-mobile'], visitor('DE', 'mobile'))).toBe('de');
    expect(to(['a', 'b'], visitor('GB'))).toBeUndefined();
  });
});

describe('preferredLanguage', () => {
  it.each([
    ['de-AT,de;q=0.9,en;q=0.7', 'de'],
    ['en;q=0.5, fr-CA', 'fr'],
    ['*', null],
    ['', null],
    [undefined, null],
    ['nb-NO,no;q=0.9', 'no'],
    ['iw', 'he'],
    ['fil-PH,en;q=0.5', 'tl'],
    ['en;q=0,ar', 'ar'],
    ['en;q=abc,es;q=0.1', 'es'],
  ])('%s → %s', (header, code) => {
    expect(preferredLanguage(header)).toBe(code);
  });
});

describe('smartRulesProblem', () => {
  it('asks for pages, shares, and a rule for everyone only at the end', () => {
    expect(smartRulesProblem([])).toMatch(/at least one rule/);
    expect(smartRulesProblem([rule('a', {})])).toMatch(/needs a page/);
    expect(smartRulesProblem([rule('a', {}, t('x', 0))])).toMatch(/share above 0/);
    expect(smartRulesProblem([rule('a', {}, t('x')), rule('b', { countries: ['DE'] }, t('y'))])).toMatch(
      /Rule 1 matches everyone/,
    );
    expect(smartRulesProblem([rule('b', { countries: ['DE'] }, t('y')), rule('a', {}, t('x'))])).toBeNull();
    expect(smartRulesProblem([rule('b', { countries: ['DE'] }, t('y'))])).toBeNull();
  });
});

describe('describing rules', () => {
  const name = (c: string) => ({ DE: 'Germany', AT: 'Austria' })[c] ?? c;
  it('puts the conditions in words', () => {
    expect(
      describeConditions({ countries: ['DE', 'AT'], devices: ['mobile'], languages: ['de'] }, name),
    ).toBe('Germany, Austria · Phone · German');
    expect(describeConditions({ countries: [], devices: [], languages: [] }, name)).toBe('Everyone else');
    expect(describeConditions({ countries: [], devices: [], languages: [] }, name, true)).toBe('Everyone');
    expect(
      describeConditions({ countries: ['A', 'B', 'C', 'D', 'E'], devices: [], languages: [] }, name),
    ).toBe('A, B, C and 2 more');
  });
  it('works out shares', () => {
    const all = [{ weight: 3 }, { weight: 1 }];
    expect(weightShare(3, all)).toBe(0.75);
    expect(weightShare(1, [{ weight: 0 }])).toBe(0);
  });
});
