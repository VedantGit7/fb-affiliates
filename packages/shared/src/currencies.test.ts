import { describe, expect, it } from 'vitest';
import {
  COIN_CODES,
  convertMinor,
  currencyDecimals,
  currencyName,
  currencyOptions,
  defaultMethodCurrency,
  FIAT_CODES,
  formatMoney,
  isCurrency,
  methodCurrencies,
  minorToDecimal,
  normaliseCurrency,
  searchCurrencies,
} from './currencies';

describe('the currency list', () => {
  it('has the ISO currencies in use, once each, and the coins', () => {
    expect(new Set(FIAT_CODES).size).toBe(FIAT_CODES.length);
    expect(FIAT_CODES.length).toBeGreaterThan(150);
    for (const c of FIAT_CODES) expect(c).toMatch(/^[A-Z]{3}$/);
    // Withdrawn currencies are not offered
    for (const gone of ['BGN', 'HRK', 'ANG', 'ZWL', 'SLL', 'CUC']) expect(isCurrency(gone)).toBe(false);
    expect(currencyOptions()).toHaveLength(FIAT_CODES.length + COIN_CODES.length);
    expect(normaliseCurrency(' eur ')).toBe('EUR');
    expect(normaliseCurrency('usdt')).toBe('USDT');
    expect(normaliseCurrency('XXX')).toBeNull();
  });

  it('names and decimals', () => {
    expect(currencyName('EUR')).toBe('Euro');
    expect(currencyName('USDT')).toBe('Tether');
    expect(currencyName('XCG')).toBe('Caribbean guilder');
    expect([currencyDecimals('USD'), currencyDecimals('JPY'), currencyDecimals('KWD')]).toEqual([2, 0, 3]);
    expect([currencyDecimals('BTC'), currencyDecimals('ETH'), currencyDecimals('USDT')]).toEqual([8, 6, 2]);
  });

  it('searches by code, name and word', () => {
    expect(searchCurrencies('eur')[0]?.code).toBe('EUR');
    expect(searchCurrencies('yen')[0]?.code).toBe('JPY');
    expect(searchCurrencies('india')[0]?.code).toBe('INR');
    expect(searchCurrencies('rupee').map((o) => o.code)).toEqual(
      expect.arrayContaining(['INR', 'PKR', 'LKR']),
    );
    expect(searchCurrencies('bitc')[0]?.code).toBe('BTC');
    expect(searchCurrencies('')).toHaveLength(currencyOptions().length);
  });
});

describe('payout methods and amounts', () => {
  it('a crypto method pays in its coin; others in their list or any currency', () => {
    expect(methodCurrencies('usdt_trc20', ['USD', 'EUR'])).toEqual(['USDT']);
    expect(methodCurrencies('btc', [])).toEqual(['BTC']);
    expect(methodCurrencies('bank_sepa', ['EUR', 'nope'])).toEqual(['EUR']);
    expect(methodCurrencies('bank_swift', [])).toHaveLength(FIAT_CODES.length);
    expect(defaultMethodCurrency('bank_sepa', ['EUR'])).toBe('EUR');
    expect(defaultMethodCurrency('bank_swift', [])).toBe('USD');
    expect(defaultMethodCurrency('eth', ['USD'])).toBe('ETH');
  });

  it('writes and formats minor units', () => {
    expect(minorToDecimal(123_456, 'USD')).toBe('1234.56');
    expect(minorToDecimal(-5, 'EUR')).toBe('-0.05');
    expect(minorToDecimal(1500, 'JPY')).toBe('1500');
    expect(minorToDecimal(1_234, 'KWD')).toBe('1.234');
    expect(minorToDecimal(1_234_567, 'BTC')).toBe('0.01234567');
    expect(formatMoney(123_456, 'EUR')).toBe('€1,234.56');
    expect(formatMoney(1500, 'JPY')).toBe('¥1,500');
    expect(formatMoney(1_234_567, 'BTC')).toBe('0.01234567 BTC');
    expect(formatMoney(10_000, 'USDT')).toBe('100.00 USDT');
  });

  it('converts at a rate, rounding half up, and refuses amounts too large', () => {
    // $1,000 at 1.10 dollars per euro = €909.09
    expect(convertMinor(100_000, 'USD', 'EUR', 1.1)).toBe(90_909);
    // $1,000 at 0.0068 dollars per yen = ¥147,059
    expect(convertMinor(100_000, 'USD', 'JPY', 0.0068)).toBe(147_059);
    // $1,000 at $100,000 per bitcoin = 0.01 BTC
    expect(convertMinor(100_000, 'USD', 'BTC', 100_000)).toBe(1_000_000);
    expect(convertMinor(100_000, 'USD', 'USD', 1)).toBe(100_000);
    expect(convertMinor(100_000, 'USD', 'EUR', 0)).toBeNull();
    // 50 BTC does not fit one payment
    expect(convertMinor(500_000_000, 'USD', 'BTC', 100_000)).toBeNull();
  });
});
