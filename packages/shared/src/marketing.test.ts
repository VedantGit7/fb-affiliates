import { describe, expect, it } from 'vitest';
import {
  bannerEmbedCode,
  fillLink,
  fillMailerHtml,
  fillUtm,
  isLanguage,
  isNewCreative,
  isSameOrSubdomain,
  parseDomain,
  sizeLabel,
} from './marketing';

const LINK = 'https://go.fb.test/r/ABC?c=x&s1=a"b&cr=1';

describe('creatives', () => {
  it('fills every {link} in text as it is', () => {
    expect(fillLink('Join: {link} — again {link}', 'https://x.test/r/A')).toBe(
      'Join: https://x.test/r/A — again https://x.test/r/A',
    );
    expect(fillLink('no placeholder', LINK)).toBe('no placeholder');
  });

  it('escapes the link in mailer HTML, so it cannot break out of an attribute', () => {
    const html = fillMailerHtml('<a href="{link}">Go</a>', LINK);
    expect(html).toBe('<a href="https://go.fb.test/r/ABC?c=x&amp;s1=a&quot;b&amp;cr=1">Go</a>');
  });

  it('builds a banner embed code with the link, image, size and escaped alt text', () => {
    const code = bannerEmbedCode({
      link: LINK,
      imageUrl: 'https://app.test/cr/abc',
      alt: 'Win <big> "now"',
      width: 728,
      height: 90,
    });
    expect(code).toContain('href="https://go.fb.test/r/ABC?c=x&amp;s1=a%22b&amp;cr=1&amp;bn=1"');
    expect(code).toContain('rel="sponsored noopener"');
    expect(code).toContain('alt="Win &lt;big&gt; &quot;now&quot;"');
    expect(code).toContain('width="728" height="90"');
    expect(bannerEmbedCode({ link: LINK, imageUrl: 'https://app.test/cr/abc', alt: 'x' })).toContain(
      'alt="x" style=',
    );
  });

  it('counts the banner’s views with a pixel, and not for a link without a creative', () => {
    const code = bannerEmbedCode({
      link: `${LINK}&url=https://x.test/`,
      imageUrl: 'https://app.test/cr/abc',
      alt: 'x',
    });
    expect(code).toContain(
      '<img src="https://go.fb.test/i/ABC?cr=1&amp;c=x&amp;s1=a%22b" alt="" width="1" height="1"',
    );
    const plain = 'https://go.fb.test/r/ABC?c=x';
    expect(bannerEmbedCode({ link: plain, imageUrl: 'https://app.test/cr/abc', alt: 'x' })).toBe(
      '<a href="https://go.fb.test/r/ABC?c=x" target="_blank" rel="sponsored noopener">' +
        '<img src="https://app.test/cr/abc" alt="x" style="max-width:100%;height:auto;border:0" /></a>',
    );
  });

  it('calls a creative new for two weeks from when partners could first see it', () => {
    const now = Date.parse('2026-03-20T00:00:00Z');
    expect(isNewCreative('2026-03-07T00:00:00Z', now)).toBe(true);
    expect(isNewCreative('2026-03-05T00:00:00Z', now)).toBe(false);
    expect(isNewCreative(null, now)).toBe(false);
  });

  it('labels sizes', () => {
    expect(sizeLabel(300, 250)).toBe('300×250');
    expect(sizeLabel(null, 250)).toBeNull();
  });
});

describe('UTM templates', () => {
  it('fills macros and leaves out values that end up empty', () => {
    expect(
      fillUtm(
        {
          source: 'partner-{partner}',
          medium: 'email',
          campaign: '{campaign}',
          content: '{s1}-{s2}',
          term: ' ',
        },
        { campaign: null, partner: 'ABC', s1: 'top', s2: null },
      ),
    ).toEqual({ utm_source: 'partner-ABC', utm_medium: 'email', utm_content: 'top-' });
  });

  it('cuts values to 255 characters', () => {
    expect(fillUtm({ source: 'x'.repeat(300) }, {}).utm_source).toHaveLength(255);
  });
});

describe('languages', () => {
  it('knows ISO 639-1 codes', () => {
    expect(isLanguage('de')).toBe(true);
    expect(isLanguage('xx')).toBe(false);
    expect(isLanguage('toString')).toBe(false);
  });
});

describe('partner domains', () => {
  it('reads a domain from what was typed', () => {
    expect(parseDomain(' https://Go.Partner-Site.com/path ')).toEqual({ domain: 'go.partner-site.com' });
    expect(parseDomain('xn--bcher-kva.de.')).toEqual({ domain: 'xn--bcher-kva.de' });
  });

  it('refuses addresses that are not public domain names', () => {
    for (const bad of [
      '',
      'localhost',
      'go.local',
      '10.0.0.1',
      'go.site.com:8443',
      'a..com',
      '-a.com',
      'a.b.123',
      'go.example',
    ])
      expect(parseDomain(bad)).toHaveProperty('error');
  });

  it('matches a host and its subdomains only', () => {
    expect(isSameOrSubdomain('a.b.com', 'b.com')).toBe(true);
    expect(isSameOrSubdomain('b.com', 'b.com')).toBe(true);
    expect(isSameOrSubdomain('evilb.com', 'b.com')).toBe(false);
  });
});
