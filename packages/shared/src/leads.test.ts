import { describe, expect, it } from 'vitest';
import {
  checkConsent,
  checkLead,
  DEFAULT_LEAD_FIELDS,
  DEFAULT_LEAD_STATUSES,
  DEFAULT_RETRIES,
  headersProblem,
  isOpen,
  type LeadRules,
  leadFieldsProblem,
  mappedValues,
  mappingProblem,
  mapStatus,
  maskEmail,
  maskPhone,
  nextOpen,
  normalisePhone,
  phoneRulesProblem,
  readAnswer,
  renderBody,
  retriesProblem,
  retryWait,
  scheduleProblem,
  statusMapProblem,
} from './leads';

const rules = (over: Partial<LeadRules> = {}): LeadRules => ({
  fields: DEFAULT_LEAD_FIELDS,
  alsoRequired: [],
  countries: [],
  phoneRules: [],
  ...over,
});
const good = {
  first_name: 'Ana',
  last_name: 'García',
  email: ' Ana@Example.COM ',
  phone: '+34 612-345-678',
  country: 'es',
};

describe('checking a lead', () => {
  it('cleans what was sent', () => {
    const r = checkLead(good, rules());
    expect(r).toMatchObject({ ok: true, country: 'ES', email: 'ana@example.com', phone: '34612345678' });
  });
  it('refuses a field it does not know, and a missing required one', () => {
    expect(checkLead({ ...good, shoe: '42' }, rules())).toMatchObject({
      ok: false,
      reason: 'fields',
      field: 'shoe',
    });
    expect(checkLead({ ...good, email: '' }, rules())).toMatchObject({
      ok: false,
      reason: 'fields',
      field: 'email',
    });
  });
  it('asks for the fields an offer needs as well', () => {
    expect(checkLead(good, rules({ alsoRequired: ['language'] }))).toMatchObject({
      ok: false,
      field: 'language',
    });
    expect(checkLead({ ...good, language: 'es' }, rules({ alsoRequired: ['language'] })).ok).toBe(true);
  });
  it('refuses a bad email or a phone that is not international', () => {
    expect(checkLead({ ...good, email: 'ana@' }, rules())).toMatchObject({ reason: 'email' });
    expect(checkLead({ ...good, phone: '612345678' }, rules())).toMatchObject({ reason: 'phone' });
    expect(normalisePhone('0034 612 345 678')).toBe('34612345678');
  });
  it('keeps to the offer’s countries and phone rules', () => {
    expect(checkLead(good, rules({ countries: ['DE'] }))).toMatchObject({ reason: 'country' });
    const es = { country: 'ES', prefixes: ['346', '347'], minDigits: 11, maxDigits: 11 };
    expect(checkLead(good, rules({ phoneRules: [es] })).ok).toBe(true);
    expect(checkLead({ ...good, phone: '+34912345678' }, rules({ phoneRules: [es] }))).toMatchObject({
      reason: 'phone_country',
    });
    // A changed rule changes the answer
    expect(
      checkLead({ ...good, phone: '+34912345678' }, rules({ phoneRules: [{ ...es, prefixes: ['349'] }] })).ok,
    ).toBe(true);
    expect(phoneRulesProblem([es, es])).toMatch(/two phone rules/);
    expect(phoneRulesProblem([{ ...es, prefixes: ['+34'] }])).toMatch(/without \+/);
  });
  it('checks select, number and date fields the brand added', () => {
    const fields = [
      ...DEFAULT_LEAD_FIELDS,
      {
        key: 'experience',
        label: { en: 'Experience' },
        type: 'select' as const,
        required: true,
        options: ['none', 'some'],
      },
      { key: 'born', label: { en: 'Born' }, type: 'date' as const, required: false },
    ];
    expect(leadFieldsProblem(fields)).toBeNull();
    expect(checkLead({ ...good, experience: 'lots' }, rules({ fields }))).toMatchObject({
      field: 'experience',
    });
    expect(checkLead({ ...good, experience: 'some', born: '1990-13-40' }, rules({ fields }))).toMatchObject({
      field: 'born',
    });
    expect(checkLead({ ...good, experience: 'some', born: '1990-01-31' }, rules({ fields })).ok).toBe(true);
  });
});

describe('consent', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  const opts = { versions: [2, 1], maxAgeHours: 24, now };
  it('needs it given, recent, and of a known wording', () => {
    expect(checkConsent({ given: true, at: '2026-12-19T11:00:00Z', version: 2 }, opts)).toMatchObject({
      ok: true,
      version: 2,
    });
    expect(checkConsent({ given: false, at: '2026-12-19T11:00:00Z', version: 2 }, opts).ok).toBe(false);
    expect(checkConsent({ given: true, at: '2026-12-17T11:00:00Z', version: 2 }, opts).ok).toBe(false);
    expect(checkConsent({ given: true, at: '2026-12-19T11:00:00Z', version: 3 }, opts).ok).toBe(false);
    expect(checkConsent({ given: true, at: '2026-12-19T13:00:00Z', version: 2 }, opts).ok).toBe(false);
    expect(checkConsent(null, opts).ok).toBe(false);
  });
  it('follows the brand’s age limit', () => {
    const at = { given: true, at: '2026-12-17T11:00:00Z', version: 1 };
    expect(checkConsent(at, { ...opts, maxAgeHours: 72 }).ok).toBe(true);
  });
});

describe('what is sent', () => {
  it('maps fields, macros and fixed values; dots nest in JSON', () => {
    const map = [
      { to: 'lead.email', from: 'email' },
      { to: 'lead.ref', from: 'lead_id' },
      { to: 'source', value: 'fb' },
    ];
    expect(mappingProblem(map, DEFAULT_LEAD_FIELDS)).toBeNull();
    expect(mappingProblem([{ to: 'x', from: 'nothing' }], DEFAULT_LEAD_FIELDS)).toMatch(/no field/);
    const pairs = mappedValues(map, { email: 'a@b.co', lead_id: 'L1' });
    expect(JSON.parse(renderBody(pairs, 'json'))).toEqual({
      lead: { email: 'a@b.co', ref: 'L1' },
      source: 'fb',
    });
    expect(renderBody(pairs, 'form')).toBe('lead.email=a%40b.co&lead.ref=L1&source=fb');
  });
  it('refuses headers we set ourselves', () => {
    expect(headersProblem([{ name: 'Idempotency-Key', value: 'x' }])).toMatch(/set by us/);
    expect(headersProblem([{ name: 'X-Source', value: 'fb' }])).toBeNull();
  });
});

describe('the advertiser’s answer', () => {
  const rule = { okPath: 'status', okValues: ['accepted'], idPath: 'data.id', reasonPath: 'reason' };
  it('reads taken, turned down and try again', () => {
    expect(readAnswer(200, '{"status":"accepted","data":{"id":"ADV-1"}}', rule)).toEqual({
      taken: true,
      externalId: 'ADV-1',
    });
    expect(readAnswer(200, '{"status":"duplicate","reason":"seen"}', rule)).toMatchObject({
      taken: false,
      final: true,
      reason: 'seen',
    });
    expect(readAnswer(400, '{"reason":"bad phone"}', rule)).toMatchObject({
      final: true,
      reason: 'bad phone',
    });
    for (const code of [500, 503, 408, 429])
      expect(readAnswer(code, '', rule)).toMatchObject({ taken: false, final: false });
  });
  it('takes any 2xx when no field is named', () => {
    expect(readAnswer(201, 'OK', {})).toEqual({ taken: true, externalId: null });
  });
});

describe('calling hours', () => {
  const madrid = {
    mode: 'custom' as const,
    timeZone: 'Europe/Madrid',
    windows: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }],
  };
  it('is open inside the hours, in the schedule’s time zone', () => {
    // Friday 2026-12-18 10:00 in Madrid is 09:00 UTC
    expect(isOpen(madrid, new Date('2026-12-18T09:00:00Z'))).toBe(true);
    expect(isOpen(madrid, new Date('2026-12-18T07:59:00Z'))).toBe(false);
  });
  it('waits for the next opening, over the weekend', () => {
    // Friday 19:00 Madrid → Monday 09:00 Madrid (08:00 UTC in winter)
    expect(nextOpen(madrid, new Date('2026-12-18T18:00:00Z')).toISOString()).toBe('2026-12-21T08:00:00.000Z');
  });
  it('follows summer time', () => {
    // Friday 2026-03-27 19:00 Madrid (18:00 UTC) → Monday 30 March 09:00 Madrid, after the clocks moved: 07:00 UTC
    expect(nextOpen(madrid, new Date('2026-03-27T18:00:00Z')).toISOString()).toBe('2026-03-30T07:00:00.000Z');
  });
  it('business hours and always', () => {
    const business = { mode: 'business' as const, timeZone: 'UTC', windows: [] };
    expect(nextOpen(business, new Date('2026-12-19T12:00:00Z')).toISOString()).toBe(
      '2026-12-21T09:00:00.000Z',
    );
    const always = { mode: 'always' as const, timeZone: 'UTC', windows: [] };
    expect(isOpen(always, new Date('2026-12-19T03:00:00Z'))).toBe(true);
  });
  it('refuses hours that end before they start', () => {
    expect(scheduleProblem({ ...madrid, windows: [{ days: [1], from: '18:00', to: '09:00' }] })).toMatch(
      /starts before/,
    );
    expect(scheduleProblem({ ...madrid, timeZone: 'Mars/Base' })).toMatch(/time zone/);
  });
});

describe('retries', () => {
  it('waits as set, and stops after the last try', () => {
    expect(retryWait(DEFAULT_RETRIES, 1)).toBe(1);
    expect(retryWait(DEFAULT_RETRIES, 5)).toBe(360);
    expect(retryWait(DEFAULT_RETRIES, 6)).toBeNull();
    expect(retryWait({ attempts: 3, minutes: [10, 20] }, 2)).toBe(20);
    expect(retriesProblem({ attempts: 4, minutes: [1] })).toMatch(/before each retry/);
  });
});

describe('statuses', () => {
  it('maps the advertiser’s words to ours', () => {
    const map = [{ theirs: 'FTD', ours: 'bought' }];
    expect(statusMapProblem(map, DEFAULT_LEAD_STATUSES)).toBeNull();
    expect(mapStatus('ftd', map, DEFAULT_LEAD_STATUSES)).toBe('bought');
    expect(mapStatus('contacted', map, DEFAULT_LEAD_STATUSES)).toBe('contacted');
    expect(mapStatus('whatever', map, DEFAULT_LEAD_STATUSES)).toBeNull();
    expect(statusMapProblem([{ theirs: 'x', ours: 'nope' }], DEFAULT_LEAD_STATUSES)).toMatch(/choose/);
  });
});

describe('what partners see', () => {
  it('masks emails and phones', () => {
    expect(maskEmail('jonathan@gmail.com')).toBe('jo•••@g•••.com');
    expect(maskPhone('447700900123')).toBe('+44••••••••23');
    expect(maskEmail(null)).toBe('');
  });
});
