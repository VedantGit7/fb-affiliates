import { describe, expect, it } from 'vitest';
import {
  broadcastLinkProblem,
  describeSegment,
  EVERY_ACTIVE_PARTNER,
  parseBroadcastContent,
  parseSegment,
  textFor,
} from './broadcasts';

const rule = { measure: 'netSalesCents', days: 30, op: 'gte', value: 50_000 };

describe('segments', () => {
  it('takes a full one and drops repeats', () => {
    const r = parseSegment({
      statuses: ['ACTIVE', 'ACTIVE'],
      groupIds: ['g1', 'none'],
      tags: ['vip'],
      countries: ['ES'],
      managerIds: [],
      rules: [rule],
      junk: 1,
    });
    expect(r).toEqual({
      segment: {
        statuses: ['ACTIVE'],
        groupIds: ['g1', 'none'],
        tags: ['vip'],
        countries: ['ES'],
        managerIds: [],
        rules: [rule],
      },
    });
  });

  it.each([
    ['nobody', {}],
    ['rejected partners', { statuses: ['REJECTED'] }],
    ['a list that is not one', { statuses: ['ACTIVE'], tags: 'vip' }],
    ['a country that does not exist', { statuses: ['ACTIVE'], countries: ['ZZ'] }],
    ['an unknown measure', { statuses: ['ACTIVE'], rules: [{ ...rule, measure: 'constructor' }] }],
    ['any number of days', { statuses: ['ACTIVE'], rules: [{ ...rule, days: 31 }] }],
    ['no number', { statuses: ['ACTIVE'], rules: [{ ...rule, value: null }] }],
    ['too many rules', { statuses: ['ACTIVE'], rules: Array(6).fill(rule) }],
    ['nothing at all', null],
  ])('refuses %s', (_name, input) => {
    expect(parseSegment(input)).toHaveProperty('error');
  });

  it('says who it is in words', () => {
    expect(describeSegment(EVERY_ACTIVE_PARTNER)).toBe('Active partners');
    expect(
      describeSegment(
        {
          ...EVERY_ACTIVE_PARTNER,
          statuses: ['ACTIVE', 'PENDING'],
          groupIds: ['g1', 'none'],
          countries: ['ES'],
          rules: [rule as never, { measure: 'sales', days: 0, op: 'lte', value: 3 }],
        },
        { groups: { g1: 'Gold' } },
      ),
    ).toBe(
      'Active or pending partners, in Gold or no group, from Spain, with net sales at least $500 in the last 30 days, with sales (number) at most 3 in total',
    );
  });
});

describe('texts', () => {
  const en = { subject: ' Hello\n{firstName} ', body: 'One\r\n\r\nTwo', actionLabel: 'See' };
  it('cleans them and drops empty languages', () => {
    expect(parseBroadcastContent({ en, es: { subject: '', body: ' ' } }, '/affiliate')).toEqual({
      content: { en: { subject: 'Hello {firstName}', body: 'One\n\nTwo', actionLabel: 'See' } },
    });
  });
  it('needs English, every part, known placeholders and languages', () => {
    const error = (input: unknown, url: string | null = null) => {
      const r = parseBroadcastContent(input, url);
      return 'error' in r ? r.error : null;
    };
    expect(error({ es: en })).toMatch(/English/);
    expect(error({ en: { subject: 'x' } })).toMatch(/write the message/);
    expect(error({ en: { subject: 'x', body: 'y' } }, '/affiliate')).toMatch(/button/);
    expect(error({ en: { subject: 'x', body: '{email}' } })).toMatch(/\{email\}/);
    expect(error({ en, xx: en })).toMatch(/Not a language/);
    expect(error({ en, es: { subject: 'x'.repeat(151), body: 'y' } })).toMatch(/Español.*150/);
  });
  it('keeps an unfinished draft, but not a wrong one', () => {
    expect(parseBroadcastContent({}, null, true)).toEqual({ content: { en: { subject: '', body: '' } } });
    expect(parseBroadcastContent({ en: { body: '{oops}' } }, null, true)).toHaveProperty('error');
  });
  it('falls back to English', () => {
    const content = { en: { subject: 'a', body: 'b' }, es: { subject: 'c', body: 'd' } };
    expect(textFor(content, 'es').text.subject).toBe('c');
    expect(textFor(content, 'de')).toEqual({ locale: 'en', text: content.en });
    expect(textFor(content, 'constructor').locale).toBe('en');
  });
  it.each([
    ['/affiliate', true],
    ['/affiliate/creatives?kind=banner', true],
    ['https://fundedbeyond.com/offer?x=1', true],
    ['http://fundedbeyond.com', false],
    ['//evil.example', false],
    ['/admin', false],
    ['/affiliate/../admin', false],
    ['javascript:alert(1)', false],
    ['https://user:pw@evil.example', false],
  ])('button address %s: %s', (url, ok) => {
    expect(broadcastLinkProblem(url) === null).toBe(ok);
  });
});
