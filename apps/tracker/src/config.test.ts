import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const base = { IP_HASH_SECRET: 'x'.repeat(32) };

describe('the stand-in landing page (/_dev/landing)', () => {
  it('is served outside production, and is where links land by default', () => {
    const c = loadConfig({ ...base, NODE_ENV: 'development', TRACKER_PORT: '3200' });
    expect(c.devLanding).toBe(true);
    expect(c.defaultLandingUrl).toBe('http://localhost:3200/_dev/landing');
  });

  it('is off in production, where links land on the website', () => {
    const c = loadConfig({ ...base, NODE_ENV: 'production' });
    expect(c.devLanding).toBe(false);
    expect(c.defaultLandingUrl).toBe('https://fundedbeyond.com');
  });

  it('is on in production only with TRACKER_DEV_LANDING=1 (tests on the production images)', () => {
    const c = loadConfig({ ...base, NODE_ENV: 'production', TRACKER_DEV_LANDING: '1', TRACKER_PORT: '3200' });
    expect(c.devLanding).toBe(true);
    expect(c.defaultLandingUrl).toBe('http://localhost:3200/_dev/landing');
    expect(loadConfig({ ...base, NODE_ENV: 'production', TRACKER_DEV_LANDING: 'yes' }).devLanding).toBe(
      false,
    );
  });

  it('an explicit landing address always wins', () => {
    const c = loadConfig({
      ...base,
      NODE_ENV: 'production',
      TRACKER_DEFAULT_LANDING_URL: 'https://example.com/',
    });
    expect(c.defaultLandingUrl).toBe('https://example.com/');
  });
});
