import { describe, expect, it } from 'vitest';
import {
  canMoveStatus,
  checkStatusChange,
  normalisePhone,
  normaliseTag,
  normaliseTags,
  normaliseTelegram,
  notificationPrefs,
  PARTNER_STATUS_MOVES,
  PARTNER_STATUSES,
  statusActionLabel,
} from './partners';

describe('partner status moves (ADM-2)', () => {
  it('approves or rejects pending partners only', () => {
    expect(canMoveStatus('PENDING', 'ACTIVE')).toBe(true);
    expect(canMoveStatus('PENDING', 'REJECTED')).toBe(true);
    expect(canMoveStatus('PENDING', 'SUSPENDED')).toBe(false);
    expect(canMoveStatus('ACTIVE', 'REJECTED')).toBe(false);
  });

  it('suspends and reactivates, and a termination is final', () => {
    expect(canMoveStatus('ACTIVE', 'SUSPENDED')).toBe(true);
    expect(canMoveStatus('SUSPENDED', 'ACTIVE')).toBe(true);
    expect(canMoveStatus('ACTIVE', 'TERMINATED')).toBe(true);
    for (const to of PARTNER_STATUSES) expect(canMoveStatus('TERMINATED', to)).toBe(false);
    expect(PARTNER_STATUS_MOVES.TERMINATED).toEqual([]);
  });

  it('lets a rejected applicant be approved later', () => {
    expect(canMoveStatus('REJECTED', 'ACTIVE')).toBe(true);
  });

  it('needs a reason to suspend, reject or terminate, not to approve', () => {
    expect(checkStatusChange('ACTIVE', 'SUSPENDED')).toBe('Enter a reason');
    expect(checkStatusChange('ACTIVE', 'SUSPENDED', '   ')).toBe('Enter a reason');
    expect(checkStatusChange('ACTIVE', 'SUSPENDED', 'Spam traffic')).toBeNull();
    expect(checkStatusChange('PENDING', 'REJECTED')).toBe('Enter a reason');
    expect(checkStatusChange('ACTIVE', 'TERMINATED', 'Fraud')).toBeNull();
    expect(checkStatusChange('PENDING', 'ACTIVE')).toBeNull();
  });

  it('refuses a move to the same status or a move not allowed', () => {
    expect(checkStatusChange('ACTIVE', 'ACTIVE')).toMatch(/already active/i);
    expect(checkStatusChange('TERMINATED', 'ACTIVE', 'Back')).toMatch(/cannot be moved/);
  });

  it('calls approving a suspended partner "Reactivate"', () => {
    expect(statusActionLabel('PENDING', 'ACTIVE')).toBe('Approve');
    expect(statusActionLabel('REJECTED', 'ACTIVE')).toBe('Approve');
    expect(statusActionLabel('SUSPENDED', 'ACTIVE')).toBe('Reactivate');
    expect(statusActionLabel('ACTIVE', 'SUSPENDED')).toBe('Suspend');
  });
});

describe('tags (ADM-5)', () => {
  it('lower-cases, trims and collapses spaces', () => {
    expect(normaliseTag('  VIP   Latam ')).toBe('vip latam');
    expect(normaliseTag('crypto_2026')).toBe('crypto_2026');
  });

  it('refuses empty, too long or odd tags', () => {
    expect(normaliseTag('')).toBeNull();
    expect(normaliseTag('-lead')).toBeNull();
    expect(normaliseTag('a'.repeat(33))).toBeNull();
    expect(normaliseTag('<b>')).toBeNull();
  });

  it('de-duplicates and reports the invalid ones', () => {
    expect(normaliseTags(['VIP', 'vip', 'x!', 'Crypto'])).toEqual({
      tags: ['vip', 'crypto'],
      invalid: ['x!'],
    });
  });
});

describe('notification choices (PRT-9)', () => {
  it('fills the defaults and keeps stored choices', () => {
    expect(notificationPrefs(null)).toEqual({
      new_trader: false,
      new_commission: true,
      commission_reversed: true,
      sale_reviews: true,
      loyalty: true,
      competitions: true,
      program_news: true,
    });
    expect(notificationPrefs({ program_news: false, bogus: true, new_trader: 'yes' })).toEqual({
      new_trader: false,
      new_commission: true,
      commission_reversed: true,
      sale_reviews: true,
      loyalty: true,
      competitions: true,
      program_news: false,
    });
  });
});

describe('contact fields', () => {
  it('normalises Telegram handles', () => {
    expect(normaliseTelegram('fb_manager')).toBe('@fb_manager');
    expect(normaliseTelegram('@fb_manager')).toBe('@fb_manager');
    expect(normaliseTelegram('https://t.me/fb_manager')).toBe('@fb_manager');
    expect(normaliseTelegram('@abc')).toBeNull();
    expect(normaliseTelegram('@bad name')).toBeNull();
  });

  it('normalises international phone numbers', () => {
    expect(normalisePhone('+44 20 7946-0000')).toBe('+442079460000');
    expect(normalisePhone('(+1) 555 0100 123')).toBe('+15550100123');
    expect(normalisePhone('+44 abc')).toBeNull();
    expect(normalisePhone('020 7946 0000')).toBeNull();
    expect(normalisePhone('+0123456789')).toBeNull();
  });
});
