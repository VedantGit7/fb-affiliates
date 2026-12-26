/**
 * The built-in fields of the sign-up form (SPEC ONB-1), which staff can switch on, make required,
 * limit to individuals or companies, and reword. Name, email, password, country, individual or
 * company (with the company name) and the agreements are always asked; the programme's own
 * questions are in ./compliance (ApplicationQuestion). Kept in Brand.signupFields.
 */
import type { PartnerTypeKey } from './compliance';

export type SignupFieldKey =
  | 'phone'
  | 'website'
  | 'address'
  | 'socialLinks'
  | 'trafficSources'
  | 'expectedVolume';
export type FieldMode = 'off' | 'optional' | 'required';

export const TRAFFIC_SOURCES = [
  'Website or blog',
  'YouTube',
  'Social media',
  'Telegram or Discord community',
  'Paid ads',
  'Email list',
  'Trading community or forum',
  'Introducing broker (IB) network',
  'Other',
] as const;

export const EXPECTED_VOLUMES = [
  'Just starting',
  '1–10 sales a month',
  '11–50 sales a month',
  '51–200 sales a month',
  'More than 200 sales a month',
] as const;

export const MAX_SOCIAL_LINKS = 5;

export interface SignupFieldDefinition {
  key: SignupFieldKey;
  label: string;
  help: string;
  /** How the form asks it */
  input: 'tel' | 'url' | 'textarea' | 'links' | 'checkboxes' | 'select';
  options?: readonly string[];
}

export const SIGNUP_FIELDS: SignupFieldDefinition[] = [
  { key: 'phone', label: 'Phone', help: 'With the country code, e.g. +44 20 7946 0000', input: 'tel' },
  { key: 'website', label: 'Website', help: 'Where you will promote us, if you have a site', input: 'url' },
  { key: 'address', label: 'Address', help: 'Your postal address', input: 'textarea' },
  {
    key: 'socialLinks',
    label: 'Social profiles',
    help: `Links to your channels or profiles, up to ${MAX_SOCIAL_LINKS}`,
    input: 'links',
  },
  {
    key: 'trafficSources',
    label: 'Where your traffic comes from',
    help: 'Pick every one that applies',
    input: 'checkboxes',
    options: TRAFFIC_SOURCES,
  },
  {
    key: 'expectedVolume',
    label: 'Expected sales',
    help: 'Roughly how many challenges you expect to sell',
    input: 'select',
    options: EXPECTED_VOLUMES,
  },
];
export const SIGNUP_FIELD_KEYS = SIGNUP_FIELDS.map((f) => f.key);

export interface SignupFieldSetting {
  mode: FieldMode;
  /** Only individuals or only companies; null = both */
  appliesTo: PartnerTypeKey | null;
  /** Staff's own wording; null = the built-in label and help */
  label: string | null;
  help: string | null;
}
export type SignupFieldSettings = Record<SignupFieldKey, SignupFieldSetting>;

/** Before staff change anything: the website and traffic sources are asked, not required. */
const DEFAULTS: Record<SignupFieldKey, FieldMode> = {
  phone: 'off',
  website: 'optional',
  address: 'off',
  socialLinks: 'off',
  trafficSources: 'optional',
  expectedVolume: 'off',
};

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Reads stored settings, filling in the defaults and dropping anything malformed. */
export function signupFieldSettings(raw: unknown): SignupFieldSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = {} as SignupFieldSettings;
  for (const key of SIGNUP_FIELD_KEYS) {
    const r = o[key] && typeof o[key] === 'object' ? (o[key] as Record<string, unknown>) : {};
    out[key] = {
      mode: r.mode === 'off' || r.mode === 'optional' || r.mode === 'required' ? r.mode : DEFAULTS[key],
      appliesTo: r.appliesTo === 'INDIVIDUAL' || r.appliesTo === 'COMPANY' ? r.appliesTo : null,
      label: text(r.label, 80),
      help: text(r.help, 200),
    };
  }
  return out;
}

export interface SignupFieldView {
  key: SignupFieldKey;
  label: string;
  help: string;
  input: SignupFieldDefinition['input'];
  options: string[];
  required: boolean;
}

/** The fields the form shows an individual or a company, in order, with their wording. */
export function signupFieldsFor(
  settings: SignupFieldSettings,
  partnerType: PartnerTypeKey,
  /** The programme's own choices for a field (SET-7), instead of the built-in ones */
  choices: Partial<Record<SignupFieldKey, readonly string[]>> = {},
): SignupFieldView[] {
  return SIGNUP_FIELDS.flatMap((f) => {
    const s = settings[f.key];
    if (s.mode === 'off' || (s.appliesTo && s.appliesTo !== partnerType)) return [];
    return [
      {
        key: f.key,
        label: s.label ?? f.label,
        help: s.help ?? f.help,
        input: f.input,
        options: [...(choices[f.key] ?? f.options ?? [])],
        required: s.mode === 'required',
      },
    ];
  });
}

export interface SignupFieldValues {
  phone?: string;
  website?: string;
  address?: string;
  socialLinks?: string[];
  trafficSources?: string[];
  expectedVolume?: string;
}

/** A web address with https:// added when missing, or null if it is not one. */
export function normaliseUrl(raw: string): string | null {
  const v = raw.trim();
  if (!v || v.length > 500) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.')) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Checks what the applicant gave for the fields they were shown. Returns the values to keep, or
 * the first problem with the field it is about. Fields not shown are ignored.
 */
export function validateSignupFields(
  settings: SignupFieldSettings,
  partnerType: PartnerTypeKey,
  raw: unknown,
  choices: Partial<Record<SignupFieldKey, readonly string[]>> = {},
): { values: SignupFieldValues } | { error: string; field: SignupFieldKey } {
  const given = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const values: SignupFieldValues = {};
  for (const f of signupFieldsFor(settings, partnerType, choices)) {
    const v = given[f.key];
    const list = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
    const empty =
      f.input === 'links' || f.input === 'checkboxes'
        ? list.length === 0
        : !(typeof v === 'string' && v.trim());
    if (empty) {
      if (f.required) return { error: `Please fill in “${f.label}”`, field: f.key };
      continue;
    }
    const bad = { error: `“${f.label}” does not look right. ${f.help}.`.replace('..', '.'), field: f.key };
    switch (f.key) {
      case 'phone': {
        const s = (v as string).trim();
        if (!/^\+?[0-9 ()./-]{6,32}$/.test(s) || (s.match(/\d/g)?.length ?? 0) < 6) return bad;
        values.phone = s;
        break;
      }
      case 'website': {
        const u = normaliseUrl(v as string);
        if (!u) return bad;
        values.website = u;
        break;
      }
      case 'address': {
        const s = (v as string).trim();
        if (s.length > 500) return { error: `“${f.label}”: at most 500 characters`, field: f.key };
        values.address = s;
        break;
      }
      case 'socialLinks': {
        if (list.length > MAX_SOCIAL_LINKS)
          return { error: `“${f.label}”: at most ${MAX_SOCIAL_LINKS} links`, field: f.key };
        const urls = list.map(normaliseUrl);
        if (urls.some((u) => !u)) return bad;
        values.socialLinks = [...new Set(urls as string[])];
        break;
      }
      case 'trafficSources': {
        if (!list.every((x) => f.options.includes(x))) return bad;
        values.trafficSources = f.options.filter((o) => list.includes(o));
        break;
      }
      case 'expectedVolume': {
        if (!f.options.includes(v as string)) return bad;
        values.expectedVolume = v as string;
        break;
      }
    }
  }
  return { values };
}
