/**
 * Countries: the one list every country field uses (pickers in the app, checks in the API, the
 * engine and the event pipeline). ISO 3166-1 alpha-2 codes, English names from the runtime's
 * Intl data (with a few names made plainer), and a search that also knows common names people
 * type ("UK", "USA", "Holland", "Deutschland").
 */

/** ISO 3166-1 alpha-2 codes in use. */
export const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS ' +
  'BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE ' +
  'EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM ' +
  'HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC ' +
  'LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA ' +
  'NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO ' +
  'TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');
const COUNTRY_SET = new Set(COUNTRY_CODES);

/** True for a known ISO code (any letter case). */
export const isCountry = (code: unknown): code is string =>
  typeof code === 'string' && COUNTRY_SET.has(code.trim().toUpperCase());

/**
 * A known ISO code from a value a platform or a person sent, or null. Upper-cases, trims, and
 * maps the two codes people use that ISO does not: UK (United Kingdom, GB) and EL (Greece, GR).
 */
export function normaliseCountry(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.trim().toUpperCase();
  const code = c === 'UK' ? 'GB' : c === 'EL' ? 'GR' : c;
  return COUNTRY_SET.has(code) ? code : null;
}

/** Plainer names where the Intl one is awkward in a list */
const NAME_OVERRIDES: Record<string, string> = {
  HK: 'Hong Kong',
  MO: 'Macao',
  CD: 'Congo (Democratic Republic)',
  CG: 'Congo (Republic)',
  BA: 'Bosnia and Herzegovina',
  PS: 'Palestine',
  AG: 'Antigua and Barbuda',
  KN: 'Saint Kitts and Nevis',
  VC: 'Saint Vincent and the Grenadines',
  TT: 'Trinidad and Tobago',
  ST: 'São Tomé and Príncipe',
  PM: 'Saint Pierre and Miquelon',
  WF: 'Wallis and Futuna',
  SJ: 'Svalbard and Jan Mayen',
  HM: 'Heard and McDonald Islands',
  TC: 'Turks and Caicos Islands',
  GS: 'South Georgia and South Sandwich Islands',
};

let regionNames: Intl.DisplayNames | undefined;
const nameCache = new Map<string, string>();
/** English name of a country code ("" for none; the code itself if unknown). */
export function countryName(code: string | null | undefined): string {
  if (!code) return '';
  const c = code.toUpperCase();
  const cached = nameCache.get(c);
  if (cached) return cached;
  let name = NAME_OVERRIDES[c];
  if (!name) {
    try {
      regionNames ??= new Intl.DisplayNames(['en'], { type: 'region' });
      name = regionNames.of(c) ?? c;
    } catch {
      name = c;
    }
  }
  if (COUNTRY_SET.has(c)) nameCache.set(c, name);
  return name;
}

const localNames = new Map<string, Intl.DisplayNames | null>();
/** The country's name in a language; English when the language or the name is not known. */
export function countryNameIn(code: string | null | undefined, locale = 'en'): string {
  if (!code || locale === 'en') return countryName(code);
  let names = localNames.get(locale);
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' });
    } catch {
      names = null;
    }
    localNames.set(locale, names);
  }
  try {
    return names?.of(code.toUpperCase()) ?? countryName(code);
  } catch {
    return countryName(code);
  }
}

export type CountryOption = { code: string; name: string };

let sorted: CountryOption[] | undefined;
/** Every country with its English name, sorted by name (for pickers). */
export function countryOptions(): CountryOption[] {
  sorted ??= COUNTRY_CODES.map((code) => ({ code, name: countryName(code) })).sort((a, b) =>
    a.name.localeCompare(b.name, 'en'),
  );
  return sorted;
}

/**
 * Other names people type, all lower-case without accents. Local names of the larger markets,
 * former names, and short forms. A name only helps search: codes stay the ISO ones.
 */
const ALIASES: Record<string, string[]> = {
  GB: [
    'uk',
    'britain',
    'great britain',
    'england',
    'scotland',
    'wales',
    'northern ireland',
    'united kingdom of great britain',
  ],
  US: ['usa', 'america', 'united states of america', 'u.s.', 'u.s.a.'],
  AE: ['uae', 'emirates', 'dubai', 'abu dhabi'],
  NL: ['holland', 'nederland', 'the netherlands'],
  DE: ['deutschland'],
  ES: ['espana'],
  CH: ['schweiz', 'suisse', 'svizzera', 'swiss'],
  AT: ['osterreich', 'oesterreich'],
  IT: ['italia'],
  PL: ['polska'],
  BR: ['brasil'],
  BE: ['belgie', 'belgique'],
  SE: ['sverige'],
  NO: ['norge'],
  DK: ['danmark'],
  FI: ['suomi'],
  GR: ['hellas', 'ellada'],
  HU: ['magyarorszag'],
  HR: ['hrvatska'],
  CZ: ['czech republic', 'cesko'],
  SK: ['slovensko'],
  IE: ['eire'],
  TR: ['turkey', 'turkiye'],
  SA: ['ksa', 'saudi'],
  KR: ['korea', 'republic of korea'],
  KP: ['dprk'],
  RU: ['russian federation', 'rossiya'],
  CI: ['ivory coast', 'cote divoire'],
  MM: ['burma'],
  SZ: ['swaziland'],
  MK: ['macedonia'],
  CV: ['cabo verde'],
  TL: ['east timor'],
  VA: ['holy see', 'vatican'],
  CD: ['drc', 'dr congo', 'congo kinshasa', 'zaire'],
  CG: ['congo brazzaville'],
  VN: ['viet nam'],
  LA: ['lao'],
  IR: ['persia'],
  MD: ['moldavia'],
  IN: ['bharat'],
  JP: ['nippon'],
  CN: ['prc', 'zhongguo'],
  TW: ['republic of china'],
  ZA: ['rsa'],
  NZ: ['aotearoa'],
  PS: ['palestinian territories'],
  BA: ['bosnia'],
  VI: ['us virgin islands'],
  VG: ['bvi'],
  BQ: ['bonaire', 'sint eustatius', 'saba'],
};

/** Lower-case, accents removed, "&" read as "and", punctuation as spaces */
export function foldCountryText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();
}

let index: { option: CountryOption; name: string; words: string[]; aliases: string[] }[] | undefined;
function searchIndex() {
  index ??= countryOptions().map((option) => {
    const name = foldCountryText(option.name);
    return { option, name, words: name.split(' '), aliases: ALIASES[option.code] ?? [] };
  });
  return index;
}

/**
 * Countries matching what someone typed, best first: the exact code ("IL"), names starting with
 * it, other names starting with it ("UK", "Holland"), names with a word starting with it ("kingdom"),
 * then names containing it. An empty query lists every country by name.
 */
export function searchCountries(query: string, locale = 'en'): CountryOption[] {
  const q = foldCountryText(query);
  // In another language: names in that language, found by those as well as by the English ones
  if (locale !== 'en') {
    const all = countryOptions()
      .map((o) => ({ code: o.code, name: countryNameIn(o.code, locale) }))
      .sort((a, b) => a.name.localeCompare(b.name, locale));
    if (!q) return all;
    const english = new Map(searchCountries(query).map((o, i) => [o.code, i]));
    const rank = (o: CountryOption) => {
      const name = foldCountryText(o.name);
      if (name.startsWith(q)) return 0;
      if (name.split(' ').some((w) => w.startsWith(q))) return 1;
      return english.has(o.code) ? 2 : 3;
    };
    return all
      .map((o) => ({ o, r: o.code.toLowerCase() === q ? -1 : rank(o) }))
      .filter((x) => x.r < 3)
      .sort((a, b) => a.r - b.r)
      .map((x) => x.o);
  }
  if (!q) return countryOptions();
  const scored: { option: CountryOption; score: number }[] = [];
  for (const e of searchIndex()) {
    let score = 0;
    if (q.length === 2 && e.option.code.toLowerCase() === q) score = 100;
    else if (e.name === q || e.aliases.includes(q)) score = 90;
    else if (e.name.startsWith(q)) score = 80;
    else if (e.aliases.some((a) => a.startsWith(q))) score = 70;
    else if (e.words.some((w) => w.startsWith(q))) score = 60;
    else if (e.aliases.some((a) => a.split(' ').some((w) => w.startsWith(q)))) score = 50;
    else if (q.length >= 3 && e.name.includes(q)) score = 40;
    if (score) scored.push({ option: e.option, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.option.name.localeCompare(b.option.name, 'en'))
    .map((s) => s.option);
}

/**
 * The country a browser's language settings name ("en-GB" → GB), as a starting value for a
 * form; null when none of them names a region. A language alone ("de") is not taken as a country,
 * and "en-US" is skipped: it is the default English of browsers everywhere, so it says nothing
 * about where someone lives (and a wrong "United States" would ask for a W-9).
 */
export function countryFromLocales(locales: readonly string[] | undefined): string | null {
  for (const l of locales ?? []) {
    try {
      const locale = new Intl.Locale(l);
      const region = locale.region;
      if (locale.language === 'en' && region === 'US') continue;
      if (region && COUNTRY_SET.has(region)) return region;
    } catch {
      // not a valid tag: next one
    }
  }
  return null;
}

/**
 * Reads a list of countries (an array, or text separated by commas or spaces), keeping known
 * codes once each in the order given. `bad` lists what was not a country.
 */
export function parseCountryList(raw: unknown): { codes: string[]; bad: string[] } {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,;]+/) : [];
  const codes: string[] = [];
  const bad: string[] = [];
  for (const item of items) {
    if (typeof item === 'string' && !item.trim()) continue;
    const c = normaliseCountry(item);
    if (!c) bad.push(String(item));
    else if (!codes.includes(c)) codes.push(c);
  }
  return { codes, bad };
}

/**
 * ISO 3166-1 alpha-3 codes, in the order of COUNTRY_CODES (identity providers such as Sumsub
 * give the country of a checked ID in three letters).
 */
const ALPHA3 = (
  'AND ARE AFG ATG AIA ALB ARM AGO ATA ARG ASM AUT AUS ABW ALA AZE BIH BRB BGD BEL BFA BGR BHR BDI ' +
  'BEN BLM BMU BRN BOL BES BRA BHS BTN BVT BWA BLR BLZ CAN CCK COD CAF COG CHE CIV COK CHL CMR CHN ' +
  'COL CRI CUB CPV CUW CXR CYP CZE DEU DJI DNK DMA DOM DZA ECU EST EGY ESH ERI ESP ETH FIN FJI FLK ' +
  'FSM FRO FRA GAB GBR GRD GEO GUF GGY GHA GIB GRL GMB GIN GLP GNQ GRC SGS GTM GUM GNB GUY HKG HMD ' +
  'HND HRV HTI HUN IDN IRL ISR IMN IND IOT IRQ IRN ISL ITA JEY JAM JOR JPN KEN KGZ KHM KIR COM KNA ' +
  'PRK KOR KWT CYM KAZ LAO LBN LCA LIE LKA LBR LSO LTU LUX LVA LBY MAR MCO MDA MNE MAF MDG MHL MKD ' +
  'MLI MMR MNG MAC MNP MTQ MRT MSR MLT MUS MDV MWI MEX MYS MOZ NAM NCL NER NFK NGA NIC NLD NOR NPL ' +
  'NRU NIU NZL OMN PAN PER PYF PNG PHL PAK POL SPM PCN PRI PSE PRT PLW PRY QAT REU ROU SRB RUS RWA ' +
  'SAU SLB SYC SDN SWE SGP SHN SVN SJM SVK SLE SMR SEN SOM SUR SSD STP SLV SXM SYR SWZ TCA TCD ATF ' +
  'TGO THA TJK TKL TLS TKM TUN TON TUR TTO TUV TWN TZA UKR UGA UMI USA URY UZB VAT VCT VEN VGB VIR ' +
  'VNM VUT WLF WSM YEM MYT ZAF ZMB ZWE'
).split(' ');
const FROM_ALPHA3 = new Map(ALPHA3.map((a3, i) => [a3, COUNTRY_CODES[i] as string]));

/** The alpha-2 code for a two- or three-letter country code, or null. */
export function countryFromAlpha3(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.trim().toUpperCase();
  if (c.length === 2) return normaliseCountry(c);
  return FROM_ALPHA3.get(c) ?? null;
}

/** For the tests: both lists line up. */
export const ALPHA3_COUNT = ALPHA3.length;
