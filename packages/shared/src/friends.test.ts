import { describe, expect, it } from 'vitest';
import {
  isFriendToken,
  readFriendLink,
  signFriendLink,
  signWidgetToken,
  verifyWidgetToken,
} from './friend-tokens';
import {
  friendWidgetCss,
  offersOf,
  readableOn,
  renderFriendWidget,
  sampleWidgetView,
  type WidgetView,
} from './friend-widget';
import {
  codeFrom,
  codePatternError,
  countryAllowed,
  DEFAULT_FRIEND_LOOK,
  EXAMPLE_RULES,
  exampleText,
  FRIEND_PART_KEYS,
  FRIEND_TEXT_KEYS,
  FRIEND_TEXTS,
  type FriendRules,
  fill,
  friendFraud,
  friendLook,
  friendSettings,
  friendText,
  givesCash,
  isFriendCode,
  rewardCostCents,
  rewardRowFor,
  siteOrigin,
} from './friends';

/** WCAG contrast of two colours */
function contrastRatio(a: string, b: string) {
  const light = (c: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const x = Number.parseInt(c.slice(i, i + 2), 16) / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe('codes', () => {
  it('makes codes from a pattern, without letters people mix up', () => {
    let i = 0;
    const code = codeFrom('FRIEND-{6}', (n) => i++ % n);
    expect(code).toBe('FRIEND-ABCDEF');
    expect(isFriendCode(code)).toBe(true);
    for (let k = 0; k < 200; k++)
      expect(codeFrom('{12}', (n) => Math.floor(Math.random() * n))).toMatch(/^[A-HJKMNP-Z2-9]{12}$/);
  });
  it.each([
    ['FRIEND-{6}', null],
    ['{8}', null],
    ['FRIEND', /Put \{6\} once/],
    ['{6}{6}', /once/],
    ['F-{4}', /Between/],
    ['friend-{6}', /capital/],
    ['A-VERY-LONG-PATTERN-{8}', /24/],
  ])('checks the pattern %s', (pattern, error) => {
    const r = codePatternError(pattern);
    if (error) expect(r).toMatch(error);
    else expect(r).toBeNull();
  });
});

describe('rules', () => {
  const rules: FriendRules = {
    ...EXAMPLE_RULES,
    rewards: [
      { id: '1', productIds: ['p1'], referrer: { kind: 'CASH', cents: 2_000 }, friend: null },
      ...EXAMPLE_RULES.rewards,
    ],
  };
  it('takes the row of the product, else the one for every product', () => {
    expect(rewardRowFor(rules, 'p1')?.id).toBe('1');
    expect(rewardRowFor(rules, 'p2')?.id).toBe('every');
    expect(rewardRowFor(rules, null)?.id).toBe('every');
    expect(rewardRowFor({ ...rules, rewards: rules.rewards.slice(0, 1) }, 'p2')).toBeNull();
  });
  it('knows the cost, cash and countries', () => {
    expect(rewardCostCents({ kind: 'DISCOUNT', percent: 20 }, 9_999)).toBe(2_000);
    expect(rewardCostCents({ kind: 'CREDIT', cents: 500 }, 9_999)).toBe(500);
    expect([givesCash(rules), givesCash(EXAMPLE_RULES)]).toEqual([true, false]);
    expect(countryAllowed({ mode: 'only', codes: ['DE'] }, null)).toBe(false);
    expect(countryAllowed({ mode: 'except', codes: ['DE'] }, null)).toBe(true);
    expect(countryAllowed({ mode: 'except', codes: ['DE'] }, 'DE')).toBe(false);
  });
  it('reads what is stored, whatever is missing or wrong in it', () => {
    expect(friendSettings({ linkDays: 7, approval: 3, landingUrl: null, x: 1 })).toMatchObject({
      linkDays: 7,
      approval: 'STAFF',
    });
    const fraud = friendFraud({
      threshold: 400,
      rules: [{ key: 'burst', weight: 5, params: { friends: 1 } }],
    });
    expect(fraud.threshold).toBe(100);
    expect(fraud.rules.find((r) => r.key === 'burst')).toMatchObject({
      weight: 5,
      params: { friends: 2, hours: 24 },
    });
    expect(
      friendLook({ accent: 'red', corners: 99, font: 'x;}', parts: [{ key: 'link', on: true }] }),
    ).toMatchObject({
      accent: DEFAULT_FRIEND_LOOK.accent,
      corners: 40,
      font: DEFAULT_FRIEND_LOOK.font,
    });
  });
  it.each([
    ['https://app.example.com', 'https://app.example.com'],
    ['https://app.example.com/', 'https://app.example.com'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://app.example.com', null],
    ['https://a.com/page', null],
    ['https://u:p@a.com', null],
    ["https://a.com; script-src 'unsafe-inline'", null],
    ['*', null],
  ])('reads the website %s', (v, expected) => expect(siteOrigin(v)).toBe(expected));
});

describe('texts', () => {
  it('have the same {names} in every language', () => {
    const names = (t: string) => [...t.matchAll(/\{[a-z_]+\}/g)].map((m) => m[0]).sort();
    for (const k of FRIEND_TEXT_KEYS)
      expect([k, names(FRIEND_TEXTS[k].es)]).toEqual([k, names(FRIEND_TEXTS[k].en)]);
  });
  it('use staff’s words first, and their English rather than an older translation', () => {
    const look = friendLook({ texts: { en: { title: 'Bring a friend' }, es: { copy: 'Copia' } } });
    expect(friendText(look, 'title', 'en')).toBe('Bring a friend');
    expect(friendText(look, 'title', 'es')).toBe('Bring a friend');
    expect(friendText(look, 'copy', 'es')).toBe('Copia');
    expect(friendText(look, 'copied', 'es')).toBe('Copiado');
    expect(exampleText('copied', 'de')).toBe('Copied');
    expect(fill('{days} {nope}', { days: 3 })).toBe('3 {nope}');
  });
});

describe('the friend link', () => {
  const key = 'k'.repeat(43);
  const at = new Date('2026-12-17T10:00:00Z');
  it('comes back as it was signed, and shows a change', () => {
    const t = signFriendLink('FRIEND-ABCDEF', at, key);
    expect(isFriendToken(t)).toBe(true);
    expect(readFriendLink(t, key)).toEqual({ code: 'FRIEND-ABCDEF', openedAt: at, valid: true });
    const [code, time, sig] = t.split('.') as [string, string, string];
    const later = (Number.parseInt(time, 36) + 1).toString(36);
    for (const bad of [`FRIEND-ABCDEG.${time}.${sig}`, `${code}.${later}.${sig}`])
      expect(readFriendLink(bad, key)?.valid).toBe(false);
    expect(readFriendLink(t, 'other')?.valid).toBe(false);
    expect(readFriendLink('nonsense', key)).toBeNull();
  });
});

describe('the widget token', () => {
  const key = 'fbw_test';
  const now = new Date('2026-12-17T10:00:00Z');
  const exp = Math.floor(now.getTime() / 1000) + 600;
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  it('is taken with the current key or the one before', () => {
    const t = signWidgetToken({ sub: 'acc-1', exp, lang: 'es' }, key);
    expect(verifyWidgetToken(t, ['new', key], now)).toEqual({
      ok: true,
      claims: { sub: 'acc-1', exp, lang: 'es' },
    });
  });
  it.each([
    ['another key', signWidgetToken({ sub: 'a', exp }, 'x'), /signature/],
    ['too long', signWidgetToken({ sub: 'a', exp: exp + 7200 }, key), /hour/],
    ['over', signWidgetToken({ sub: 'a', exp: exp - 700 }, key), /expired/],
    ['nobody', signWidgetToken({ sub: ' ', exp }, key), /sub/],
    ['no signature', `${part({ alg: 'none' })}.${part({ sub: 'a', exp })}.`, /HS256/],
    [
      'another trader',
      signWidgetToken({ sub: 'a', exp }, key).replace(/\.[^.]+\./, `.${part({ sub: 'b', exp })}.`),
      /signature/,
    ],
    ['not a token', 'abc', /not a token/],
  ])('is refused: %s', (_, token, reason) => {
    const r = verifyWidgetToken(token, [key], now);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(reason);
  });
});

describe('the widget', () => {
  const view = sampleWidgetView({
    rules: { ...EXAMPLE_RULES, welcomePercent: 5 },
    names: new Map(),
    language: 'en',
    currency: 'USD',
    code: 'FRIEND-ABCDEF',
    link: 'https://go.example.com/f/FRIEND-ABCDEF',
    now: new Date('2026-12-17T10:00:00Z'),
  });
  const plain = (html: string) =>
    html
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ');

  it('fills every text in both languages', () => {
    for (const language of ['en', 'es']) {
      const html = renderFriendWidget({ ...view, language }, DEFAULT_FRIEND_LOOK);
      expect(plain(html)).not.toMatch(/\{[a-z_]+\}|undefined|NaN/);
    }
    const text = plain(renderFriendWidget(view, DEFAULT_FRIEND_LOOK));
    expect(text).toContain(
      'You get 20% off the next challenge, your friend gets 10% off the next challenge.',
    );
    expect(text).toContain('5% off right away');
    expect(text).toContain('Ready on 28 Dec 2026');
  });
  it('shows the parts staff chose, in their order', () => {
    const look = friendLook({
      parts: [
        { key: 'terms', on: true },
        { key: 'link', on: true },
        { key: 'steps', on: false },
      ],
    });
    const html = renderFriendWidget(view, look);
    expect(html.indexOf('refund takes')).toBeLessThan(html.indexOf('Your link'));
    expect(html).not.toContain('How it works');
    expect(look.parts).toHaveLength(FRIEND_PART_KEYS.length);
  });
  it('escapes what staff type and says "up to" when products differ', () => {
    const look = friendLook({ texts: { en: { title: '<img src=x onerror=alert(1)>' } } });
    const rules: FriendRules = {
      ...EXAMPLE_RULES,
      rewards: [
        { id: '1', productIds: ['p1', 'gone'], referrer: { kind: 'CREDIT', cents: 9_950 }, friend: null },
        { id: '2', productIds: ['gone'], referrer: { kind: 'CASH', cents: 1 }, friend: null },
        ...EXAMPLE_RULES.rewards,
      ],
    };
    const offers = offersOf(rules, new Map([['p1', 'A & B']]));
    expect(offers.map((o) => o.products)).toEqual([['A & B'], []]);
    const html = renderFriendWidget({ ...view, offers }, look);
    expect(html).not.toContain('<img');
    expect(html).toContain('A &#38; B');
    expect(plain(html)).toContain('You get up to $99.50 challenge credit');
    expect(plain(html)).toContain('Any other challenge');
  });
  it('keeps rewards to be seen when the trader can no longer invite, and the link hidden', () => {
    const off: WidgetView = { ...view, status: 'off' };
    const html = renderFriendWidget(off, DEFAULT_FRIEND_LOOK);
    expect(html).toContain('closed at the moment');
    expect(html).toContain('THANKS-7KQ2M9RA');
    expect(html).not.toContain('/f/FRIEND');
    expect(renderFriendWidget({ ...off, rewards: [] }, DEFAULT_FRIEND_LOOK)).not.toContain('Your rewards');
  });
  it('lets nothing but colours and fonts into the style sheet, and keeps buttons readable', () => {
    const css = friendWidgetCss({ ...DEFAULT_FRIEND_LOOK, accent: 'red}body{display:none', font: 'a}b{' });
    expect(css).not.toContain('display:none');
    expect(css).toContain(DEFAULT_FRIEND_LOOK.accent);
    for (const c of ['#000000', '#FFFFFF', '#777777', '#1B5CD6', '#FFCC00'])
      expect(contrastRatio(c, readableOn(c))).toBeGreaterThanOrEqual(4.5);
  });
});
