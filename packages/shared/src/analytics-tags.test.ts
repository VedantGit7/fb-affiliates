import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_PROVIDERS,
  type AnalyticsSettings,
  analyticsProblem,
  type PageView,
  pageAddress,
  referrerOrigin,
} from './analytics-tags';

const own = 'https://partners.test';
const view: PageView = {
  url: `${own}/register?utm_source=news`,
  referrer: 'https://blog.test/',
  title: 'Join',
  visitor: 'aB3_xyz-0123456789',
  ip: '203.0.113.0',
  userAgent: 'Mozilla/5.0',
  at: new Date('2026-12-12T10:00:00Z'),
};

describe('pageAddress', () => {
  it('keeps the page and utm_ values, drops the rest', () => {
    expect(pageAddress(own, '/register', '?utm_source=news&ref=JOE&email=a@b.c&token=x')).toBe(
      `${own}/register?utm_source=news`,
    );
    expect(pageAddress(own, '/login', '?utm_campaign=me@example.com&next=/admin')).toBe(`${own}/login`);
    expect(pageAddress(own, '/affiliate/')).toBe(`${own}/affiliate`);
  });
  it('hides IDs in the path', () => {
    expect(pageAddress(own, '/affiliate/payouts/cmx1a2b3c4d5e6f7g8h9')).toBe(`${own}/affiliate/payouts/id`);
    expect(pageAddress(own, '/affiliate/x/42')).toBe(`${own}/affiliate/x/id`);
    expect(pageAddress(own, '/affiliate/promo-codes')).toBe(`${own}/affiliate/promo-codes`);
  });
  it('never counts the back office, pages with codes, or anything odd', () => {
    for (const p of [
      '/admin',
      '/admin/partners',
      '/reset-password',
      '/account/security',
      '/affiliates',
      '/api/v1/me',
      '//evil.test/affiliate',
      'https://evil.test/',
      '/affiliate/../admin',
      '/affiliate/%2E%2e/admin',
      '',
    ])
      expect(pageAddress(own, p), p).toBeNull();
  });
});

it('referrerOrigin names other sites only', () => {
  expect(referrerOrigin('https://blog.test/post?id=1', own)).toBe('https://blog.test/');
  expect(referrerOrigin(`${own}/login`, own)).toBe('');
  expect(referrerOrigin('android-app://x', own)).toBe('');
  expect(referrerOrigin('junk', own)).toBe('');
});

describe('the providers', () => {
  const ga: AnalyticsSettings = {
    provider: 'ga4',
    siteId: 'G-ABCD1234',
    host: 'https://www.google-analytics.com',
    secret: 's&1',
  };
  it('Google Analytics: a page view, with advertising denied', () => {
    const r = ANALYTICS_PROVIDERS.ga4.request(view, ga);
    expect(r.url).toBe(
      'https://www.google-analytics.com/mp/collect?measurement_id=G-ABCD1234&api_secret=s%261',
    );
    const b = JSON.parse(r.body);
    expect(b.client_id).toMatch(/^\d+\.\d+$/);
    expect(b.consent).toEqual({ ad_user_data: 'DENIED', ad_personalization: 'DENIED' });
    expect(b.events[0]).toMatchObject({
      name: 'page_view',
      params: { page_location: view.url, page_referrer: 'https://blog.test/' },
    });
    expect(r.body).not.toContain('203.0.113');
    expect(ANALYTICS_PROVIDERS.ga4.test?.(view, ga).url).toContain('/debug/mp/collect');
    expect(ANALYTICS_PROVIDERS.ga4.testProblem?.('{"validationMessages":[{"description":"No"}]}')).toBe('No');
    expect(ANALYTICS_PROVIDERS.ga4.testProblem?.('{"validationMessages":[]}')).toBeNull();
  });
  it('Plausible: the event with the shortened address', () => {
    const r = ANALYTICS_PROVIDERS.plausible.request(view, {
      provider: 'plausible',
      siteId: 'partners.test',
      host: 'https://plausible.io',
    });
    expect(r.url).toBe('https://plausible.io/api/event');
    expect(r.headers['x-forwarded-for']).toBe('203.0.113.0');
    expect(JSON.parse(r.body)).toEqual({
      name: 'pageview',
      domain: 'partners.test',
      url: view.url,
      referrer: 'https://blog.test/',
    });
  });
  it('Matomo: the token in the body, the address only with it', () => {
    const s: AnalyticsSettings = { provider: 'matomo', siteId: '3', host: 'https://m.test' };
    const without = new URLSearchParams(ANALYTICS_PROVIDERS.matomo.request(view, s).body);
    expect(without.get('_id')).toMatch(/^[0-9a-f]{16}$/);
    expect(without.has('cip')).toBe(false);
    const r = ANALYTICS_PROVIDERS.matomo.request(view, { ...s, secret: 'tok' });
    expect(r.url).toBe('https://m.test/matomo.php');
    expect(Object.fromEntries(new URLSearchParams(r.body))).toMatchObject({
      token_auth: 'tok',
      cip: '203.0.113.0',
    });
  });
  it('settings are checked', () => {
    const bad = (s: Partial<AnalyticsSettings>) => analyticsProblem({ ...ga, ...s });
    expect(bad({})).toBeNull();
    expect(bad({ siteId: 'UA-1' })).toMatch(/G-/);
    expect(bad({ secret: '' })).toMatch(/API secret/);
    expect(bad({ host: 'https://evil.test' })).toMatch(/cannot use/);
    expect(bad({ host: 'nope' })).toMatch(/https/);
    const pl = { provider: 'plausible', siteId: 'a.test', secret: undefined } as const;
    expect(bad({ ...pl, host: 'http://a.test' })).toMatch(/https/);
    expect(bad({ ...pl, host: 'https://u:p@a.test' })).toMatch(/only the server/);
    expect(bad({ ...pl, host: 'https://a.test/?x=1' })).toMatch(/only the server/);
    expect(bad({ ...pl, host: 'https://a.test/stats' })).toBeNull();
    expect(analyticsProblem({ ...ga, host: 'http://127.0.0.1:4010/analytics' }, true)).toBeNull();
  });
});
