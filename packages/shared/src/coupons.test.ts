import { describe, expect, it } from 'vitest';
import {
  COUPON_DEFAULTS,
  cleanCode,
  codeFromPattern,
  codeProblem,
  couponLimits,
  couponNotCounted,
  couponSettings,
  couponState,
  datesProblem,
  defaultEnd,
  discountProblem,
  effectiveLimits,
  patternHasToken,
} from './coupons';

const now = new Date('2026-12-31T10:00:00Z');
const days = (n: number) => new Date(now.getTime() + n * 86_400_000);

describe('coupon rules', () => {
  it('fills in the defaults and keeps stored values inside their bounds', () => {
    expect(couponSettings(null)).toEqual(COUPON_DEFAULTS);
    const s = couponSettings({
      needsApproval: false,
      maxPercent: 500,
      maxActive: 2.6,
      minLength: 10,
      maxLength: 5,
      defaultMaxUses: 0,
      blockedWords: ['free ', 'free', 'te-st', 7],
    });
    expect(s.needsApproval).toBe(false);
    expect(s.partnerRequests).toBe(true);
    expect(s.maxPercent).toBe(100);
    expect(s.maxActive).toBe(3);
    expect(s.minLength).toBe(10);
    expect(s.maxLength).toBe(10);
    expect(s.defaultMaxUses).toBe(1);
    expect(s.blockedWords).toEqual(['FREE', 'TEST']);
  });

  it('takes a partner’s own limits over the programme’s', () => {
    const own = couponLimits({ maxPercent: 30, maxActive: 'x', maxDays: 0 });
    expect(own).toEqual({ maxPercent: 30, maxFixed: null, maxActive: null, maxDays: 1 });
    expect(effectiveLimits(COUPON_DEFAULTS, own)).toEqual({
      maxPercent: 30,
      maxFixed: 50,
      maxActive: 3,
      maxDays: 1,
    });
  });
});

describe('codes', () => {
  it('cleans a typed code and says what is wrong with it', () => {
    expect(cleanCode('  mara  summer_20 ')).toBe('MARA-SUMMER-20');
    expect(codeProblem('MARA20', COUPON_DEFAULTS)).toBeNull();
    expect(codeProblem('', COUPON_DEFAULTS)).toBe('Type a code');
    expect(codeProblem('MAR', COUPON_DEFAULTS)).toBe('Use 4 to 20 characters');
    expect(codeProblem('MARA!', COUPON_DEFAULTS)).toBe('Use only letters, digits and hyphens');
    expect(codeProblem('-MARA', COUPON_DEFAULTS)).toBe('A code cannot start or end with a hyphen');
    expect(codeProblem('MY-TE-ST', COUPON_DEFAULTS)).toBe('A code cannot contain "TEST"');
    // Staff are not held to the blocked words or the partners' lengths
    expect(codeProblem('TEST', COUPON_DEFAULTS, { staff: true })).toBeNull();
    expect(codeProblem('AB', COUPON_DEFAULTS, { staff: true })).toBe('Use 3 to 40 characters');
  });

  it('keeps discounts and dates within the limits', () => {
    const limits = effectiveLimits(COUPON_DEFAULTS, couponLimits({}));
    expect(discountProblem({ discountType: 'PERCENTAGE', discountValue: 20 }, limits)).toBeNull();
    expect(discountProblem({ discountType: 'PERCENTAGE', discountValue: 21 }, limits)).toBe(
      'The discount can be at most 20%',
    );
    expect(discountProblem({ discountType: 'FIXED', discountValue: 60 }, limits)).toBe(
      'The discount can be at most $50',
    );
    expect(discountProblem({ discountType: 'FIXED', discountValue: 0 }, limits)).toBe(
      'The discount must be above 0',
    );
    expect(datesProblem({ startsAt: null, expiresAt: days(90) }, 90, now)).toBeNull();
    expect(datesProblem({ startsAt: null, expiresAt: days(91) }, 90, now)).toBe(
      'A code can last at most 90 days',
    );
    expect(datesProblem({ startsAt: days(10), expiresAt: days(95) }, 90, now)).toBeNull();
    expect(datesProblem({ startsAt: days(10), expiresAt: days(5) }, 90, now)).toBe(
      'The end date must be after the start',
    );
    expect(defaultEnd(null, 30, now)).toEqual(days(30));
    expect(defaultEnd(days(5), 30, now)).toEqual(days(35));
  });

  it('makes a code per partner from a pattern', () => {
    const p = { referralCode: 'MARAMA-510E', name: 'Mára  de la Cruz' };
    expect(codeFromPattern('{FIRST}20', p)).toBe('MARA20');
    expect(codeFromPattern('{name}-fb', p)).toBe('MARADELACRUZ-FB');
    expect(codeFromPattern('{CODE}', p)).toBe('MARAMA510E');
    expect(codeFromPattern('{FIRST}', { referralCode: 'X', name: null })).toBe('');
    expect(patternHasToken('SUMMER')).toBe(false);
    expect(patternHasToken('{first}10')).toBe(true);
  });
});

describe('whether a code credits its partner', () => {
  const code = { isActive: true, startsAt: null, expiresAt: days(10), maxUses: 2 };
  it('credits a live code and says why another does not', () => {
    expect(couponState(code, 1, now)).toBe('ACTIVE');
    expect(couponNotCounted(couponState(code, 1, now))).toBeNull();
    expect(couponState(code, 2, now)).toBe('USED_UP');
    expect(couponState({ ...code, isActive: false }, 0, now)).toBe('PAUSED');
    expect(couponState(code, 0, days(10))).toBe('EXPIRED');
    expect(couponState({ ...code, startsAt: days(1) }, 0, now)).toBe('SCHEDULED');
    expect(couponNotCounted('EXPIRED')).toBe('the code had ended');
  });
});
