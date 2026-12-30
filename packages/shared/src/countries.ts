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

// ─── Phone calling codes ─────────────────────────────────────────────

/**
 * International calling codes (ITU-T E.164), by ISO code. Countries that share a code (+1 for the
 * US, Canada and much of the Caribbean, +7, +44 with the Crown Dependencies) each list it, so the
 * picker can show the country people know. Places with no public phone service are left out.
 */
const CALLING: Record<string, string> = Object.fromEntries(
  (
    'AD376 AE971 AF93 AG1 AI1 AL355 AM374 AO244 AQ672 AR54 AS1 AT43 AU61 AW297 AX358 AZ994 BA387 ' +
    'BB1 BD880 BE32 BF226 BG359 BH973 BI257 BJ229 BL590 BM1 BN673 BO591 BQ599 BR55 BS1 BT975 BW267 ' +
    'BY375 BZ501 CA1 CC61 CD243 CF236 CG242 CH41 CI225 CK682 CL56 CM237 CN86 CO57 CR506 CU53 CV238 ' +
    'CW599 CX61 CY357 CZ420 DE49 DJ253 DK45 DM1 DO1 DZ213 EC593 EE372 EG20 EH212 ER291 ES34 ET251 ' +
    'FI358 FJ679 FK500 FM691 FO298 FR33 GA241 GB44 GD1 GE995 GF594 GG44 GH233 GI350 GL299 GM220 ' +
    'GN224 GP590 GQ240 GR30 GT502 GU1 GW245 GY592 HK852 HN504 HR385 HT509 HU36 ID62 IE353 IL972 ' +
    'IM44 IN91 IO246 IQ964 IR98 IS354 IT39 JE44 JM1 JO962 JP81 KE254 KG996 KH855 KI686 KM269 KN1 ' +
    'KP850 KR82 KW965 KY1 KZ7 LA856 LB961 LC1 LI423 LK94 LR231 LS266 LT370 LU352 LV371 LY218 MA212 ' +
    'MC377 MD373 ME382 MF590 MG261 MH692 MK389 ML223 MM95 MN976 MO853 MP1 MQ596 MR222 MS1 MT356 ' +
    'MU230 MV960 MW265 MX52 MY60 MZ258 NA264 NC687 NE227 NF672 NG234 NI505 NL31 NO47 NP977 NR674 ' +
    'NU683 NZ64 OM968 PA507 PE51 PF689 PG675 PH63 PK92 PL48 PM508 PN64 PR1 PS970 PT351 PW680 PY595 ' +
    'QA974 RE262 RO40 RS381 RU7 RW250 SA966 SB677 SC248 SD249 SE46 SG65 SH290 SI386 SJ47 SK421 SL232 ' +
    'SM378 SN221 SO252 SR597 SS211 ST239 SV503 SX1 SY963 SZ268 TC1 TD235 TG228 TH66 TJ992 TK690 ' +
    'TL670 TM993 TN216 TO676 TR90 TT1 TV688 TW886 TZ255 UA380 UG256 US1 UY598 UZ998 VA39 VC1 VE58 ' +
    'VG1 VI1 VN84 VU678 WF681 WS685 YE967 YT262 ZA27 ZM260 ZW263'
  )
    .split(' ')
    .map((e) => [e.slice(0, 2), e.slice(2)]),
);

/** The calling code of a country, without the + ("44"), or null when it has none. */
export function callingCode(country: string | null | undefined): string | null {
  return (country && CALLING[country.toUpperCase()]) || null;
}

/** Countries with a calling code, for the phone picker */
export const PHONE_COUNTRY_CODES = COUNTRY_CODES.filter((c) => CALLING[c]);

/**
 * Countries for the phone picker matching a search: a country name, ISO code or common name
 * (as `searchCountries`), or the calling code with or without + ("+91", "91").
 */
export function searchPhoneCountries(query: string, locale = 'en'): (CountryOption & { dial: string })[] {
  const q = query.trim();
  const digits = q.replace(/^\+/, '');
  const list = /^\d{1,4}$/.test(digits)
    ? countryOptions().filter((c) => CALLING[c.code]?.startsWith(digits))
    : searchCountries(q, locale).filter((c) => CALLING[c.code]);
  // An exact code first ("1" puts the US and Canada above +1 268…)
  return list
    .map((c) => ({ ...c, dial: CALLING[c.code] as string }))
    .sort((a, b) => (/^\d/.test(digits) ? Number(a.dial !== digits) - Number(b.dial !== digits) : 0));
}

/** Calling codes whose numbers keep their leading 0 after the code (Italy, San Marino, …) */
const KEEPS_ZERO = new Set(['39', '378', '225', '242']);

/**
 * A number in international form (+ and digits) from the country picked and the number typed.
 * A number typed with its own + is taken as it is; otherwise spaces, dashes and brackets go, and
 * the national 0 people type at home (07946… in the UK) is dropped where the country does not keep
 * it. Null when the result is not 7–15 digits.
 */
export function phoneFromParts(country: string | null | undefined, number: string): string | null {
  const raw = number.trim().replace(/[\s().-]/g, '');
  if (!raw) return null;
  let full: string;
  if (raw.startsWith('+')) full = raw;
  else if (raw.startsWith('00')) full = `+${raw.slice(2)}`;
  else {
    const dial = callingCode(country);
    if (!dial) return null;
    full = `+${dial}${KEEPS_ZERO.has(dial) ? raw : raw.replace(/^0/, '')}`;
  }
  return /^\+[1-9]\d{6,14}$/.test(full) ? full : null;
}

/** Which country a shared calling code means when nothing else says (+1 → the US, +44 → the UK) */
const MAIN_FOR_CODE: Record<string, string> = {
  '1': 'US',
  '7': 'RU',
  '39': 'IT',
  '44': 'GB',
  '47': 'NO',
  '61': 'AU',
  '64': 'NZ',
  '212': 'MA',
  '262': 'RE',
  '358': 'FI',
  '590': 'GP',
  '599': 'CW',
  '672': 'NF',
};

/**
 * A stored number split back into the picker's two parts: the country (the longest calling code
 * that matches; for a shared code the hint country if it has that code, else the main one) and
 * the rest of the digits. A number that matches no code keeps the hint and its own text.
 */
export function splitPhone(
  phone: string | null | undefined,
  hint?: string | null,
): { country: string | null; number: string } {
  const raw = (phone ?? '').trim();
  const digits = raw.replace(/[^\d]/g, '');
  if (!raw.startsWith('+') || !digits) return { country: hint ?? null, number: raw };
  for (let len = 3; len >= 1; len--) {
    const code = digits.slice(0, len);
    const countries = PHONE_COUNTRY_CODES.filter((c) => CALLING[c] === code);
    if (!countries.length) continue;
    const h = hint?.toUpperCase();
    const country = h && countries.includes(h) ? h : (MAIN_FOR_CODE[code] ?? (countries[0] as string));
    const rest = digits.slice(len);
    return { country, number: rest };
  }
  return { country: hint ?? null, number: raw };
}

/** A made-up number in the way people write it at home, to show in an empty phone field */
const EXAMPLES: Record<string, string> = {
  AE: '50 123 4567',
  SA: '50 123 4567',
  GB: '7400 123456',
  IN: '98765 43210',
  US: '201 555 0123',
  CA: '506 234 5678',
  ES: '612 34 56 78',
  MX: '55 1234 5678',
  NG: '802 123 4567',
  PK: '301 2345678',
  DE: '1512 3456789',
  FR: '6 12 34 56 78',
};
export const phoneExample = (country: string | null | undefined): string =>
  (country && EXAMPLES[country.toUpperCase()]) || '';

/** The phone picker's country when staff have not chosen another (Funded Beyond is in Dubai) */
export const DEFAULT_PHONE_COUNTRY = 'AE';
