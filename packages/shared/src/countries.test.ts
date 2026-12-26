import { describe, expect, it } from 'vitest';
import {
  COUNTRY_CODES,
  countryFromLocales,
  countryName,
  countryOptions,
  isCountry,
  normaliseCountry,
  parseCountryList,
  searchCountries,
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
