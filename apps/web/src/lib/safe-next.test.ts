import { describe, expect, it } from 'vitest';
import { homeFor, safeNextPath } from './safe-next';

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
