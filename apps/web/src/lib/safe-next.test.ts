import { describe, expect, it } from 'vitest';
import { homeFor, landingFor, safeNextPath } from './safe-next';

describe('safeNextPath', () => {
  it.each(['/affiliate', '/admin/partners?x=1'])('allows %s', (p) => expect(safeNextPath(p)).toBe(p));
  it.each(['//evil.com', '/\\evil.com', 'https://evil.com', 'evil', '', null, undefined])('blocks %s', (p) =>
    expect(safeNextPath(p as string)).toBeNull(),
  );
  it('routes users home by role', () => {
    expect(homeFor('ADMIN')).toBe('/admin');
    expect(homeFor('AFFILIATE')).toBe('/affiliate');
    expect(homeFor(undefined)).toBe('/affiliate');
  });
});

describe('landingFor', () => {
  it('sends a signed-in person home, or to the page they asked for in their own area', () => {
    expect(landingFor('ADMIN', null)).toBe('/admin');
    expect(landingFor('ADMIN', '/admin/partners?tab=queue')).toBe('/admin/partners?tab=queue');
    expect(landingFor('AFFILIATE', '/affiliate/subs')).toBe('/affiliate/subs');
    expect(landingFor('AFFILIATE', '/account/security')).toBe('/account/security');
    expect(landingFor('AFFILIATE', '/partners')).toBe('/partners');
    expect(landingFor('ADVERTISER', '/advertiser')).toBe('/advertiser');
  });
  it('never sends them where they would be refused (a loop back to sign-in)', () => {
    expect(landingFor('AFFILIATE', '/admin')).toBe('/affiliate');
    expect(landingFor('AFFILIATE', '/administrator')).toBe('/affiliate');
    expect(landingFor('ADVERTISER', '/affiliate')).toBe('/advertiser');
    expect(landingFor('ADMIN', '//evil.com')).toBe('/admin');
    expect(landingFor('ADMIN', '/login')).toBe('/admin');
  });
});
