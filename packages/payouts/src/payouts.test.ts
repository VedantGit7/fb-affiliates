import { describe, expect, it } from 'vitest';
import { baseUrl, call } from './http';
import { NOWPAYMENTS_COINS } from './providers/nowpayments';
import { uuidFor } from './providers/wise';
import { PAYOUT_PROVIDERS, payoutProvider, providerPays } from './registry';
import { totpCode } from './totp';
import { ProviderError } from './types';

describe('totpCode', () => {
  it('matches the RFC 6238 test vector', () => {
    // RFC 6238 appendix B, SHA-1: 94287082 at 59 s (the last 6 digits)
    expect(totpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', new Date(59_000))).toBe('287082');
    expect(totpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', new Date(1_111_111_109_000))).toBe('081804');
  });
});

describe('registry', () => {
  it('knows the three providers and what they pay', () => {
    expect(Object.keys(PAYOUT_PROVIDERS)).toEqual(['paypal', 'wise', 'nowpayments']);
    expect(payoutProvider('toString')).toBeNull();
    const wise = payoutProvider('wise');
    if (!wise) throw new Error('wise');
    expect(providerPays(wise, 'wise', 'GBP')).toBe(true);
    expect(providerPays(wise, 'bank_sepa', 'EUR')).toBe(true);
    expect(providerPays(wise, 'bank_sepa', 'USD')).toBe(false);
    expect(providerPays(wise, 'paypal', 'USD')).toBe(false);
    expect(Object.keys(NOWPAYMENTS_COINS)).toHaveLength(5);
  });

  it('makes one stable UUID per id', () => {
    expect(uuidFor('a')).toBe(uuidFor('a'));
    expect(uuidFor('a')).not.toBe(uuidFor('b'));
    expect(uuidFor('a')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('http', () => {
  const ctx = (status: number, body: unknown) => ({
    environment: 'SANDBOX' as const,
    baseUrl: null,
    credentials: {},
    fetch: (async () => new Response(JSON.stringify(body), { status })) as typeof fetch,
  });

  it('uses the sandbox address unless one is set; a simulator needs one', () => {
    const def = PAYOUT_PROVIDERS.paypal as NonNullable<(typeof PAYOUT_PROVIDERS)['paypal']>;
    expect(baseUrl(def, { environment: 'SANDBOX', baseUrl: null, credentials: {} })).toBe(
      'https://api-m.sandbox.paypal.com',
    );
    expect(
      baseUrl(def, {
        environment: 'SIMULATOR',
        baseUrl: 'http://127.0.0.1:4010/payouts/paypal/',
        credentials: {},
      }),
    ).toBe('http://127.0.0.1:4010/payouts/paypal');
    expect(() => baseUrl(def, { environment: 'SIMULATOR', baseUrl: null, credentials: {} })).toThrow(
      ProviderError,
    );
  });

  it('says whether an error can be retried', async () => {
    await expect(call(ctx(503, { message: 'busy' }), 'X', 'GET', 'http://x')).rejects.toMatchObject({
      retryable: true,
      message: 'X said 503: busy',
    });
    await expect(call(ctx(429, {}), 'X', 'GET', 'http://x')).rejects.toMatchObject({ retryable: true });
    await expect(
      call(ctx(400, { errors: [{ message: 'bad iban' }] }), 'X', 'GET', 'http://x'),
    ).rejects.toMatchObject({ retryable: false, status: 400, message: 'X said 400: bad iban' });
    const down = {
      ...ctx(200, {}),
      fetch: (async () => Promise.reject(new Error('ECONNREFUSED'))) as typeof fetch,
    };
    await expect(call(down, 'X', 'GET', 'http://x')).rejects.toMatchObject({ retryable: true });
  });
});
