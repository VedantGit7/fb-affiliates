/**
 * Payout currencies (P2 step 2.7, decided 2026-12-06): USD by default; a partner can be paid in
 * any of the world's currencies (ISO 4217, the ones in use today) or, on a crypto method, in the
 * method's coin. Each payout method says which currencies it can pay in.
 *
 * Amounts are stored as whole numbers of the currency's smallest unit ("minor units"), with the
 * ISO 4217 number of decimals: 2 for most currencies, 0 for JPY or KRW, 3 for KWD or BHD. Coins
 * use 2 decimals for the dollar stablecoins (USDT, USDC), 8 for Bitcoin and 6 for Ether, so one
 * payment of up to 21 BTC or 2,147 ETH fits the 32-bit amount columns.
 *
 * Browser-safe (no Node APIs): the pickers use it too.
 */

/** ISO 4217 currencies in use (funds codes, metals and withdrawn currencies are left out). */
// biome-ignore format: a compact table
export const FIAT_CODES = [
  'AED', 'AFN', 'ALL', 'AMD', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN', 'BAM', 'BBD', 'BDT', 'BHD', 'BIF',
  'BMD', 'BND', 'BOB', 'BRL', 'BSD', 'BTN', 'BWP', 'BYN', 'BZD', 'CAD', 'CDF', 'CHF', 'CLP', 'CNY',
  'COP', 'CRC', 'CUP', 'CVE', 'CZK', 'DJF', 'DKK', 'DOP', 'DZD', 'EGP', 'ERN', 'ETB', 'EUR', 'FJD',
  'FKP', 'GBP', 'GEL', 'GHS', 'GIP', 'GMD', 'GNF', 'GTQ', 'GYD', 'HKD', 'HNL', 'HTG', 'HUF', 'IDR',
  'ILS', 'INR', 'IQD', 'IRR', 'ISK', 'JMD', 'JOD', 'JPY', 'KES', 'KGS', 'KHR', 'KMF', 'KPW', 'KRW',
  'KWD', 'KYD', 'KZT', 'LAK', 'LBP', 'LKR', 'LRD', 'LSL', 'LYD', 'MAD', 'MDL', 'MGA', 'MKD', 'MMK',
  'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK', 'MXN', 'MYR', 'MZN', 'NAD', 'NGN', 'NIO', 'NOK', 'NPR',
  'NZD', 'OMR', 'PAB', 'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'PYG', 'QAR', 'RON', 'RSD', 'RUB', 'RWF',
  'SAR', 'SBD', 'SCR', 'SDG', 'SEK', 'SGD', 'SHP', 'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SVC', 'SYP',
  'SZL', 'THB', 'TJS', 'TMT', 'TND', 'TOP', 'TRY', 'TTD', 'TWD', 'TZS', 'UAH', 'UGX', 'USD', 'UYU',
  'UZS', 'VED', 'VES', 'VND', 'VUV', 'WST', 'XAF', 'XCD', 'XCG', 'XOF', 'XPF', 'YER', 'ZAR', 'ZMW',
  'ZWG',
] as const;

/** The coins crypto payout methods pay in. */
export const COIN_CODES = ['USDT', 'USDC', 'BTC', 'ETH'] as const;

export type FiatCode = (typeof FIAT_CODES)[number];
export type CoinCode = (typeof COIN_CODES)[number];

const FIAT = new Set<string>(FIAT_CODES);
const COINS = new Set<string>(COIN_CODES);

// biome-ignore format: a compact table
const ZERO_DECIMALS = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF',
  'XOF', 'XPF',
]);
const THREE_DECIMALS = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);
const COIN_DECIMALS: Record<CoinCode, number> = { USDT: 2, USDC: 2, BTC: 8, ETH: 6 };

/** Stablecoins paid one-for-one with the US dollar unless finance enters another rate. */
export const PEGGED_TO_USD: ReadonlySet<string> = new Set(['USDT', 'USDC']);

/** The coin a crypto payout method pays in (its currency cannot be changed). */
export const METHOD_COIN: Readonly<Record<string, CoinCode>> = {
  usdt_trc20: 'USDT',
  usdt_erc20: 'USDT',
  usdc_erc20: 'USDC',
  btc: 'BTC',
  eth: 'ETH',
};

const NAME_OVERRIDES: Record<string, string> = {
  USDT: 'Tether',
  USDC: 'USD Coin',
  BTC: 'Bitcoin',
  ETH: 'Ether',
  XCG: 'Caribbean guilder',
  ZWG: 'Zimbabwe gold',
  SLE: 'Sierra Leonean leone',
  VED: 'Venezuelan bolívar (digital)',
  VES: 'Venezuelan bolívar',
};

export function isFiat(code: unknown): code is FiatCode {
  return typeof code === 'string' && FIAT.has(code);
}

export function isCoin(code: unknown): code is CoinCode {
  return typeof code === 'string' && COINS.has(code);
}

export function isCurrency(code: unknown): code is FiatCode | CoinCode {
  return isFiat(code) || isCoin(code);
}

/** "eur " → "EUR" when it is a currency we pay in, else null. */
export function normaliseCurrency(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return isCurrency(code) ? code : null;
}

/** Decimals of the currency's minor unit. */
export function currencyDecimals(code: string): number {
  if (isCoin(code)) return COIN_DECIMALS[code];
  if (ZERO_DECIMALS.has(code)) return 0;
  if (THREE_DECIMALS.has(code)) return 3;
  return 2;
}

let displayNames: Intl.DisplayNames | null | undefined;
const nameCache = new Map<string, string>();

/** "Euro", "Japanese Yen", "Tether"; the code itself when the name is unknown. */
export function currencyName(code: string): string {
  const cached = nameCache.get(code);
  if (cached) return cached;
  let name = NAME_OVERRIDES[code];
  if (!name) {
    if (displayNames === undefined) {
      try {
        displayNames = new Intl.DisplayNames(['en'], { type: 'currency' });
      } catch {
        displayNames = null;
      }
    }
    name = displayNames?.of(code) ?? code;
  }
  nameCache.set(code, name);
  return name;
}

const localNames = new Map<string, Intl.DisplayNames | null>();
/** The currency's name in a language; English when it is not known. */
export function currencyNameIn(code: string, locale = 'en'): string {
  if (locale === 'en' || isCoin(code)) return currencyName(code);
  let names = localNames.get(locale);
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames([locale], { type: 'currency', fallback: 'none' });
    } catch {
      names = null;
    }
    localNames.set(locale, names);
  }
  try {
    return names?.of(code) ?? currencyName(code);
  } catch {
    return currencyName(code);
  }
}

export interface CurrencyOption {
  code: string;
  name: string;
  coin: boolean;
}

let options: CurrencyOption[] | null = null;

/** Every currency, fiat by name then the coins. */
export function currencyOptions(): CurrencyOption[] {
  if (!options) {
    options = [
      ...FIAT_CODES.map((code) => ({ code, name: currencyName(code), coin: false })).sort((a, b) =>
        a.name.localeCompare(b.name, 'en'),
      ),
      ...COIN_CODES.map((code) => ({ code, name: currencyName(code), coin: true })),
    ];
  }
  return options;
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/**
 * Ranked search: an exact code first, then names that start with the text, then a word of the
 * name ("rupee" finds the Indian and Pakistani rupees, "india" the Indian rupee), then a code that
 * starts with it, then the text anywhere in the name.
 */
export function searchCurrencies(query: string, among: readonly CurrencyOption[] = currencyOptions()) {
  const q = fold(query);
  if (!q) return [...among];
  const scored: { o: CurrencyOption; score: number }[] = [];
  for (const o of among) {
    const code = o.code.toLowerCase();
    const name = fold(o.name);
    let score = 0;
    if (code === q) score = 100;
    else if (name.startsWith(q)) score = 80;
    else if (name.split(/[\s()-]+/).some((w) => w.startsWith(q))) score = 60;
    else if (code.startsWith(q)) score = 50;
    else if (q.length >= 3 && name.includes(q)) score = 40;
    if (score) scored.push({ o, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.o.name.localeCompare(b.o.name, 'en')).map((s) => s.o);
}

/**
 * The currencies a payout method can pay in: its coin for a crypto method, otherwise the list
 * set for the method (empty = any fiat currency).
 */
export function methodCurrencies(methodKey: string, configured: readonly string[]): string[] {
  const coin = METHOD_COIN[methodKey];
  if (coin) return [coin];
  const list = configured.filter(isFiat);
  return list.length ? list : [...FIAT_CODES];
}

/** The currency a new account of this method starts in: its coin, USD when allowed, else the first. */
export function defaultMethodCurrency(methodKey: string, configured: readonly string[]): string {
  const list = methodCurrencies(methodKey, configured);
  return list.includes('USD') ? 'USD' : (list[0] ?? 'USD');
}

/** "1234.5" style decimal text for an amount in minor units (CSV files, invoices). */
export function minorToDecimal(minor: number, code: string): string {
  const d = currencyDecimals(code);
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(minor));
  if (d === 0) return `${sign}${abs}`;
  const s = String(abs).padStart(d + 1, '0');
  return `${sign}${s.slice(0, -d)}.${s.slice(-d)}`;
}

/** "€1,234.50", "¥1,235", "0.01234567 BTC". */
export function formatMoney(minor: number, code: string, locale = 'en-US'): string {
  const d = currencyDecimals(code);
  if (isCoin(code)) {
    const n = Number(minorToDecimal(minor, code));
    return `${n.toLocaleString(locale, { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d })} ${code}`;
  }
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    }).format(minor / 10 ** d);
  } catch {
    return `${minorToDecimal(minor, code)} ${code}`;
  }
}

/**
 * Converts an amount in the base currency's minor units to the payout currency's minor units.
 * `basePerUnit` is how many base units one unit of the payout currency is worth (the stored rate).
 * Rounds half up; null when the result would not fit a 32-bit amount.
 */
export function convertMinor(
  baseMinor: number,
  baseCode: string,
  payoutCode: string,
  basePerUnit: number,
): number | null {
  if (!(basePerUnit > 0)) return null;
  const base = baseMinor / 10 ** currencyDecimals(baseCode);
  const out = Math.round((base / basePerUnit) * 10 ** currencyDecimals(payoutCode));
  return Number.isSafeInteger(out) && Math.abs(out) <= 2_147_483_647 ? out : null;
}
