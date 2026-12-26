import { describe, expect, it } from 'vitest';
import {
  attribute,
  buildTrackingLink,
  campaignKeyFrom,
  isAllowedRedirect,
  isCampaignKey,
  readSubIds,
  referralParamError,
} from './tracking';

const settings = { attributionWindowDays: 60, promoCodeBeatsClick: true };
const now = new Date('2026-12-04T12:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

describe('attribute', () => {
  it('keeps a trader with the affiliate they are bound to (TRK-6)', () => {
    const r = attribute(
      { now, boundAffiliateId: 'A', click: { affiliateId: 'B', at: daysAgo(1) } },
      settings,
    );
    expect(r).toMatchObject({ affiliateId: 'A', method: 'EXISTING' });
  });

  it('uses a click inside the window, and ignores old, future or bot clicks (TRK-5, TRK-8)', () => {
    expect(attribute({ now, click: { affiliateId: 'A', at: daysAgo(59) } }, settings)).toMatchObject({
      affiliateId: 'A',
      method: 'COOKIE',
    });
    expect(attribute({ now, click: { affiliateId: 'A', at: daysAgo(61) } }, settings).affiliateId).toBeNull();
    expect(attribute({ now, click: { affiliateId: 'A', at: daysAgo(-1) } }, settings).affiliateId).toBeNull();
    const bot = attribute({ now, click: { affiliateId: 'A', at: daysAgo(1), isBot: true } }, settings);
    expect(bot).toMatchObject({ affiliateId: null, reason: 'click was from a bot' });
  });

  it('settles promo code against click by the setting (TRK-7)', () => {
    const input = { now, click: { affiliateId: 'A', at: daysAgo(1) }, promoCodeAffiliateId: 'B' };
    expect(attribute(input, settings)).toMatchObject({ affiliateId: 'B', method: 'PROMO_CODE' });
    expect(attribute(input, { ...settings, promoCodeBeatsClick: false })).toMatchObject({
      affiliateId: 'A',
      method: 'COOKIE',
    });
    // Same affiliate on both: the click
    expect(attribute({ ...input, promoCodeAffiliateId: 'A' }, settings)).toMatchObject({ method: 'COOKIE' });
  });

  it('falls back to the promo code, then the referral code', () => {
    expect(
      attribute({ now, click: { affiliateId: 'A', at: daysAgo(90) }, promoCodeAffiliateId: 'B' }, settings),
    ).toMatchObject({ affiliateId: 'B', method: 'PROMO_CODE' });
    expect(attribute({ now, referralCodeAffiliateId: 'C' }, settings)).toMatchObject({
      affiliateId: 'C',
      method: 'REFERRAL_CODE',
    });
    expect(attribute({ now }, settings)).toEqual({ affiliateId: null, method: null, reason: 'no click' });
  });
});

describe('links and parameters', () => {
  it('reads and cleans sub-IDs', () => {
    const p = new URLSearchParams({
      s1: ' fb-ads ',
      s2: 'x'.repeat(300),
      s3: 'a\u0000b',
      s6: 'ignored',
      s4: '   ',
    });
    expect(readSubIds(p)).toEqual({ s1: 'fb-ads', s2: 'x'.repeat(255), s3: 'ab' });
  });

  it('builds tracking links', () => {
    expect(
      buildTrackingLink('https://go.example.com', 'JANE-1A2B', {
        campaign: 'youtube',
        subIds: { s1: 'vid 42' },
        deepLink: 'https://example.com/challenges',
      }),
    ).toBe(
      'https://go.example.com/r/JANE-1A2B?c=youtube&s1=vid+42&url=https%3A%2F%2Fexample.com%2Fchallenges',
    );
  });

  it('makes and checks campaign keys', () => {
    expect(campaignKeyFrom('YouTube Review #2')).toBe('youtube-review-2');
    expect(campaignKeyFrom('!!!')).toBe('campaign');
    expect(isCampaignKey('youtube-review-2')).toBe(true);
    expect(isCampaignKey('Bad Key')).toBe(false);
  });

  it('checks a name for the partner-code parameter (BEY-2)', () => {
    for (const ok of ['ref', 'partner', 'fbp_ref', 'via', 'a-b_2']) expect(referralParamError(ok)).toBeNull();
    for (const bad of ['r', 'Ref', '2ref', 'a b', 'ref=', 'x'.repeat(21), ''])
      expect(referralParamError(bad)).toContain('2 to 20');
    // The tracker's own, the advertisers' and common page parameters, and analytics' UTM ones
    for (const taken of ['fbp_cid', 's1', 'c', 'url', 'gclid', 'page', 'utm_source', 'utm_anything'])
      expect(referralParamError(taken)).not.toBeNull();
  });

  it('only redirects to allowed hosts (no open redirect)', () => {
    const hosts = ['fundedbeyond.com'];
    expect(isAllowedRedirect('https://fundedbeyond.com/x', hosts)).toBe(true);
    expect(isAllowedRedirect('https://app.fundedbeyond.com/x', hosts)).toBe(true);
    expect(isAllowedRedirect('https://fundedbeyond.com.evil.io/', hosts)).toBe(false);
    expect(isAllowedRedirect('https://evilfundedbeyond.com/', hosts)).toBe(false);
    expect(isAllowedRedirect('javascript:alert(1)', hosts)).toBe(false);
    expect(isAllowedRedirect('https://user@fundedbeyond.com/', hosts)).toBe(false);
    expect(isAllowedRedirect('//evil.io', hosts)).toBe(false);
  });
});
