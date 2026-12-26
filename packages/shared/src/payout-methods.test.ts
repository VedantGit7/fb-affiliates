import { describe, expect, it } from 'vitest';
import {
  isValidBtcAddress,
  isValidEvmAddress,
  isValidIban,
  isValidTronAddress,
  maskPayoutDetails,
  PAYOUT_METHOD_KEYS,
  PAYOUT_METHODS,
  validatePayoutDetails,
} from './payout-methods';

describe('payout method catalogue', () => {
  it('covers every launch method in SPEC FIN-4', () => {
    const types = new Set(Object.values(PAYOUT_METHODS).map((m) => m.type));
    for (const t of [
      'BANK_WIRE',
      'CRYPTO',
      'PAYPAL',
      'WISE',
      'SKRILL',
      'NETELLER',
      'PAYONEER',
      'RISE',
      'CHALLENGE_CREDIT',
    ]) {
      expect(types.has(t as never)).toBe(true);
    }
    for (const key of ['usdt_trc20', 'usdt_erc20', 'usdc_erc20', 'btc', 'eth'])
      expect(PAYOUT_METHOD_KEYS).toContain(key);
  });

  it('gives every method at least one required field and a preview field', () => {
    for (const m of Object.values(PAYOUT_METHODS)) {
      expect(m.fields.some((f) => f.required)).toBe(true);
      expect(m.fields.some((f) => 'preview' in f && f.preview)).toBe(true);
    }
  });
});

describe('field checks', () => {
  it('validates IBAN checksums', () => {
    expect(isValidIban('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(isValidIban('DE89370400440532013000')).toBe(true);
    expect(isValidIban('GB82WEST12345698765433')).toBe(false); // last digit changed
    expect(isValidIban('not an iban')).toBe(false);
  });

  it('validates Tron addresses with their Base58Check checksum', () => {
    expect(isValidTronAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')).toBe(true);
    expect(isValidTronAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u')).toBe(false);
    expect(isValidTronAddress('0xdAC17F958D2ee523a2206206994597C13D831ec7')).toBe(false);
  });

  it('validates Bitcoin legacy, script, SegWit and Taproot addresses', () => {
    expect(isValidBtcAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toBe(true);
    expect(isValidBtcAddress('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toBe(true);
    expect(isValidBtcAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toBe(true);
    expect(isValidBtcAddress('bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297')).toBe(true);
    expect(isValidBtcAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb')).toBe(false);
    expect(isValidBtcAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdr')).toBe(false);
    expect(isValidBtcAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')).toBe(false);
  });

  it('checks EVM address shape', () => {
    expect(isValidEvmAddress('0xdAC17F958D2ee523a2206206994597C13D831ec7')).toBe(true);
    expect(isValidEvmAddress('0xdAC17F958D2ee523a2206206994597C13D831ec')).toBe(false);
    expect(isValidEvmAddress(`0x${'0'.repeat(40)}`)).toBe(false);
  });
});

describe('validatePayoutDetails', () => {
  it('normalises good details and drops unknown fields', () => {
    const r = validatePayoutDetails('bank_sepa', {
      accountHolder: ' Jane Trader ',
      iban: 'gb82 west 1234 5698 7654 32',
      extra: 'dropped',
    });
    expect(r).toEqual({
      ok: true,
      details: { accountHolder: 'Jane Trader', iban: 'GB82WEST12345698765432' },
    });
  });

  it('reports each bad or missing field', () => {
    const r = validatePayoutDetails('usdt_trc20', { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.address).toMatch(/TRC-20/);
    const missing = validatePayoutDetails('bank_swift', {});
    expect(missing.ok).toBe(false);
    if (!missing.ok)
      expect(Object.keys(missing.errors).sort()).toEqual([
        'accountHolder',
        'accountNumber',
        'bankCountry',
        'bankName',
        'swift',
      ]);
    expect(validatePayoutDetails('cheque', {}).ok).toBe(false);
    expect(validatePayoutDetails('__proto__', {}).ok).toBe(false);
  });

  it('masks details for display', () => {
    expect(maskPayoutDetails('usdt_trc20', { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' })).toBe(
      'USDT (TRC-20) · TR…Lj6t',
    );
    expect(maskPayoutDetails('paypal', { email: 'jane.doe@example.com' })).toBe('PayPal · ja…@example.com');
  });
});
