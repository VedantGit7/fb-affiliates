import { describe, expect, it } from 'vitest';
import {
  holdUntil,
  type QualityRuleShape,
  qualityPartnerText,
  qualityRuleInput,
  qualityRuleText,
  readQualitySnapshot,
  ruleCheck,
  ruleMatches,
} from './quality-rules';

const rule = (over: Partial<QualityRuleShape> = {}): QualityRuleShape => ({
  id: 'r1',
  name: 'Quick refunds',
  event: 'FIRST_PURCHASE',
  check: 'REFUND',
  percent: '50',
  minTrades: null,
  durationHours: 48,
  action: 'REVIEW',
  countries: [],
  productTypes: [],
  minAmountCents: null,
  trustLevels: [],
  partnerMessage: null,
  ...over,
});

const sale = {
  type: 'PURCHASE',
  isFirstPurchase: true,
  country: 'gb',
  productType: 'CHALLENGE',
  netBaseCents: 10_000,
  trustLevel: 'NEW',
};

describe('qualityRuleInput', () => {
  it('keeps only the field the check uses and tidies the lists', () => {
    const r = qualityRuleInput.parse({
      name: ' First buys ',
      event: 'FIRST_PURCHASE',
      check: 'NO_TRADING',
      minTrades: 3,
      percent: '40',
      durationHours: 72,
      countries: ['gb', 'GB', 'de'],
      productTypes: ['CHALLENGE', 'CHALLENGE'],
    });
    expect(r).toMatchObject({
      name: 'First buys',
      percent: null,
      minTrades: 3,
      countries: ['GB', 'DE'],
      productTypes: ['CHALLENGE'],
      action: 'REVIEW',
      enabled: true,
      partnerMessage: null,
      minAmountCents: null,
    });
  });

  it('needs the percentage or the trade count, and a window of 1 hour to 30 days', () => {
    const base = { name: 'X rule', event: 'PURCHASE', durationHours: 24 };
    expect(qualityRuleInput.safeParse({ ...base, check: 'REFUND' }).success).toBe(false);
    expect(qualityRuleInput.safeParse({ ...base, check: 'NO_TRADING' }).success).toBe(false);
    expect(qualityRuleInput.safeParse({ ...base, check: 'REFUND', percent: '0' }).success).toBe(false);
    expect(qualityRuleInput.safeParse({ ...base, check: 'REFUND', percent: '100.5' }).success).toBe(false);
    expect(qualityRuleInput.safeParse({ ...base, check: 'REFUND', percent: 25.5 }).success).toBe(true);
    expect(
      qualityRuleInput.safeParse({ ...base, check: 'REFUND', percent: '50', durationHours: 721 }).success,
    ).toBe(false);
    expect(
      qualityRuleInput.safeParse({ ...base, check: 'REFUND', percent: '50', countries: ['GBR'] }).success,
    ).toBe(false);
  });
});

describe('ruleMatches', () => {
  it('matches the event', () => {
    expect(ruleMatches(rule(), sale)).toBe(true);
    expect(ruleMatches(rule(), { ...sale, isFirstPurchase: false })).toBe(false);
    expect(ruleMatches(rule({ event: 'PURCHASE' }), { ...sale, isFirstPurchase: false })).toBe(true);
    expect(ruleMatches(rule({ event: 'PURCHASE' }), { ...sale, type: 'RESET' })).toBe(false);
    expect(ruleMatches(rule({ event: 'RESET' }), { ...sale, type: 'RESET' })).toBe(true);
  });

  it('applies each condition, empty meaning any', () => {
    expect(ruleMatches(rule({ countries: ['GB'] }), sale)).toBe(true);
    expect(ruleMatches(rule({ countries: ['DE'] }), sale)).toBe(false);
    expect(ruleMatches(rule({ countries: ['GB'] }), { ...sale, country: null })).toBe(false);
    expect(ruleMatches(rule({ productTypes: ['ADDON'] }), sale)).toBe(false);
    expect(ruleMatches(rule({ minAmountCents: 10_000 }), sale)).toBe(true);
    expect(ruleMatches(rule({ minAmountCents: 10_001 }), sale)).toBe(false);
    expect(ruleMatches(rule({ trustLevels: ['TRUSTED'] }), sale)).toBe(false);
    expect(ruleMatches(rule({ trustLevels: ['NEW', 'STANDARD'] }), sale)).toBe(true);
  });
});

describe('ruleCheck', () => {
  it('fails a refund check from the percentage up', () => {
    const r = rule({ percent: '50' });
    expect(ruleCheck(r, { saleCents: 10_000, refundedCents: 0, trades: 0 })).toEqual({
      failed: false,
      detail: 'nothing refunded within 2 days',
    });
    expect(ruleCheck(r, { saleCents: 10_000, refundedCents: 4_999, trades: 0 }).failed).toBe(false);
    const half = ruleCheck(r, { saleCents: 10_000, refundedCents: 5_000, trades: 0 });
    expect(half).toEqual({
      failed: true,
      detail: '50% of the sale refunded or charged back within 2 days (fails from 50%)',
    });
  });

  it('fails a trading check under the trade count', () => {
    const r = rule({ check: 'NO_TRADING', percent: null, minTrades: 2, durationHours: 30 });
    expect(ruleCheck(r, { saleCents: 1, refundedCents: 0, trades: 1 })).toEqual({
      failed: true,
      detail: '1 trade opened within 30 hours (needs 2)',
    });
    expect(ruleCheck(r, { saleCents: 1, refundedCents: 0, trades: 2 }).failed).toBe(false);
  });
});

describe('texts', () => {
  it('describes the rule for staff', () => {
    expect(qualityRuleText(rule({ countries: ['GB', 'DE'], productTypes: ['CHALLENGE'] }))).toBe(
      'First purchases of challenges from GB, DE wait 2 days; sent to review if refunded 50% or more',
    );
    expect(
      qualityRuleText(
        rule({ check: 'NO_TRADING', percent: null, minTrades: 1, action: 'REJECT', durationHours: 5 }),
      ),
    ).toBe('First purchases wait 5 hours; rejected if fewer than 1 trade opened');
  });

  it('tells the partner, with the rule’s own message when there is one', () => {
    expect(qualityPartnerText(rule())).toBe(
      "We check new customers' first purchases for 2 days: the sale counts if, by then, the customer has not refunded 50% or more of it.",
    );
    expect(qualityPartnerText(rule({ partnerMessage: 'We wait for trading.' }))).toBe('We wait for trading.');
  });
});

describe('holdUntil and snapshots', () => {
  it('waits for the longest window', () => {
    const at = new Date('2026-12-01T10:00:00Z');
    expect(holdUntil(at, [rule({ durationHours: 2 }), rule({ durationHours: 24 })]).toISOString()).toBe(
      '2026-12-02T10:00:00.000Z',
    );
  });

  it('reads back stored rules, dropping anything unreadable', () => {
    expect(readQualitySnapshot([rule(), { id: 'x' }, null, 'y'])).toEqual([rule()]);
    expect(readQualitySnapshot(null)).toEqual([]);
  });
});
