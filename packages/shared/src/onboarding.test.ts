import { describe, expect, it } from 'vitest';
import { evaluateCompliance, type IdentityCheckInput, questionsFor } from './compliance';
import { ALPHA3_COUNT, COUNTRY_CODES, countryFromAlpha3 } from './countries';

const now = new Date('2026-12-11T12:00:00Z');
const req = {
  id: 'r1',
  type: 'IDENTITY_CHECK' as const,
  label: 'Identity check',
  required: true,
  holdsPayments: true,
};
const run = (identityCheck: IdentityCheckInput | null) =>
  evaluateCompliance({
    partnerType: 'INDIVIDUAL',
    country: 'DE',
    requirements: [req],
    currentVersions: [],
    accepted: [],
    documents: [],
    identityCheck,
    now,
  });
const at = new Date('2026-12-10T10:00:00Z');

describe('identity checks in compliance (ONB-5)', () => {
  it('is missing until sent, in review while checked, done when verified', () => {
    expect(run(null)).toMatchObject({
      state: 'ACTION_NEEDED',
      paymentsHeld: true,
      items: [{ status: 'MISSING' }],
    });
    expect(run({ status: 'STARTED', startedAt: at }).items[0]).toMatchObject({
      status: 'MISSING',
      detail: 'Started 2026-12-10, not sent yet',
      identityStatus: 'STARTED',
    });
    expect(run({ status: 'PENDING', startedAt: at, submittedAt: at })).toMatchObject({
      state: 'IN_REVIEW',
      items: [{ status: 'IN_REVIEW', detail: 'Sent 2026-12-10; being checked' }],
    });
    expect(run({ status: 'APPROVED', startedAt: at, completedAt: now })).toMatchObject({
      state: 'COMPLETE',
      paymentsHeld: false,
      items: [{ status: 'OK', detail: 'Verified 2026-12-11' }],
    });
  });

  it('shows what the provider tells the partner when refused', () => {
    expect(
      run({ status: 'RETRY', startedAt: at, partnerMessage: 'The photo is blurry' }).items[0],
    ).toMatchObject({
      status: 'REJECTED',
      detail: 'The photo is blurry',
    });
    expect(run({ status: 'REJECTED', startedAt: at }).items[0]?.detail).toBe(
      'Not accepted: please contact us',
    );
    expect(run({ status: 'REJECTED', startedAt: at }).paymentHolds).toEqual(['Identity check: rejected']);
  });
});

describe('questions by country and partner type (ONB-6)', () => {
  const q = (id: string, extra: object) => ({
    id,
    label: id,
    kind: 'TEXT' as const,
    options: [],
    required: false,
    ...extra,
  });
  const all = [
    q('any', {}),
    q('de', { countries: ['DE', 'AT'] }),
    q('co', { appliesTo: 'COMPANY' }),
    q('deco', { countries: ['DE'], appliesTo: 'COMPANY' }),
  ];
  it('asks each applicant only their questions', () => {
    expect(questionsFor(all, 'de', 'INDIVIDUAL').map((x) => x.id)).toEqual(['any', 'de']);
    expect(questionsFor(all, 'DE', 'COMPANY').map((x) => x.id)).toEqual(['any', 'de', 'co', 'deco']);
    expect(questionsFor(all, 'FR', 'COMPANY').map((x) => x.id)).toEqual(['any', 'co']);
    expect(questionsFor(all, null, 'INDIVIDUAL').map((x) => x.id)).toEqual(['any']);
  });
});

describe('three-letter country codes', () => {
  it('map to our two-letter codes', () => {
    expect(ALPHA3_COUNT).toBe(COUNTRY_CODES.length);
    expect(['DEU', 'gbr', 'USA', 'COM', 'MYT', 'ATF'].map(countryFromAlpha3)).toEqual([
      'DE',
      'GB',
      'US',
      'KM',
      'YT',
      'TF',
    ]);
    expect(countryFromAlpha3('de')).toBe('DE');
    expect(countryFromAlpha3('XKX')).toBeNull();
    expect(countryFromAlpha3(3)).toBeNull();
  });
});
