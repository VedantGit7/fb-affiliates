import { describe, expect, it, vi } from 'vitest';

vi.mock('./prisma', () => ({ prisma: {} }));
const { redactPayload } = await import('./audit');

describe('audit payload redaction (SEC-1, SEC-5)', () => {
  it('hides secret-looking values at any depth and keeps the rest', () => {
    const out = redactPayload({
      name: 'Coupon',
      password: 'hunter2hunter2',
      nested: { apiKey: 'sk_live_x', webhookSecret: 'whsec', token: 't', code: '123456', codeName: 'ok' },
      list: [{ iban: 'DE89', accountNumber: '1234' }, { payoutDetails: { wallet: 'T...' } }],
      enabled: true,
      twoFactorEnabled: false,
      secretRotation: null,
    }) as Record<string, unknown>;
    expect(out.name).toBe('Coupon');
    expect(out.password).toBe('[hidden]');
    expect(out.nested).toEqual({
      apiKey: '[hidden]',
      webhookSecret: '[hidden]',
      token: '[hidden]',
      code: '[hidden]',
      codeName: 'ok',
    });
    expect(out.list).toEqual([
      { iban: '[hidden]', accountNumber: '[hidden]' },
      { payoutDetails: '[hidden]' },
    ]);
    expect(out.enabled).toBe(true);
    expect(out.secretRotation).toBeNull();
    expect(JSON.stringify(out)).not.toMatch(/hunter2|sk_live|whsec|DE89|123456/);
  });

  it('bounds size: long strings, big arrays and deep objects', () => {
    const out = redactPayload({ s: 'x'.repeat(5000), a: Array.from({ length: 500 }, (_, i) => i) }) as {
      s: string;
      a: number[];
    };
    expect(out.s.length).toBeLessThanOrEqual(2001);
    expect(out.a).toHaveLength(200);
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 10; i++) deep = { d: deep };
    expect(JSON.stringify(redactPayload(deep))).toContain('[hidden]');
  });
});
