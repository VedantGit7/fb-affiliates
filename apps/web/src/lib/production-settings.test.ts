import { describe, expect, it } from 'vitest';
import { productionSettingProblems } from './production-settings';

const good = {
  NODE_ENV: 'production',
  BETTER_AUTH_URL: 'https://partners.example.com',
  TRUSTED_IP_HEADERS: 'cf-connecting-ip',
  UPLOAD_SCAN: 'clamav',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
} as NodeJS.ProcessEnv;

describe('settings a production web server needs (step 5.2)', () => {
  it('asks nothing outside production', () => {
    expect(productionSettingProblems({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toEqual([]);
  });

  it('accepts a complete production setup, with proxies instead of a header, or scanning off on purpose', () => {
    expect(productionSettingProblems(good)).toEqual([]);
    const proxies = { ...good, TRUSTED_IP_HEADERS: '', TRUSTED_PROXIES: '10.0.0.0/8' };
    expect(productionSettingProblems(proxies)).toEqual([]);
    expect(productionSettingProblems({ ...good, UPLOAD_SCAN: 'off' })).toEqual([]);
  });

  it('names each missing setting', () => {
    const p = productionSettingProblems({ NODE_ENV: 'production' } as NodeJS.ProcessEnv);
    expect(p.map((x) => x.split(':')[0])).toEqual([
      'BETTER_AUTH_URL',
      'BETTER_AUTH_SECRET',
      'TRUSTED_PROXIES or TRUSTED_IP_HEADERS',
      'UPLOAD_SCAN',
    ]);
  });

  it('wants https, except on this machine', () => {
    expect(productionSettingProblems({ ...good, BETTER_AUTH_URL: 'http://partners.example.com' })).toEqual([
      'BETTER_AUTH_URL: http://partners.example.com must use https',
    ]);
    expect(productionSettingProblems({ ...good, BETTER_AUTH_URL: 'http://localhost:3100' })).toEqual([]);
  });

  it('refuses a short secret, unsecured cookies or no second step for staff on a real address', () => {
    expect(productionSettingProblems({ ...good, BETTER_AUTH_SECRET: 'short' })[0]).toMatch(
      /^BETTER_AUTH_SECRET/,
    );
    expect(productionSettingProblems({ ...good, COOKIE_SECURE: 'false' })[0]).toMatch(/^COOKIE_SECURE/);
    expect(productionSettingProblems({ ...good, STAFF_2FA_REQUIRED: 'false' })[0]).toMatch(
      /^STAFF_2FA_REQUIRED/,
    );
    // The production images are tried on this machine over http, without Secure cookies
    const local = { ...good, BETTER_AUTH_URL: 'http://localhost:3100', COOKIE_SECURE: 'false' };
    expect(productionSettingProblems(local)).toEqual([]);
  });

  it('refuses a scanner setting it does not know', () => {
    expect(productionSettingProblems({ ...good, UPLOAD_SCAN: 'yes' })).toHaveLength(1);
  });
});
