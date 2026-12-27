import { describe, expect, it } from 'vitest';
import {
  appOrigin,
  contentSecurityPolicy,
  isCrossSiteWrite,
  isHttps,
  searchEnginesAllowed,
  staticSecurityHeaders,
} from './security-headers';

const h = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
const ORIGINS = ['https://partners.example.com'];

describe('content security policy (SEC-4)', () => {
  it('allows only nonced scripts, no plugins and no framing', () => {
    const csp = contentSecurityPolicy('abc123', { dev: false, https: true });
    expect(csp).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  });
  it('allows eval only in development, and does not upgrade plain-HTTP local runs', () => {
    const csp = contentSecurityPolicy('n', { dev: true, https: false });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).not.toContain('upgrade-insecure-requests');
  });
});

describe('search engines', () => {
  it('may index production and local runs, never staging', () => {
    expect(searchEnginesAllowed({})).toBe(true);
    expect(searchEnginesAllowed({ DEPLOYMENT_ENVIRONMENT: 'production' })).toBe(true);
    expect(searchEnginesAllowed({ DEPLOYMENT_ENVIRONMENT: ' ' })).toBe(true);
    expect(searchEnginesAllowed({ DEPLOYMENT_ENVIRONMENT: 'staging' })).toBe(false);
    expect(searchEnginesAllowed({ DEPLOYMENT_ENVIRONMENT: 'preview' })).toBe(false);
  });
});

describe('fixed headers', () => {
  it('sets nosniff, no framing and a strict referrer; HSTS only over HTTPS', () => {
    const keys = (https: boolean) =>
      Object.fromEntries(staticSecurityHeaders(https).map((x) => [x.key, x.value]));
    expect(keys(false)).toMatchObject({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    expect(keys(false)['Strict-Transport-Security']).toBeUndefined();
    expect(keys(true)['Strict-Transport-Security']).toMatch(/max-age=\d+/);
  });
  it('reads the app origin from the environment', () => {
    expect(appOrigin({ BETTER_AUTH_URL: 'https://p.example.com/x' } as unknown as NodeJS.ProcessEnv)).toBe(
      'https://p.example.com',
    );
    expect(isHttps({ BETTER_AUTH_URL: 'https://p.example.com' } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(isHttps({ BETTER_AUTH_URL: 'http://localhost:3100' } as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
});

describe('cross-site writes (CSRF)', () => {
  it.each([
    ['POST', '/api/admin/coupons', { origin: 'https://evil.example' }, true],
    ['DELETE', '/api/affiliate/links', { origin: 'null' }, true],
    ['POST', '/api/admin/coupons', { 'sec-fetch-site': 'cross-site' }, true],
    ['POST', '/api/admin/coupons', { origin: 'https://partners.example.com' }, false],
    ['POST', '/api/admin/coupons', { 'sec-fetch-site': 'same-origin' }, false],
    ['POST', '/api/admin/coupons', {}, false], // a server or script, not a browser
    ['GET', '/api/admin/coupons', { origin: 'https://evil.example' }, false],
    ['POST', '/api/webhook/conversion', { origin: 'https://evil.example' }, false],
    ['POST', '/admin/partners', { origin: 'https://evil.example' }, false], // pages: Next checks server actions
  ])('%s %s %j → %s', (method, path, headers, blocked) => {
    expect(isCrossSiteWrite(method, path, h(headers), ORIGINS)).toBe(blocked);
  });
});
