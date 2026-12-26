import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
const { cookieSecure, staff2faRequired } = await import('./auth');

describe('auth flags', () => {
  it('cookie Secure follows COOKIE_SECURE, else production', () => {
    expect(
      cookieSecure({ COOKIE_SECURE: 'false', NODE_ENV: 'production' } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      cookieSecure({ COOKIE_SECURE: 'true', NODE_ENV: 'development' } as unknown as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(cookieSecure({ NODE_ENV: 'production' } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(cookieSecure({ NODE_ENV: 'development' } as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
  it('staff 2FA is required unless explicitly turned off', () => {
    expect(staff2faRequired({} as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(staff2faRequired({ STAFF_2FA_REQUIRED: 'false' } as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
});
