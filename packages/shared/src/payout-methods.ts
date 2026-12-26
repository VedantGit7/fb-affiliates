/**
 * Payout methods offered at launch (SPEC FIN-4, FIN-4b).
 *
 * What each method needs from the partner (the details form) and how those details are
 * checked lives here, in code. What the firm configures per brand (on or off, minimum, fees,
 * countries, currencies, processing time) lives in the `payout_methods` table, keyed by the
 * same method key. Server-side only (uses node:crypto for address checksums).
 */
import { createHash } from 'node:crypto';
import { isCountry, normaliseCountry } from './countries';

export type PayoutMethodType =
  | 'BANK_WIRE'
  | 'CRYPTO'
  | 'PAYPAL'
  | 'WISE'
  | 'SKRILL'
  | 'NETELLER'
  | 'PAYONEER'
  | 'RISE'
  | 'CHALLENGE_CREDIT';

export type FieldKind =
  | 'text'
  | 'email'
  | 'iban'
  | 'swift'
  | 'country'
  | 'tron_address'
  | 'evm_address'
  | 'btc_address';

export interface PayoutField {
  key: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** Shown (masked) in lists so a partner can tell their accounts apart. */
  preview?: boolean;
}

export interface PayoutMethodDefinition {
  key: string;
  type: PayoutMethodType;
  label: string;
  /** Crypto network, shown next to the address field. */
  network?: string;
  fields: readonly PayoutField[];
}

const holder: PayoutField = {
  key: 'accountHolder',
  label: 'Account holder name',
  kind: 'text',
  required: true,
};
const walletEmail = (label: string): PayoutField => ({
  key: 'email',
  label,
  kind: 'email',
  required: true,
  preview: true,
});
const address = (kind: FieldKind): PayoutField => ({
  key: 'address',
  label: 'Wallet address',
  kind,
  required: true,
  preview: true,
});

export const PAYOUT_METHODS = {
  bank_swift: {
    key: 'bank_swift',
    type: 'BANK_WIRE',
    label: 'Bank wire (SWIFT)',
    fields: [
      holder,
      { key: 'bankName', label: 'Bank name', kind: 'text', required: true },
      { key: 'swift', label: 'SWIFT / BIC', kind: 'swift', required: true },
      { key: 'accountNumber', label: 'Account number or IBAN', kind: 'text', required: true, preview: true },
      { key: 'bankCountry', label: 'Bank country', kind: 'country', required: true },
      { key: 'bankAddress', label: 'Bank address', kind: 'text', required: false },
    ],
  },
  bank_sepa: {
    key: 'bank_sepa',
    type: 'BANK_WIRE',
    label: 'Bank transfer (SEPA)',
    fields: [
      holder,
      { key: 'iban', label: 'IBAN', kind: 'iban', required: true, preview: true },
      { key: 'bic', label: 'BIC', kind: 'swift', required: false },
    ],
  },
  usdt_trc20: {
    key: 'usdt_trc20',
    type: 'CRYPTO',
    label: 'USDT (TRC-20)',
    network: 'Tron',
    fields: [address('tron_address')],
  },
  usdt_erc20: {
    key: 'usdt_erc20',
    type: 'CRYPTO',
    label: 'USDT (ERC-20)',
    network: 'Ethereum',
    fields: [address('evm_address')],
  },
  usdc_erc20: {
    key: 'usdc_erc20',
    type: 'CRYPTO',
    label: 'USDC (ERC-20)',
    network: 'Ethereum',
    fields: [address('evm_address')],
  },
  btc: { key: 'btc', type: 'CRYPTO', label: 'Bitcoin', network: 'Bitcoin', fields: [address('btc_address')] },
  eth: { key: 'eth', type: 'CRYPTO', label: 'Ether', network: 'Ethereum', fields: [address('evm_address')] },
  paypal: { key: 'paypal', type: 'PAYPAL', label: 'PayPal', fields: [walletEmail('PayPal email')] },
  wise: { key: 'wise', type: 'WISE', label: 'Wise', fields: [holder, walletEmail('Wise email')] },
  skrill: { key: 'skrill', type: 'SKRILL', label: 'Skrill', fields: [walletEmail('Skrill email')] },
  neteller: { key: 'neteller', type: 'NETELLER', label: 'Neteller', fields: [walletEmail('Neteller email')] },
  payoneer: { key: 'payoneer', type: 'PAYONEER', label: 'Payoneer', fields: [walletEmail('Payoneer email')] },
  rise: { key: 'rise', type: 'RISE', label: 'Rise', fields: [walletEmail('Rise email')] },
  challenge_credit: {
    key: 'challenge_credit',
    type: 'CHALLENGE_CREDIT',
    label: 'Challenge credit',
    // Paid as a free challenge or voucher on the partner's own trader account
    fields: [
      {
        key: 'traderEmail',
        label: 'Your Funded Beyond trader email',
        kind: 'email',
        required: true,
        preview: true,
      },
    ],
  },
} as const satisfies Record<string, PayoutMethodDefinition>;

export type PayoutMethodKey = keyof typeof PAYOUT_METHODS;
export const PAYOUT_METHOD_KEYS = Object.keys(PAYOUT_METHODS) as PayoutMethodKey[];

export function isPayoutMethodKey(value: unknown): value is PayoutMethodKey {
  return typeof value === 'string' && Object.hasOwn(PAYOUT_METHODS, value);
}

// ─── Field checks ────────────────────────────────────────────────────

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SWIFT = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function sha256(data: Uint8Array): Buffer {
  return createHash('sha256').update(data).digest();
}

/** Decodes a Base58Check string and checks its 4-byte double-SHA-256 checksum. */
function base58CheckPayload(value: string): Buffer | null {
  let n = 0n;
  for (const ch of value) {
    const digit = BASE58.indexOf(ch);
    if (digit < 0) return null;
    n = n * 58n + BigInt(digit);
  }
  const hex = n.toString(16);
  const body = Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex');
  const leadingZeros = value.length - value.replace(/^1+/, '').length;
  const bytes = Buffer.concat([Buffer.alloc(leadingZeros), body]);
  if (bytes.length < 5) return null;
  const payload = bytes.subarray(0, -4);
  const checksum = sha256(sha256(payload)).subarray(0, 4);
  return checksum.equals(bytes.subarray(-4)) ? payload : null;
}

/** IBAN: country, check digits and the ISO 7064 mod-97 checksum. */
export function isValidIban(value: string): boolean {
  const iban = value.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch >= 'A' ? (ch.charCodeAt(0) - 55).toString() : ch;
    for (const digit of code) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** Tron address: Base58Check, version byte 0x41, 21-byte payload. */
export function isValidTronAddress(value: string): boolean {
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value)) return false;
  const payload = base58CheckPayload(value);
  return payload !== null && payload.length === 21 && payload[0] === 0x41;
}

/**
 * EVM address: 0x plus 40 hex digits. Mixed-case (EIP-55) checksums need Keccak-256, which
 * Node's crypto does not provide, so the case checksum is not verified here.
 */
export function isValidEvmAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value) && !/^0x0{40}$/.test(value);
}

const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function bech32Polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= gen[i];
  }
  return chk >>> 0;
}

/** Bitcoin mainnet address: legacy (1…), script (3…) or SegWit/Taproot (bc1…, bech32/bech32m). */
export function isValidBtcAddress(value: string): boolean {
  if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(value)) {
    const payload = base58CheckPayload(value);
    return payload !== null && payload.length === 21 && (payload[0] === 0x00 || payload[0] === 0x05);
  }
  const lower = value.toLowerCase();
  if (value !== lower && value !== value.toUpperCase()) return false;
  if (!/^bc1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{8,87}$/.test(lower)) return false;
  const data = [...lower.slice(3)].map((c) => BECH32.indexOf(c));
  const hrp = [...'bc'].map((c) => c.charCodeAt(0));
  const expanded = [...hrp.map((c) => c >> 5), 0, ...hrp.map((c) => c & 31), ...data];
  const check = bech32Polymod(expanded);
  const witnessVersion = data[0];
  // bech32 (constant 1) for SegWit v0; bech32m (0x2bc830a3) for v1+ (Taproot)
  return witnessVersion === 0 ? check === 1 : check === 0x2bc830a3;
}

function checkField(field: PayoutField, raw: string): string | null {
  switch (field.kind) {
    case 'email':
      return EMAIL.test(raw) ? null : 'Enter a valid email address';
    case 'iban':
      return isValidIban(raw) ? null : 'This IBAN is not valid';
    case 'swift':
      return SWIFT.test(raw) ? null : 'Enter an 8 or 11 character SWIFT/BIC code';
    case 'country':
      return isCountry(raw) ? null : 'Choose a country from the list';
    case 'tron_address':
      return isValidTronAddress(raw) ? null : 'This is not a valid TRC-20 (Tron) address';
    case 'evm_address':
      return isValidEvmAddress(raw) ? null : 'This is not a valid Ethereum address';
    case 'btc_address':
      return isValidBtcAddress(raw) ? null : 'This is not a valid Bitcoin address';
    default:
      return raw.length <= 200 ? null : 'Too long';
  }
}

function normalise(field: PayoutField, raw: string): string {
  const v = raw.trim();
  if (field.kind === 'country') return normaliseCountry(v) ?? v.toUpperCase();
  if (field.kind === 'iban' || field.kind === 'swift') {
    return v.replace(/\s+/g, '').toUpperCase();
  }
  if (field.kind === 'email') return v.toLowerCase();
  return v;
}

export type PayoutDetailsResult =
  | { ok: true; details: Record<string, string> }
  | { ok: false; errors: Record<string, string> };

/** Checks and normalises a partner's payout details. Unknown fields are dropped. */
export function validatePayoutDetails(methodKey: string, input: unknown): PayoutDetailsResult {
  if (!isPayoutMethodKey(methodKey)) return { ok: false, errors: { method: 'Unknown payout method' } };
  const source = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const details: Record<string, string> = {};
  const errors: Record<string, string> = {};
  for (const field of PAYOUT_METHODS[methodKey].fields) {
    const raw = source[field.key];
    const value = typeof raw === 'string' ? normalise(field, raw) : '';
    if (!value) {
      if (field.required) errors[field.key] = `${field.label} is required`;
      continue;
    }
    const problem = checkField(field, value);
    if (problem) errors[field.key] = problem;
    else details[field.key] = value;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, details };
}

/** A short, masked description such as "USDT (TRC-20) · TJ…k9F2", safe to show in lists. */
export function maskPayoutDetails(methodKey: PayoutMethodKey, details: Record<string, string>): string {
  const method = PAYOUT_METHODS[methodKey];
  const field = method.fields.find((f: PayoutField) => f.preview && details[f.key]);
  if (!field) return method.label;
  const value = details[field.key];
  let masked: string;
  if (field.kind === 'email') {
    const [user, domain] = value.split('@');
    masked = `${user.slice(0, 2)}…@${domain}`;
  } else {
    masked = value.length <= 8 ? `…${value.slice(-2)}` : `${value.slice(0, 2)}…${value.slice(-4)}`;
  }
  return `${method.label} · ${masked}`;
}
