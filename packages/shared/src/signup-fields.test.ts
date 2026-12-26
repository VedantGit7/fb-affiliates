import { describe, expect, it } from 'vitest';
import { signupFieldSettings, signupFieldsFor, validateSignupFields } from './signup-fields';

describe('sign-up fields (ONB-1)', () => {
  it('fills in the defaults and drops what is malformed', () => {
    const s = signupFieldSettings({
      phone: { mode: 'required', label: ' Mobile ' },
      address: { mode: 'nope' },
    });
    expect(s.phone).toEqual({ mode: 'required', appliesTo: null, label: 'Mobile', help: null });
    expect(s.address.mode).toBe('off');
    expect(s.website.mode).toBe('optional');
    expect(signupFieldsFor(s, 'INDIVIDUAL').map((f) => [f.key, f.label, f.required])).toEqual([
      ['phone', 'Mobile', true],
      ['website', 'Website', false],
      ['trafficSources', 'Where your traffic comes from', false],
    ]);
  });

  it('asks a field of individuals or companies only', () => {
    const s = signupFieldSettings({ address: { mode: 'required', appliesTo: 'COMPANY' } });
    expect(signupFieldsFor(s, 'INDIVIDUAL').some((f) => f.key === 'address')).toBe(false);
    expect(signupFieldsFor(s, 'COMPANY').some((f) => f.key === 'address')).toBe(true);
    expect(validateSignupFields(s, 'INDIVIDUAL', {})).toEqual({ values: {} });
    expect(validateSignupFields(s, 'COMPANY', {})).toMatchObject({ field: 'address' });
  });

  it('checks and tidies each answer', () => {
    const s = signupFieldSettings({
      phone: { mode: 'optional' },
      socialLinks: { mode: 'optional' },
      expectedVolume: { mode: 'required' },
    });
    const ok = validateSignupFields(s, 'INDIVIDUAL', {
      phone: '+44 20 7946 0000',
      website: 'example.com/me',
      socialLinks: ['youtube.com/@me', 'https://youtube.com/@me', ''],
      trafficSources: ['YouTube', 'Website or blog'],
      expectedVolume: '1–10 sales a month',
      address: 'ignored: not asked',
    });
    expect(ok).toEqual({
      values: {
        phone: '+44 20 7946 0000',
        website: 'https://example.com/me',
        socialLinks: ['https://youtube.com/@me'],
        trafficSources: ['Website or blog', 'YouTube'],
        expectedVolume: '1–10 sales a month',
      },
    });
    expect(
      validateSignupFields(s, 'INDIVIDUAL', { phone: 'call me', expectedVolume: '1–10 sales a month' }),
    ).toMatchObject({ field: 'phone' });
    expect(
      validateSignupFields(s, 'INDIVIDUAL', {
        website: 'javascript:alert(1)',
        expectedVolume: '1–10 sales a month',
      }),
    ).toMatchObject({ field: 'website' });
    expect(
      validateSignupFields(s, 'INDIVIDUAL', {
        trafficSources: ['Billboards'],
        expectedVolume: '1–10 sales a month',
      }),
    ).toMatchObject({ field: 'trafficSources' });
    expect(validateSignupFields(s, 'INDIVIDUAL', {})).toMatchObject({
      error: 'Please fill in “Expected sales”',
    });
  });
});
