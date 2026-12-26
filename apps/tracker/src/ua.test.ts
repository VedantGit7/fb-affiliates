import { describe, expect, it } from 'vitest';
import { botReason, isPrefetch } from './bots';
import { parseCidrList } from './ip';
import { parseUserAgent } from './ua';

const UA = {
  chromeWin:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  edgeWin:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
  safariIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:133.0) Gecko/20100101 Firefox/133.0',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  cubot:
    'Mozilla/5.0 (Linux; Android 11; CUBOT X50) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
};

describe('user agent', () => {
  it.each([
    ['chromeWin', 'desktop', 'Windows', 'Chrome'],
    ['edgeWin', 'desktop', 'Windows', 'Edge'],
    ['safariIphone', 'mobile', 'iOS', 'Safari'],
    ['chromeAndroid', 'mobile', 'Android', 'Chrome'],
    ['androidTablet', 'tablet', 'Android', 'Chrome'],
    ['firefoxMac', 'desktop', 'macOS', 'Firefox'],
    ['ipad', 'tablet', 'iOS', 'Safari'],
  ] as const)('%s', (key, device, os, browser) => {
    expect(parseUserAgent(UA[key])).toEqual({ device, os, browser });
  });
});

describe('bots', () => {
  const none = { ip: '203.0.113.1', dataCentreRanges: [] };
  it('flags crawlers, link previews, scripts and headless browsers', () => {
    for (const ua of [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
      'TelegramBot (like TwitterBot)',
      'curl/8.9.1',
      'python-requests/2.32.3',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36',
    ]) {
      expect(botReason({ userAgent: ua, ...none }), ua).toMatch(/bot user agent/);
    }
    expect(botReason({ userAgent: '', ...none })).toBe('no user agent');
  });

  it('lets real browsers through', () => {
    for (const ua of Object.values(UA)) expect(botReason({ userAgent: ua, ...none }), ua).toBeNull();
  });

  it('flags configured data-centre ranges', () => {
    const ranges = parseCidrList('192.0.2.0/24');
    expect(botReason({ userAgent: UA.chromeWin, ip: '192.0.2.10', dataCentreRanges: ranges })).toBe(
      'data-centre IP',
    );
    expect(botReason({ userAgent: UA.chromeWin, ip: '203.0.113.1', dataCentreRanges: ranges })).toBeNull();
  });

  it('spots prefetches', () => {
    expect(isPrefetch('HEAD', new Headers())).toBe(true);
    expect(isPrefetch('GET', new Headers({ 'sec-purpose': 'prefetch;prerender' }))).toBe(true);
    expect(isPrefetch('GET', new Headers({ purpose: 'prefetch' }))).toBe(true);
    expect(isPrefetch('GET', new Headers())).toBe(false);
  });
});
