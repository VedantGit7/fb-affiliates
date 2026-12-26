import { describe, expect, it } from 'vitest';
import {
  APP_PAGE_PATHS,
  APPS_DEFAULTS,
  type AppsSettings,
  accountIdProblem,
  appsCsp,
  appsSettings,
  bestArticles,
  isBlockedPage,
  onChosenPage,
  privacyList,
  reaches,
  scriptAppsOn,
  simulatorScript,
  TOUR_TARGET,
  textIn,
} from './apps';

const SIM = 'http://127.0.0.1:4010';
const on = (o: Partial<AppsSettings> = {}): AppsSettings => ({
  ...APPS_DEFAULTS,
  chat: {
    ...APPS_DEFAULTS.chat,
    enabled: true,
    provider: 'crisp',
    accountId: '1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f',
    audiences: ['partners'],
    pages: ['/affiliate', '/affiliate/links'],
  },
  gtm: {
    ...APPS_DEFAULTS.gtm,
    enabled: true,
    containerId: 'GTM-ABC1234',
    extraOrigins: ['https://stats.example.com'],
    audiences: ['partners', 'team'],
    pages: ['/affiliate/reports'],
  },
  ...o,
});

describe('pages (APP-1)', () => {
  it('never offers the back office, sign-in or pages with payout details, documents or keys', () => {
    for (const p of [
      '/admin',
      '/admin/apps',
      '/login',
      '/account/security',
      '/affiliate/payouts',
      '/affiliate/payouts/new',
      '/affiliate/settings',
      '/affiliate/compliance',
      '/affiliate/api-keys',
      '/affiliate/postbacks',
      '/affiliate/team',
      '/api/affiliate/apps',
    ])
      expect(isBlockedPage(p), p).toBe(true);
    for (const p of APP_PAGE_PATHS) expect(isBlockedPage(p), p).toBe(false);
  });
  it('the dashboard is chosen only by itself; other pages with what is under them', () => {
    expect(onChosenPage('/affiliate', ['/affiliate'])).toBe(true);
    expect(onChosenPage('/affiliate/links', ['/affiliate'])).toBe(false);
    expect(onChosenPage('/affiliate/links/abc', ['/affiliate/links'])).toBe(true);
    expect(onChosenPage('/affiliate/linksx', ['/affiliate/links'])).toBe(false);
    expect(onChosenPage('/affiliate/payouts', ['/affiliate/payouts'])).toBe(false);
  });
});

describe('who gets an app', () => {
  const v = (kind: 'partners' | 'team' | 'staff', country: string | null = 'DE') => ({
    kind,
    country,
    impersonated: false,
  });
  it('by audience and country; no country chosen means everyone', () => {
    const r = { audiences: ['partners' as const], countries: [], pages: [] };
    expect(reaches(r, v('partners'))).toBe(true);
    expect(reaches(r, v('team'))).toBe(false);
    expect(reaches({ ...r, countries: ['ES'] }, v('partners'))).toBe(false);
    expect(reaches({ ...r, countries: ['ES'] }, v('partners', 'ES'))).toBe(true);
    expect(reaches({ ...r, countries: ['ES'] }, v('partners', null))).toBe(false);
  });
});

describe('the content security policy', () => {
  it('adds nothing with every app off, and nothing on pages where none runs', () => {
    expect(appsCsp(APPS_DEFAULTS, '/affiliate', true, SIM)).toEqual({});
    expect(appsCsp(on(), '/affiliate/creatives', true, SIM)).toEqual({});
    expect(appsCsp(on(), '/affiliate/payouts', true, SIM)).toEqual({});
  });
  it('a switched-on app without its ID does not run', () => {
    expect(scriptAppsOn(on({ chat: { ...on().chat, accountId: '' } }), '/affiliate')).toEqual([]);
  });
  it('live: only the providers of the apps on that page, and the tag manager’s own addresses', () => {
    const chat = appsCsp(on(), '/affiliate', true, SIM);
    expect(chat['script-src']).toContain('https://client.crisp.chat');
    expect(JSON.stringify(chat)).not.toContain('googletagmanager');
    const gtm = appsCsp(on(), '/affiliate/reports', true, SIM);
    expect(gtm['script-src']).toEqual(['https://www.googletagmanager.com', 'https://stats.example.com']);
    expect(JSON.stringify(gtm)).not.toContain('crisp');
  });
  it('not live: only the local simulator', () => {
    const x = appsCsp(on(), '/affiliate', false, SIM);
    expect(x['script-src']).toEqual([SIM]);
    expect(JSON.stringify(x)).not.toContain('https://');
  });
  it('the simulator stands in for each script', () => {
    expect(simulatorScript(`${SIM}/apps/`, 'crisp', 'x')).toBe(`${SIM}/apps/crisp/l.js`);
    expect(simulatorScript(`${SIM}/apps`, 'gtm', 'GTM-A1B2')).toBe(`${SIM}/apps/gtm/gtm.js?id=GTM-A1B2`);
    expect(simulatorScript(`${SIM}/apps`, 'intercom', 'abc123')).toBe(`${SIM}/apps/intercom/widget/abc123`);
  });
});

describe('checks', () => {
  it('account IDs look like the provider’s', () => {
    expect(accountIdProblem('gtm', 'GTM-ABC1234')).toBeNull();
    expect(accountIdProblem('gtm', 'UA-1234')).not.toBeNull();
    expect(accountIdProblem('crisp', 'not-a-uuid')).not.toBeNull();
    expect(accountIdProblem('intercom', 'abc123')).toBeNull();
    expect(accountIdProblem('intercom', 'ABC"><script>')).not.toBeNull();
    expect(accountIdProblem('crisp', '')).toBeNull();
  });
  it('tour targets are plain selectors, not code', () => {
    expect(TOUR_TARGET.test('[data-tour="/affiliate/links"]')).toBe(true);
    expect(TOUR_TARGET.test('#main > h1')).toBe(true);
    expect(TOUR_TARGET.test("a[href^='javascript:']")).toBe(false);
    expect(TOUR_TARGET.test('<img onerror=x>')).toBe(false);
  });
});

describe('texts and settings', () => {
  it('a text in the person’s language, else English', () => {
    expect(textIn({ en: 'Hi', es: 'Hola' }, 'es')).toBe('Hola');
    expect(textIn({ en: 'Hi', es: ' ' }, 'es')).toBe('Hi');
    expect(textIn({ en: 'Hi' }, 'de')).toBe('Hi');
  });
  it('stored settings are read over the examples; everything starts off', () => {
    const s = appsSettings(null);
    expect([s.chat, s.gtm, s.crm, s.tours, s.chatbot].every((a) => !a.enabled)).toBe(true);
    expect(appsSettings({ gtm: { ...APPS_DEFAULTS.gtm, containerId: 'GTM-X1Y2' } }).gtm.containerId).toBe(
      'GTM-X1Y2',
    );
  });
});

describe('the help chatbot’s candidates', () => {
  const articles = [
    { key: 'payouts', title: 'When am I paid?', body: 'Payouts are sent on the 5th of each month.' },
    { key: 'links', title: 'Tracking links', body: 'Make a link for each campaign under Links.' },
    { key: 'pagos', title: '¿Cuándo cobro?', body: 'Los pagos se envían el día 5.' },
  ];
  it('best first; none when no word matches; accents do not matter', () => {
    expect(bestArticles('When are payouts sent?', articles)[0]?.key).toBe('payouts');
    expect(bestArticles('How do I make a tracking link?', articles)[0]?.key).toBe('links');
    expect(bestArticles('cuando cobro', articles)[0]?.key).toBe('pagos');
    expect(bestArticles('weather in Paris', articles)).toEqual([]);
    expect(bestArticles('the and of', articles)).toEqual([]);
  });
});

describe('the privacy list', () => {
  it('says what each app receives, from the settings', () => {
    const s = on({
      crm: {
        ...APPS_DEFAULTS.crm,
        enabled: true,
        fields: [
          { key: 'email', property: 'email', on: true },
          { key: 'country', property: 'country', on: true },
          { key: 'phone', property: 'phone', on: false },
        ],
      },
    });
    const list = privacyList(s);
    expect(list.map((p) => p.app)).toEqual(['chat', 'gtm', 'crm', 'tours', 'chatbot']);
    const crm = list.find((p) => p.app === 'crm');
    expect(crm?.receives.join(' ')).toContain('Country');
    expect(crm?.receives.join(' ')).not.toContain('Phone');
    const chat = list.find((p) => p.app === 'chat');
    expect(chat?.on).toBe(true);
    expect(chat?.receives.join(' ').includes('name, email')).toBe(s.chat.identify);
  });
});
