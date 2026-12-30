import { describe, expect, it } from 'vitest';
import {
  COUNTRY_CODES,
  callingCode,
  countryFromLocales,
  countryName,
  countryOptions,
  isCountry,
  normaliseCountry,
  PHONE_COUNTRY_CODES,
  parseCountryList,
  phoneExample,
  phoneFromParts,
  searchCountries,
  searchPhoneCountries,
  splitPhone,
} from './countries';

const top = (q: string) => searchCountries(q)[0]?.code;

describe('the country list', () => {
  it('has the 249 ISO codes, each with a name', () => {
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(new Set(COUNTRY_CODES).size).toBe(249);
    for (const c of COUNTRY_CODES) expect(countryName(c)).not.toBe(c);
    expect(countryOptions()[0].name < countryOptions()[1].name).toBe(true);
  });

  it('checks codes in any case and refuses the rest', () => {
    expect(isCountry('il')).toBe(true);
    expect(isCountry(' GB ')).toBe(true);
    for (const bad of ['XX', 'QQ', 'UK', 'GBR', '', null, 12]) expect(isCountry(bad)).toBe(false);
  });

  it('maps the two codes people use that ISO does not', () => {
    expect(normaliseCountry('uk')).toBe('GB');
    expect(normaliseCountry('EL')).toBe('GR');
    expect(normaliseCountry(' de ')).toBe('DE');
    expect(normaliseCountry('XX')).toBeNull();
  });

  it('uses plain names where Intl is awkward', () => {
    expect(countryName('HK')).toBe('Hong Kong');
    expect(countryName('CD')).toBe('Congo (Democratic Republic)');
    expect(countryName(null)).toBe('');
  });
});

describe('searching', () => {
  it('puts the exact code first', () => {
    expect(top('IL')).toBe('IL');
    expect(top('il')).toBe('IL');
    expect(top('de')).toBe('DE');
  });

  it('finds names from their start, then any word in them', () => {
    expect(top('isr')).toBe('IL');
    expect(top('Israel')).toBe('IL');
    expect(top('kingdom')).toBe('GB');
    expect(searchCountries('guinea').map((c) => c.code)).toEqual(
      expect.arrayContaining(['GN', 'GW', 'GQ', 'PG']),
    );
  });

  it('knows the common names people type', () => {
    expect(top('UK')).toBe('GB');
    expect(top('britain')).toBe('GB');
    expect(top('england')).toBe('GB');
    expect(top('USA')).toBe('US');
    expect(top('america')).toBe('US');
    expect(top('holland')).toBe('NL');
    expect(top('Deutschland')).toBe('DE');
    expect(top('uae')).toBe('AE');
    expect(top('dubai')).toBe('AE');
    expect(top('ivory coast')).toBe('CI');
    expect(top('turkey')).toBe('TR');
  });

  it('ignores accents and case', () => {
    expect(top('türkiye')).toBe('TR');
    expect(top('turkiye')).toBe('TR');
    expect(top('cote d')).toBe('CI');
    expect(top('ESPAÑA')).toBe('ES');
  });

  it('lists everything for an empty search and nothing for nonsense', () => {
    expect(searchCountries('  ')).toHaveLength(249);
    expect(searchCountries('zzqx')).toEqual([]);
  });
});

describe('suggesting from the browser', () => {
  it('takes the first region a language tag names', () => {
    expect(countryFromLocales(['en-GB', 'en'])).toBe('GB');
    expect(countryFromLocales(['he', 'he-IL'])).toBe('IL');
    expect(countryFromLocales(['de'])).toBeNull();
    expect(countryFromLocales(['not a tag', 'es-419'])).toBeNull();
    expect(countryFromLocales(undefined)).toBeNull();
    // en-US is every browser's default English, so it is skipped for the next one
    expect(countryFromLocales(['en-US', 'en-IN'])).toBe('IN');
    expect(countryFromLocales(['en-US'])).toBeNull();
    expect(countryFromLocales(['es-US'])).toBe('US');
  });
});

describe('lists of countries', () => {
  it('reads arrays or text, once each, and reports what is not a country', () => {
    expect(parseCountryList('gb, DE;us  uk')).toEqual({ codes: ['GB', 'DE', 'US'], bad: [] });
    expect(parseCountryList(['FR', 'XX', 'fr'])).toEqual({ codes: ['FR'], bad: ['XX'] });
    expect(parseCountryList('')).toEqual({ codes: [], bad: [] });
  });
});

describe('phone calling codes', () => {
  it('knows the code of nearly every country, and only real codes', () => {
    expect(callingCode('in')).toBe('91');
    expect(callingCode('GB')).toBe('44');
    expect(callingCode('US')).toBe('1');
    expect(callingCode('BV')).toBeNull();
    expect(callingCode(null)).toBeNull();
    expect(PHONE_COUNTRY_CODES.length).toBeGreaterThan(240);
    for (const c of PHONE_COUNTRY_CODES) {
      expect(COUNTRY_CODES).toContain(c);
      expect(callingCode(c)).toMatch(/^[1-9]\d{0,3}$/);
    }
  });

  it('finds countries by name, ISO code or calling code', () => {
    expect(searchPhoneCountries('india')[0]).toMatchObject({ code: 'IN', dial: '91' });
    expect(searchPhoneCountries('+44').map((c) => c.code)).toEqual(expect.arrayContaining(['GB', 'JE']));
    const one = searchPhoneCountries('1').map((c) => c.dial);
    expect(one.every((d) => d.startsWith('1'))).toBe(true);
    expect(searchPhoneCountries('9').every((c) => c.dial.startsWith('9'))).toBe(true);
  });

  it('builds the international number from the country and what was typed', () => {
    expect(phoneFromParts('IN', '98765 43210')).toBe('+919876543210');
    expect(phoneFromParts('GB', '07946 000000')).toBe('+447946000000');
    expect(phoneFromParts('IT', '06 1234 5678')).toBe('+390612345678');
    expect(phoneFromParts('US', '(212) 555-0123')).toBe('+12125550123');
    // A number typed with its own + or 00 wins over the picker
    expect(phoneFromParts('IN', '+44 7946 000000')).toBe('+447946000000');
    expect(phoneFromParts(null, '0044 7946 000000')).toBe('+447946000000');
    expect(phoneFromParts(null, '7946000000')).toBeNull();
    expect(phoneFromParts('IN', '123')).toBeNull();
    expect(phoneFromParts('IN', '')).toBeNull();
  });

  it('splits a stored number back into the country and the rest', () => {
    expect(splitPhone('+971501234567')).toEqual({ country: 'AE', number: '501234567' });
    expect(splitPhone('+447946000000')).toEqual({ country: 'GB', number: '7946000000' });
    // A shared code: the hint wins when it has that code, else the main country
    expect(splitPhone('+447946000000', 'JE')).toEqual({ country: 'JE', number: '7946000000' });
    expect(splitPhone('+12015550123', 'ca')).toEqual({ country: 'CA', number: '2015550123' });
    expect(splitPhone('+12015550123', 'IN')).toEqual({ country: 'US', number: '2015550123' });
    expect(splitPhone('+390612345678')).toEqual({ country: 'IT', number: '0612345678' });
    // Splitting and joining again gives the same number
    for (const p of ['+971501234567', '+919876543210', '+390612345678', '+3726123456']) {
      const s = splitPhone(p);
      expect(phoneFromParts(s.country, s.number)).toBe(p);
    }
    expect(splitPhone('', 'AE')).toEqual({ country: 'AE', number: '' });
    expect(splitPhone('call me', 'AE')).toEqual({ country: 'AE', number: 'call me' });
  });

  it('shows a made-up example in the way people write it at home', () => {
    expect(phoneExample('ae')).toBe('50 123 4567');
    expect(phoneFromParts('AE', phoneExample('AE'))).toBe('+971501234567');
    expect(phoneExample('ZZ')).toBe('');
  });
});
