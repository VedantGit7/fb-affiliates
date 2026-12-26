import { describe, expect, it } from 'vitest';
import { clientIpOptions, clientIpWarning } from './client-ip';

const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;

describe('client IP settings', () => {
  it('uses Better Auth defaults when nothing is set', () => {
    expect(clientIpOptions(env({}))).toEqual({});
  });
  it('reads trusted headers and proxy ranges', () => {
    expect(
      clientIpOptions(
        env({
          TRUSTED_IP_HEADERS: 'CF-Connecting-IP, x-real-ip',
          TRUSTED_PROXIES: '10.0.0.0/8 ,172.16.0.0/12',
        }),
      ),
    ).toEqual({
      ipAddressHeaders: ['cf-connecting-ip', 'x-real-ip'],
      trustedProxies: ['10.0.0.0/8', '172.16.0.0/12'],
    });
  });
  it('warns only in production without either setting', () => {
    expect(clientIpWarning(env({ NODE_ENV: 'development' }))).toBeNull();
    expect(clientIpWarning(env({ NODE_ENV: 'production' }))).toMatch(/TRUSTED_PROXIES/);
    expect(clientIpWarning(env({ NODE_ENV: 'production', TRUSTED_PROXIES: '10.0.0.0/8' }))).toBeNull();
    expect(
      clientIpWarning(env({ NODE_ENV: 'production', TRUSTED_IP_HEADERS: 'cf-connecting-ip' })),
    ).toBeNull();
  });
});
