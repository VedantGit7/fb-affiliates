import { describe, expect, it } from 'vitest';
import {
  botUserAgent,
  canonicalEmail,
  canonicalName,
  canonicalPaymentDetail,
  DEFAULT_FRAUD_SETTINGS,
  emailDomain,
  FRAUD_RULE_KEYS,
  FRAUD_RULES,
  fraudRuleConfigs,
  fraudSettings,
  holdDaysFor,
  isDisposableDomain,
  riskLevelFor,
} from './fraud';

describe('the rule pack catalogue', () => {
  it('has every BEY-10 rule once, with weights and settings in their limits', () => {
    expect(new Set(FRAUD_RULE_KEYS).size).toBe(FRAUD_RULES.length);
    expect(FRAUD_RULE_KEYS).toEqual(
      expect.arrayContaining([
        'same_ip_as_partner',
        'self_referral',
        'datacentre_ip',
        'bot_traffic',
        'click_flooding',
        'fast_conversion',
        'many_signups_one_device',
        'country_mismatch',
        'disposable_email',
        'promo_code_leak',
        'refund_rate',
        'chargeback_rate',
        'shared_payout_details',
        'sales_spike',
      ]),
    );
    for (const r of FRAUD_RULES) {
      expect(r.weight).toBeGreaterThanOrEqual(0);
      expect(r.weight).toBeLessThanOrEqual(100);
      for (const p of r.paramSpecs) {
        const v = (r.params as Record<string, number>)[p.key] as number;
        expect(v).toBeGreaterThanOrEqual(p.min);
        expect(v).toBeLessThanOrEqual(p.max);
      }
    }
  });

  it('stored changes override the defaults; bad values fall back', () => {
    const configs = fraudRuleConfigs([
      { key: 'click_flooding', enabled: false, weight: 55, params: { clicks: 5, hours: -1 } },
      { key: 'disposable_email', enabled: true, weight: 250, params: { domains: ['@Burner.Example.', 7] } },
      { key: 'not_a_rule', enabled: true, weight: 1, params: {} },
    ]);
    expect(configs).toHaveLength(FRAUD_RULES.length);
    expect(configs.find((c) => c.key === 'click_flooding')).toMatchObject({
      enabled: false,
      weight: 55,
      params: { clicks: 5, hours: 24 },
    });
    expect(configs.find((c) => c.key === 'disposable_email')).toMatchObject({
      weight: 100,
      domains: ['burner.example'],
    });
    expect(configs.find((c) => c.key === 'self_referral')).toMatchObject({ enabled: true, weight: 60 });
  });
});

describe('settings, levels and holds', () => {
  it('fills in missing or bad settings from the defaults', () => {
    expect(fraudSettings({})).toEqual(DEFAULT_FRAUD_SETTINGS);
    expect(fraudSettings(null)).toEqual(DEFAULT_FRAUD_SETTINGS);
    const s = fraudSettings({
      thresholds: { NEW: 30, STANDARD: 'x', TRUSTED: 101 },
      bands: { medium: 70, high: 40 }, // upside down: both fall back
      extraHoldDays: { TRUSTED: -5, HIGH: 400 },
      reviewAllHighRisk: false,
    });
    expect(s.thresholds).toEqual({ NEW: 30, STANDARD: 50, TRUSTED: 101 });
    expect(s.bands).toEqual(DEFAULT_FRAUD_SETTINGS.bands);
    expect(s.extraHoldDays).toEqual({ MEDIUM: 7, HIGH: 30, NEW: 7, TRUSTED: -5 });
    expect(s.reviewAllHighRisk).toBe(false);
  });

  it('turns a score into a level by the bands', () => {
    const s = DEFAULT_FRAUD_SETTINGS;
    expect(riskLevelFor(0, s)).toBe('LOW');
    expect(riskLevelFor(29, s)).toBe('LOW');
    expect(riskLevelFor(30, s)).toBe('MEDIUM');
    expect(riskLevelFor(60, s)).toBe('HIGH');
  });

  it('adds hold days for risk and trust, never below 0', () => {
    const s = { ...DEFAULT_FRAUD_SETTINGS, extraHoldDays: { MEDIUM: 7, HIGH: 30, NEW: 7, TRUSTED: -10 } };
    expect(holdDaysFor(14, { riskLevel: 'LOW', trustLevel: 'STANDARD' }, s)).toBe(14);
    expect(holdDaysFor(14, { riskLevel: 'HIGH', trustLevel: 'NEW' }, s)).toBe(51);
    expect(holdDaysFor(14, { riskLevel: 'MEDIUM', trustLevel: 'TRUSTED' }, s)).toBe(11);
    expect(holdDaysFor(5, { riskLevel: 'LOW', trustLevel: 'TRUSTED' }, s)).toBe(0);
  });
});

describe('helpers', () => {
  it('one form for an email and its aliases', () => {
    expect(canonicalEmail(' John.Doe+promo@GoogleMail.com ')).toBe('johndoe@gmail.com');
    expect(canonicalEmail('john.doe+x@example.com')).toBe('john.doe@example.com');
    expect(emailDomain('a@Sub.Example.COM')).toBe('sub.example.com');
    expect(emailDomain('nobody')).toBeNull();
  });

  it('names compare without case, accents, punctuation or word order', () => {
    expect(canonicalName('José  Álvarez-Ruiz')).toBe(canonicalName('ruiz, alvarez jose'));
    expect(canonicalName('Madonna')).toBeNull();
  });

  it('payment details compare without spaces or dashes', () => {
    expect(canonicalPaymentDetail('GB33 BUKB 2020 1555 5555 55')).toBe('gb33bukb20201555555555');
    expect(canonicalPaymentDetail('12')).toBeNull();
  });

  it('knows throwaway email domains, their subdomains and staff’s own', () => {
    expect(isDisposableDomain('mailinator.com')).toBe(true);
    expect(isDisposableDomain('eu.mailinator.com')).toBe(true);
    expect(isDisposableDomain('gmail.com')).toBe(false);
    expect(isDisposableDomain('burner.example', ['burner.example'])).toBe(true);
  });

  it('spots bots and scripts by user agent', () => {
    expect(botUserAgent('curl/8.4.0')).toMatch(/curl/);
    expect(botUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1)')).toMatch(/bot/);
    expect(botUserAgent('')).toBe('no user agent');
    expect(botUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1')).toBeNull();
  });
});
