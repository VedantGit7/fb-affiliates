import { describe, expect, it } from 'vitest';
import { clientIp, hashIp, inCidr, ipPrefix, ipToBytes, parseCidr, parseCidrList } from './ip';

const h = (o: Record<string, string>) => new Headers(o);
const none = { trustedHeaders: [], trustedProxies: [] };

describe('ip', () => {
  it('parses IPv4, IPv6 and IPv4-mapped addresses', () => {
    expect([...(ipToBytes('203.0.113.7') ?? [])]).toEqual([203, 0, 113, 7]);
    expect(ipToBytes('::ffff:203.0.113.7')).toEqual(ipToBytes('203.0.113.7'));
    expect(ipToBytes('2001:db8::1')?.length).toBe(16);
    expect(ipToBytes('[2001:db8::1]')).toEqual(ipToBytes('2001:0db8:0:0:0:0:0:1'));
    expect(ipToBytes('not an ip')).toBeNull();
    expect(ipToBytes('1.2.3')).toBeNull();
  });

  it('truncates to /24 and /48', () => {
    expect(ipPrefix('203.0.113.77')).toBe('203.0.113.0/24');
    expect(ipPrefix('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
  });

  it('hashes the same IP the same way, without revealing it', () => {
    const s = 'x'.repeat(32);
    expect(hashIp('203.0.113.7', s)).toBe(hashIp('::ffff:203.0.113.7', s));
    expect(hashIp('203.0.113.7', s)).not.toBe(hashIp('203.0.113.8', s));
    expect(hashIp('203.0.113.7', s)).not.toContain('203');
    expect(hashIp('203.0.113.7', 'y'.repeat(32))).not.toBe(hashIp('203.0.113.7', s));
  });

  it('matches ranges', () => {
    expect(inCidr('10.1.2.3', parseCidr('10.0.0.0/8')!)).toBe(true);
    expect(inCidr('11.1.2.3', parseCidr('10.0.0.0/8')!)).toBe(false);
    expect(inCidr('172.20.0.1', parseCidr('172.16.0.0/12')!)).toBe(true);
    expect(inCidr('172.32.0.1', parseCidr('172.16.0.0/12')!)).toBe(false);
    expect(inCidr('2001:db8::5', parseCidr('2001:db8::/32')!)).toBe(true);
    expect(inCidr('10.1.2.3', parseCidr('2001:db8::/32')!)).toBe(false);
    expect(() => parseCidrList('10.0.0.0/8, nope')).toThrow(/nope/);
  });

  it('finds the client IP without trusting forgeable headers', () => {
    const fwd = h({ 'x-forwarded-for': '6.6.6.6, 198.51.100.9', 'cf-connecting-ip': '198.51.100.20' });
    // No settings: socket address only
    expect(clientIp(fwd, '10.0.0.5', none)).toBe('10.0.0.5');
    // Trusted edge header
    expect(clientIp(fwd, '10.0.0.5', { trustedHeaders: ['cf-connecting-ip'], trustedProxies: [] })).toBe(
      '198.51.100.20',
    );
    // Trusted proxy: right-most address that is not one of our proxies
    const proxies = { trustedHeaders: [], trustedProxies: parseCidrList('10.0.0.0/8') };
    expect(clientIp(fwd, '10.0.0.5', proxies)).toBe('198.51.100.9');
    // Request not from our proxy: x-forwarded-for ignored
    expect(clientIp(fwd, '203.0.113.1', proxies)).toBe('203.0.113.1');
  });
});
