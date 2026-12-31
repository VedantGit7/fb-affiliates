/**
 * Promo codes (SPEC PRT-5, MTR-6; OPEN-ITEMS 6.70): the programme's rules for codes partners ask
 * for, limits per partner, the code format, codes made from a pattern, and whether a code still
 * credits its partner.
 *
 * Staff are not held to the limits: they decide. The limits apply to what partners ask for, and to
 * the codes masters make for their subs (within the master's own limits). Every value is an example
 * staff change on Coupons → Settings.
 */

export interface CouponSettings {
  /** Partners may ask for codes of their own in the portal */
  partnerRequests: boolean;
  /** What partners ask for waits for staff; off: a request within the limits goes live at once */
  needsApproval: boolean;
  /** Masters may make codes for their own sub-affiliates (within the master's limits) */
  masterCodes: boolean;
  /** Highest percentage discount a partner may ask for */
  maxPercent: number;
  /** Highest fixed discount, in US dollars */
  maxFixed: number;
  /** Codes a partner may have at once: live ones and ones waiting, made by them or for them */
  maxActive: number;
  /** Longest a requested code may last, in days */
  maxDays: number;
  /** Uses a requested code gets unless the partner asks for fewer (null: no limit) */
  defaultMaxUses: number | null;
  minLength: number;
  maxLength: number;
  /** Words a requested code may not contain, in capitals */
  blockedWords: string[];
}

export const COUPON_DEFAULTS: CouponSettings = {
  partnerRequests: true,
  needsApproval: true,
  masterCodes: true,
  maxPercent: 20,
  maxFixed: 50,
  maxActive: 3,
  maxDays: 90,
  defaultMaxUses: null,
  minLength: 4,
  maxLength: 20,
  blockedWords: ['ADMIN', 'STAFF', 'TEST'],
};

/** Bounds staff can set (the settings screen and its API check them) */
export const COUPON_BOUNDS = {
  maxPercent: [1, 100],
  maxFixed: [1, 100_000],
  maxActive: [1, 1000],
  maxDays: [1, 3650],
  defaultMaxUses: [1, 1_000_000],
  minLength: [3, 40],
  maxLength: [3, 40],
} as const;

const num = (v: unknown, fallback: number, [lo, hi]: readonly [number, number]) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

/** A blocked word as stored: capitals, letters and digits only */
export const cleanWord = (w: string) => w.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The stored rules over the defaults; values out of bounds are brought inside them. */
export function couponSettings(stored: unknown): CouponSettings {
  const s = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const d = COUPON_DEFAULTS;
  const bool = (k: 'partnerRequests' | 'needsApproval' | 'masterCodes') =>
    typeof s[k] === 'boolean' ? (s[k] as boolean) : d[k];
  const minLength = Math.round(num(s.minLength, d.minLength, COUPON_BOUNDS.minLength));
  const maxLength = Math.max(minLength, Math.round(num(s.maxLength, d.maxLength, COUPON_BOUNDS.maxLength)));
  const words = Array.isArray(s.blockedWords)
    ? [...new Set(s.blockedWords.filter((w): w is string => typeof w === 'string').map(cleanWord))].filter(
        Boolean,
      )
    : d.blockedWords;
  return {
    partnerRequests: bool('partnerRequests'),
    needsApproval: bool('needsApproval'),
    masterCodes: bool('masterCodes'),
    maxPercent: num(s.maxPercent, d.maxPercent, COUPON_BOUNDS.maxPercent),
    maxFixed: num(s.maxFixed, d.maxFixed, COUPON_BOUNDS.maxFixed),
    maxActive: Math.round(num(s.maxActive, d.maxActive, COUPON_BOUNDS.maxActive)),
    maxDays: Math.round(num(s.maxDays, d.maxDays, COUPON_BOUNDS.maxDays)),
    defaultMaxUses:
      s.defaultMaxUses === null || s.defaultMaxUses === undefined
        ? d.defaultMaxUses
        : Math.round(num(s.defaultMaxUses, 1, COUPON_BOUNDS.defaultMaxUses)),
    minLength,
    maxLength,
    blockedWords: words.slice(0, 200),
  };
}

/** A partner's own limits, over the programme's; a missing one is the programme's. */
export interface CouponLimits {
  maxPercent: number | null;
  maxFixed: number | null;
  maxActive: number | null;
  maxDays: number | null;
}

export const LIMIT_KEYS = ['maxPercent', 'maxFixed', 'maxActive', 'maxDays'] as const;

export function couponLimits(stored: unknown): CouponLimits {
  const s = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const pick = (k: (typeof LIMIT_KEYS)[number]) => {
    const v = s[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const n = num(v, 0, COUPON_BOUNDS[k]);
    return k === 'maxActive' || k === 'maxDays' ? Math.round(n) : n;
  };
  return {
    maxPercent: pick('maxPercent'),
    maxFixed: pick('maxFixed'),
    maxActive: pick('maxActive'),
    maxDays: pick('maxDays'),
  };
}

export type EffectiveLimits = Pick<CouponSettings, (typeof LIMIT_KEYS)[number]>;

export function effectiveLimits(settings: CouponSettings, own: CouponLimits): EffectiveLimits {
  return {
    maxPercent: own.maxPercent ?? settings.maxPercent,
    maxFixed: own.maxFixed ?? settings.maxFixed,
    maxActive: own.maxActive ?? settings.maxActive,
    maxDays: own.maxDays ?? settings.maxDays,
  };
}

/** A code as stored: trimmed, capitals, spaces and underscores made hyphens. */
export function cleanCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-');
}

/** What is wrong with a code a partner chose (null: fine). Staff codes skip the blocked words. */
export function codeProblem(
  code: string,
  settings: Pick<CouponSettings, 'minLength' | 'maxLength' | 'blockedWords'>,
  opts: { staff?: boolean } = {},
): string | null {
  if (!code) return 'Type a code';
  if (!/^[A-Z0-9-]+$/.test(code)) return 'Use only letters, digits and hyphens';
  if (/^-|-$/.test(code)) return 'A code cannot start or end with a hyphen';
  const [lo, hi] = opts.staff ? [3, 40] : [settings.minLength, settings.maxLength];
  if (code.length < lo || code.length > hi) return `Use ${lo} to ${hi} characters`;
  if (!opts.staff) {
    const plain = code.replace(/-/g, '');
    const word = settings.blockedWords.find((w) => w && plain.includes(w));
    if (word) return `A code cannot contain "${word}"`;
  }
  return null;
}

export type DiscountType = 'PERCENTAGE' | 'FIXED';

/** What is wrong with a discount a partner asked for (null: fine). */
export function discountProblem(
  d: { discountType: DiscountType; discountValue: number },
  limits: Pick<EffectiveLimits, 'maxPercent' | 'maxFixed'>,
): string | null {
  if (!Number.isFinite(d.discountValue) || d.discountValue <= 0) return 'The discount must be above 0';
  if (d.discountType === 'PERCENTAGE') {
    if (d.discountValue > limits.maxPercent) return `The discount can be at most ${limits.maxPercent}%`;
  } else if (d.discountValue > limits.maxFixed) return `The discount can be at most $${limits.maxFixed}`;
  return null;
}

/** What is wrong with the dates a partner asked for (null: fine). */
export function datesProblem(
  d: { startsAt: Date | null; expiresAt: Date | null },
  maxDays: number,
  now: Date,
): string | null {
  const from = d.startsAt && d.startsAt > now ? d.startsAt : now;
  if (d.expiresAt && d.expiresAt <= from) return 'The end date must be after the start';
  if (d.startsAt && d.startsAt.getTime() - now.getTime() > 365 * 86_400_000)
    return 'A code can start at most a year from now';
  const last = new Date(from.getTime() + maxDays * 86_400_000);
  if (d.expiresAt && d.expiresAt.getTime() > last.getTime() + 60_000)
    return `A code can last at most ${maxDays} days`;
  return null;
}

/** The end a requested code gets when the partner chose none: the longest allowed. */
export function defaultEnd(startsAt: Date | null, maxDays: number, now: Date): Date {
  const from = startsAt && startsAt > now ? startsAt : now;
  return new Date(from.getTime() + maxDays * 86_400_000);
}

/** The parts of a name or code a pattern can use: capitals and digits only, at most 12. */
const part = (s: string | null | undefined) =>
  (s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);

export const PATTERN_TOKENS = ['{CODE}', '{NAME}', '{FIRST}'] as const;

/**
 * A code from a pattern, for one partner: {CODE} their referral code (letters and digits only),
 * {NAME} their whole name, {FIRST} their first name. E.g. "{FIRST}20" → "MARA20".
 */
export function codeFromPattern(pattern: string, p: { referralCode: string; name: string | null }): string {
  const first = (p.name ?? '').trim().split(/\s+/)[0] ?? '';
  return cleanCode(
    pattern
      .replace(/\{CODE\}/gi, part(p.referralCode))
      .replace(/\{NAME\}/gi, part(p.name))
      .replace(/\{FIRST\}/gi, part(first)),
  );
}

/** A pattern must use at least one token, or every partner would get the same code. */
export const patternHasToken = (pattern: string) => /\{(CODE|NAME|FIRST)\}/i.test(pattern);

export type CouponState = 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'SCHEDULED' | 'USED_UP';

/** Where a code stands at a moment, given how often it was used before then. */
export function couponState(
  c: { isActive: boolean; startsAt: Date | null; expiresAt: Date | null; maxUses: number | null },
  usesBefore: number,
  at: Date,
): CouponState {
  if (!c.isActive) return 'PAUSED';
  if (c.expiresAt && c.expiresAt <= at) return 'EXPIRED';
  if (c.startsAt && c.startsAt > at) return 'SCHEDULED';
  if (c.maxUses != null && usesBefore >= c.maxUses) return 'USED_UP';
  return 'ACTIVE';
}

/** Why a code does not credit its partner for a sale at `at` (null: it does). */
export function couponNotCounted(state: CouponState): string | null {
  return {
    ACTIVE: null,
    PAUSED: 'the code is turned off',
    EXPIRED: 'the code had ended',
    SCHEDULED: 'the code had not started',
    USED_UP: 'the code was used up',
  }[state];
}
