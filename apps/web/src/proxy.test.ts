import { describe, expect, it, vi } from 'vitest';

// The proxy imports the auth instance; the area logic does not need it.
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: vi.fn() } }, staff2faRequired: () => true }));
const { areaOf } = await import('./proxy');

describe('areaOf', () => {
  it.each([
    ['/admin', 'admin'],
    ['/api/admin/dashboard', 'admin'],
    ['/api/test/anything', 'admin'],
    ['/affiliate/payouts', 'affiliate'],
    ['/api/affiliate/profile', 'affiliate'],
    ['/api/auth/me', 'session'],
    ['/account/security', 'session'],
    ['/api/notifications', 'session'],
    ['/api/notifications/push', 'session'],
    ['/api/notificationsx', null],
    ['/login', null],
    ['/r/CODE', null],
    ['/api/webhook/conversion', null],
    ['/api/auth/sign-in/email', null],
  ])('%s → %s', (path, area) => expect(areaOf(path)).toBe(area));
});
