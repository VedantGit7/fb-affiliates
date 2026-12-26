import { describe, expect, it } from 'vitest';
import {
  advertiserInvoiceNumber,
  answerText,
  capFull,
  capReached,
  checkAnswers,
  checkFieldValues,
  countryAllowed,
  fieldsProblem,
  invoiceOpenCents,
  landingProblem,
  linkPatternProblem,
  marginCents,
  matchGoal,
  needsAccess,
  nextInvoiceSeq,
  type OfferQuestion,
  offerLink,
  payoutCents,
  pickLanding,
  portalTextsProblem,
  questionsProblem,
  readAdvertiserInvoiceSettings,
  readAdvertiserSees,
  readFields,
  readPortalTexts,
  readQuestions,
  readShows,
  readStatuses,
  refundedShare,
  statusesProblem,
  textIn,
} from './offers';

describe('payouts and margin (NET-4)', () => {
  it('pays a fixed amount or a percentage of the net sale', () => {
    expect(payoutCents('FIXED', 25, null)).toBe(2500);
    expect(payoutCents('FIXED', 12.345, 1000)).toBe(1235);
    expect(payoutCents('PERCENT', 10, 9999)).toBe(1000);
    expect(payoutCents('PERCENT', 10, null)).toBe(0);
    expect(payoutCents('PERCENT', 10, -500)).toBe(0);
    expect(payoutCents('FIXED', 0, 1000)).toBe(0);
  });

  it('always adds up: advertiser = partner + overrides + margin', () => {
    for (const [adv, partner, over] of [
      [5000, 3000, 300],
      [1000, 1200, 0],
      [0, 0, 0],
      [777, 333, 111],
    ] as const) {
      const m = {
        advertiserCents: adv,
        advertiserReversedCents: 0,
        partnerCents: partner,
        partnerReversedCents: 0,
        overrideCents: over,
        overrideReversedCents: 0,
      };
      expect(m.partnerCents + m.overrideCents + marginCents(m)).toBe(adv);
    }
  });

  it('takes back the same share of every amount on a refund', () => {
    expect(refundedShare(5000, 5000, 10000)).toBe(2500);
    expect(refundedShare(5000, 20000, 10000)).toBe(5000);
    expect(refundedShare(5000, 1, null)).toBe(5000);
    expect(refundedShare(5000, 0, null)).toBe(0);
    expect(refundedShare(0, 100, 100)).toBe(0);
    const m = {
      advertiserCents: 5000,
      advertiserReversedCents: refundedShare(5000, 4000, 10000),
      partnerCents: 3000,
      partnerReversedCents: refundedShare(3000, 4000, 10000),
      overrideCents: 300,
      overrideReversedCents: refundedShare(300, 4000, 10000),
    };
    expect(marginCents(m)).toBe(3000 - 1800 - 180);
  });
});

describe('goals (NET-5)', () => {
  const goals = [
    { id: 'g1', key: 'signup', eventType: 'SIGNUP', firstOnly: true, isActive: true, sortOrder: 0 },
    { id: 'g2', key: 'ftd', eventType: 'PURCHASE', firstOnly: true, isActive: true, sortOrder: 1 },
    { id: 'g3', key: 'rebuy', eventType: 'PURCHASE', firstOnly: false, isActive: true, sortOrder: 2 },
    { id: 'g4', key: 'funded', eventType: 'FUNDED', firstOnly: true, isActive: false, sortOrder: 3 },
  ];
  it('picks the named goal or the first one of the event type', () => {
    expect(matchGoal(goals, { type: 'SIGNUP' }, new Set())).toMatchObject({ goal: { id: 'g1' } });
    expect(matchGoal(goals, { type: 'PURCHASE' }, new Set())).toMatchObject({ goal: { id: 'g2' } });
    expect(matchGoal(goals, { type: 'PURCHASE', goalKey: 'rebuy' }, new Set())).toMatchObject({
      goal: { id: 'g3' },
    });
  });
  it('pays a first-only goal once per trader, then moves on', () => {
    expect(matchGoal(goals, { type: 'PURCHASE' }, new Set(['g2']))).toMatchObject({ goal: { id: 'g3' } });
    expect(matchGoal(goals, { type: 'SIGNUP' }, new Set(['g1'])).goal).toBeNull();
    expect(matchGoal(goals, { type: 'PURCHASE', goalKey: 'ftd' }, new Set(['g2'])).goal).toBeNull();
  });
  it('refuses unknown, inactive and mismatched goals', () => {
    expect(matchGoal(goals, { type: 'FUNDED' }, new Set()).goal).toBeNull();
    expect(matchGoal(goals, { type: 'PURCHASE', goalKey: 'nope' }, new Set()).goal).toBeNull();
    expect(matchGoal(goals, { type: 'SIGNUP', goalKey: 'ftd' }, new Set()).goal).toBeNull();
  });
});

describe('caps', () => {
  it('stops at the daily, monthly or budget cap', () => {
    const used = { today: 4, month: 9, monthAdvertiserCents: 9000 };
    expect(capReached({ dailyCap: null, monthlyCap: null, monthlyBudgetCents: null }, used, 500)).toBeNull();
    expect(capReached({ dailyCap: 4, monthlyCap: null, monthlyBudgetCents: null }, used, 500)).toMatch(
      /daily/,
    );
    expect(capReached({ dailyCap: 5, monthlyCap: 9, monthlyBudgetCents: null }, used, 500)).toMatch(
      /monthly cap/,
    );
    expect(capReached({ dailyCap: null, monthlyCap: null, monthlyBudgetCents: 9400 }, used, 500)).toMatch(
      /budget/,
    );
    expect(capReached({ dailyCap: null, monthlyCap: null, monthlyBudgetCents: 9500 }, used, 500)).toBeNull();
    expect(capFull({ dailyCap: 4, monthlyCap: null, monthlyBudgetCents: null }, used)).toBe(true);
    expect(capFull({ dailyCap: 5, monthlyCap: 10, monthlyBudgetCents: 9001 }, used)).toBe(false);
  });
});

describe('links (NET-2)', () => {
  it('checks patterns', () => {
    expect(linkPatternProblem('{landing}?cid={click_id}&aff={partner_id}')).toBeNull();
    expect(linkPatternProblem('https://adv.example/t?c={click_id}')).toBeNull();
    expect(linkPatternProblem('{landing}?x={secret}')).toMatch(/not a macro/);
    expect(linkPatternProblem('{landing}?x={click_id')).toMatch(/brace/);
    expect(linkPatternProblem('http://adv.example')).toMatch(/starts with/);
    expect(linkPatternProblem('javascript:alert(1)')).toMatch(/starts with/);
    expect(linkPatternProblem('{landing}evil.example')).toMatch(/After/);
    expect(linkPatternProblem('')).toMatch(/Give/);
  });
  it('fills macros, encoding every value', () => {
    expect(
      offerLink('{landing}?cid={click_id}&s={sub1}&c={country}', 'https://adv.example/es', {
        click_id: 'c1',
        sub1: 'a&b=c',
        country: 'ES',
      }),
    ).toBe('https://adv.example/es?cid=c1&s=a%26b%3Dc&c=ES');
    expect(offerLink('{landing}?cid={click_id}', 'https://adv.example/?ref=1', { click_id: 'x' })).toBe(
      'https://adv.example/?ref=1&cid=x',
    );
    expect(offerLink('{landing}', 'https://adv.example', {})).toBe('https://adv.example');
    expect(offerLink('https://t.example/?c={click_id}&s={sub2}', '', { click_id: 'z' })).toBe(
      'https://t.example/?c=z&s=',
    );
  });
  it('picks the landing page for the visitor’s language', () => {
    const pages = [
      { language: 'default', url: 'https://a.example/en' },
      { language: 'es', url: 'https://a.example/es' },
      { language: 'de', url: 'https://a.example/de' },
    ];
    expect(pickLanding(pages, 'es-ES,es;q=0.9,en;q=0.8')?.url).toBe('https://a.example/es');
    expect(pickLanding(pages, 'fr-FR,de;q=0.5')?.url).toBe('https://a.example/de');
    expect(pickLanding(pages, 'fr')?.url).toBe('https://a.example/en');
    expect(pickLanding(pages, null)?.url).toBe('https://a.example/en');
    expect(pickLanding([], 'es')).toBeNull();
  });
  it('checks landing pages and countries', () => {
    expect(landingProblem('https://a.example/x')).toBeNull();
    expect(landingProblem('http://a.example')).toMatch(/https/);
    expect(landingProblem('https://u:p@a.example')).toMatch(/password/);
    expect(landingProblem('nope')).toMatch(/not a web/);
    expect(countryAllowed([], null)).toBe(true);
    expect(countryAllowed(['ES', 'MX'], 'es')).toBe(true);
    expect(countryAllowed(['ES'], 'FR')).toBe(false);
    expect(countryAllowed(['ES'], null)).toBe(false);
  });
});

describe('the brand’s lists (editable)', () => {
  it('checks statuses and falls back to the examples', () => {
    expect(statusesProblem([{ key: 'a', label: 'A', active: false }])).toMatch(/At least one/);
    expect(
      statusesProblem([
        { key: 'a', label: 'A', active: true },
        { key: 'a', label: 'B', active: false },
      ]),
    ).toMatch(/same key/);
    expect(statusesProblem([{ key: 'A b', label: 'A', active: true }])).toMatch(/lower-case/);
    expect(statusesProblem([{ key: 'a', label: 'A', active: true, extra: 1 }])).not.toBeNull();
    expect(readStatuses(null).map((s) => s.key)).toEqual(['active', 'paused', 'closed']);
    expect(readStatuses([{ key: 'live', label: 'Live', active: true }])[0]?.label).toBe('Live');
  });
  it('checks field definitions and values', () => {
    expect(fieldsProblem([{ key: 'tier', label: 'Tier', type: 'select', required: false }])).toMatch(
      /choices/,
    );
    expect(fieldsProblem([{ key: 'x', label: 'X', type: 'colour', required: false }])).toMatch(/type/);
    expect(readFields('nonsense')).toEqual([]);
    const fields = readFields([
      { key: 'tax_id', label: 'Tax ID', type: 'text', required: true },
      { key: 'terms', label: 'Payment terms', type: 'number', required: false },
      { key: 'since', label: 'Since', type: 'date', required: false },
      { key: 'tier', label: 'Tier', type: 'select', options: ['A', 'B'], required: false },
    ]);
    expect(checkFieldValues(fields, {})).toEqual({ ok: false, error: 'Tax ID is required' });
    expect(
      checkFieldValues(fields, { tax_id: ' X1 ', terms: '30', since: '2026-01-02', tier: 'B', junk: 1 }),
    ).toEqual({
      ok: true,
      values: { tax_id: 'X1', terms: 30, since: '2026-01-02', tier: 'B' },
    });
    expect(checkFieldValues(fields, { tax_id: 'x', terms: 'abc' }).ok).toBe(false);
    expect(checkFieldValues(fields, { tax_id: 'x', since: '02/01/2026' }).ok).toBe(false);
    expect(checkFieldValues(fields, { tax_id: 'x', tier: 'C' }).ok).toBe(false);
  });
});

describe('offers in the partner portal (NET-3)', () => {
  const questions: OfferQuestion[] = [
    { key: 'site', label: { en: 'Website', es: 'Web' }, type: 'text', required: true },
    { key: 'ads', label: { en: 'Paid ads?' }, type: 'yes_no', required: false },
    {
      key: 'traffic',
      label: { en: 'Traffic' },
      type: 'select',
      options: [{ en: 'Social', es: 'Redes' }, { en: 'Search' }],
      required: true,
    },
  ];

  it('reads texts per language, with English when a language is empty', () => {
    expect(textIn({ en: 'Hello', es: 'Hola' }, 'es')).toBe('Hola');
    expect(textIn({ en: 'Hello', es: '  ' }, 'es')).toBe('Hello');
    expect(textIn(null, 'es')).toBe('');
    expect(readPortalTexts({ title: { en: 'x'.repeat(121) }, terms: { es: 'T' } })).toEqual({
      title: {},
      description: {},
      terms: { es: 'T' },
    });
    expect(portalTextsProblem({ title: { en: 'ok' } })).toBeNull();
    expect(portalTextsProblem({ title: { en: 'x'.repeat(121) } })).toMatch(/title/i);
    expect(portalTextsProblem([])).toBeTruthy();
  });

  it('shows everything unless staff turn it off', () => {
    expect(readShows({})).toEqual({
      payouts: true,
      countries: true,
      caps: true,
      category: true,
      landing: true,
    });
    expect(readShows({ landing: false }).landing).toBe(false);
  });

  it('checks the questions staff write', () => {
    expect(questionsProblem(questions)).toBeNull();
    expect(questionsProblem([{ ...questions[0], label: { es: 'Web' } }])).toMatch(/English/);
    expect(questionsProblem([questions[0], questions[0]])).toMatch(/twice/);
    expect(questionsProblem([{ ...questions[0], key: 'Bad Key' }])).toMatch(/key/);
    expect(questionsProblem([{ ...questions[2], options: [{ en: 'one' }] }])).toMatch(/2 to 30/);
    expect(
      questionsProblem(Array.from({ length: 21 }, (_, i) => ({ ...questions[0], key: `q${i}` }))),
    ).toMatch(/20/);
    expect(readQuestions('nonsense')).toEqual([]);
  });

  it('checks a partner’s answers and words them for staff', () => {
    expect(checkAnswers(questions, { traffic: 1 })).toMatchObject({ ok: false, key: 'site' });
    expect(checkAnswers(questions, { site: 'a', traffic: 2 })).toMatchObject({ ok: false, key: 'traffic' });
    expect(checkAnswers(questions, { site: 'a', traffic: 0, ads: 'yes' })).toMatchObject({
      ok: false,
      key: 'ads',
    });
    expect(checkAnswers(questions, { site: 'x'.repeat(2001), traffic: 0 })).toMatchObject({ ok: false });
    const ok = checkAnswers(questions, { site: ' me.example ', traffic: 1, ads: false, extra: 'dropped' });
    expect(ok).toEqual({ ok: true, answers: { site: 'me.example', traffic: 1, ads: false } });
    expect(answerText(questions[2] as never, 0)).toBe('Social');
    expect(answerText(questions[1] as never, false)).toBe('No');
    expect(answerText(questions[0] as never, undefined)).toBe('—');
  });

  it('lets partners promote an open public offer without asking', () => {
    expect(needsAccess({ visibility: 'PUBLIC', joining: 'OPEN' })).toBe(false);
    expect(needsAccess({ visibility: 'PUBLIC', joining: 'AUTO' })).toBe(true);
    expect(needsAccess({ visibility: 'PRIVATE', joining: 'OPEN' })).toBe(true);
  });
});

describe('advertiser accounts and invoices (NET-1, NET-6)', () => {
  it('reads what advertisers see, with the defaults for anything not set', () => {
    expect(readAdvertiserSees({})).toEqual({
      partner: 'code',
      country: true,
      refused: true,
      caps: true,
      trader: true,
    });
    expect(readAdvertiserSees({ partner: 'name', trader: false })).toMatchObject({
      partner: 'name',
      trader: false,
    });
    expect(readAdvertiserSees({ partner: 'everything' }).partner).toBe('code');
  });

  it('numbers invoices per year without gaps, from the first number staff set', () => {
    expect(readAdvertiserInvoiceSettings({})).toMatchObject({ prefix: 'ADV', startAt: 1, termsDays: 14 });
    expect(readAdvertiserInvoiceSettings({ prefix: 'bad prefix!' }).prefix).toBe('ADV');
    expect(advertiserInvoiceNumber('NET', 2026, 7)).toBe('NET-2026-0007');
    expect(nextInvoiceSeq('NET', 2026, [], 7)).toBe(7);
    expect(nextInvoiceSeq('NET', 2026, ['NET-2026-0007', 'NET-2026-0008', 'ADV-2026-0050'], 1)).toBe(9);
    // A new year starts again
    expect(nextInvoiceSeq('NET', 2027, ['NET-2026-0008'], 1)).toBe(1);
  });

  it('works out what is open', () => {
    expect(invoiceOpenCents({ totalCents: 1000, paidCents: 300, status: 'ISSUED' })).toBe(700);
    expect(invoiceOpenCents({ totalCents: 1000, paidCents: 0, status: 'VOID' })).toBe(0);
    expect(invoiceOpenCents({ totalCents: 1000, paidCents: 1000, status: 'PAID' })).toBe(0);
  });
});
