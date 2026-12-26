/**
 * The lead API and lead forwarding (LEAD-1, LEAD-2, LEAD-4): the rules, without the database.
 *
 * - Partners send leads to the offers they may promote ("products"). A lead's fields, which are
 *   required, the country and phone rules, what counts as a duplicate, caps and the consent
 *   wording are the brand's and the offer's settings; ours are examples.
 * - Each offer can forward its leads to the advertiser's system: field mapping for the request,
 *   headers and the answer, an API key or a JWT, calling hours and retries. Advertisers send status
 *   updates back, mapped to the brand's own statuses.
 *
 * Server and browser both use this file: nothing here needs Node.
 */
import { normaliseCountry } from './countries';
import { type Texts, textIn } from './offers';
import { isTimeZone, zonedNow } from './time-zone';

/** Marks a text partners read, so the portal translates it (the same as msg in @fb/i18n) */
const msg = <T extends string>(text: T): T => text;

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const textsOk = (v: unknown, max: number) =>
  isObj(v) &&
  Object.entries(v).every(([k, s]) => /^[a-z]{2}$/.test(k) && typeof s === 'string' && s.length <= max);
const hasEnglish = (v: unknown) => isObj(v) && typeof v.en === 'string' && v.en.trim().length > 0;

// ─── The fields of a lead ──────────────────────────────────────────────

export const LEAD_FIELD_TYPES = ['text', 'email', 'phone', 'country', 'select', 'number', 'date'] as const;
export type LeadFieldType = (typeof LEAD_FIELD_TYPES)[number];
export const LEAD_FIELD_TYPE_LABELS: Record<LeadFieldType, string> = {
  text: 'Text',
  email: 'Email',
  phone: 'Phone',
  country: 'Country',
  select: 'One of a list',
  number: 'Number',
  date: 'Date',
};

export interface LeadField {
  key: string;
  label: Texts;
  type: LeadFieldType;
  required: boolean;
  /** For "select": the values partners may send */
  options?: string[];
}

/** Fields every lead has, because the rules use them; their label and whether required can change */
export const SYSTEM_LEAD_FIELDS: Record<string, LeadFieldType> = {
  email: 'email',
  phone: 'phone',
  country: 'country',
};
export const MAX_LEAD_FIELDS = 30;

export const DEFAULT_LEAD_FIELDS: LeadField[] = [
  { key: 'first_name', label: { en: 'First name', es: 'Nombre' }, type: 'text', required: true },
  { key: 'last_name', label: { en: 'Last name', es: 'Apellidos' }, type: 'text', required: true },
  { key: 'email', label: { en: 'Email', es: 'Correo electrónico' }, type: 'email', required: true },
  { key: 'phone', label: { en: 'Phone', es: 'Teléfono' }, type: 'phone', required: true },
  { key: 'country', label: { en: 'Country', es: 'País' }, type: 'country', required: true },
  { key: 'language', label: { en: 'Language', es: 'Idioma' }, type: 'text', required: false },
];

export function leadFieldsProblem(list: unknown): string | null {
  if (!Array.isArray(list)) return 'Fields must be a list';
  if (list.length > MAX_LEAD_FIELDS) return `At most ${MAX_LEAD_FIELDS} fields`;
  const seen = new Set<string>();
  for (const f of list) {
    if (!isObj(f)) return 'Each field must be an object';
    if (typeof f.key !== 'string' || !KEY.test(f.key))
      return 'A field key is lower-case letters, digits and _, starting with a letter';
    if (seen.has(f.key)) return `The key ${f.key} is used twice`;
    seen.add(f.key);
    if (!textsOk(f.label, 80) || !hasEnglish(f.label)) return `Give the field ${f.key} a name in English`;
    if (!(LEAD_FIELD_TYPES as readonly unknown[]).includes(f.type))
      return `The field ${f.key} has an unknown type`;
    const fixed = SYSTEM_LEAD_FIELDS[f.key];
    if (fixed && f.type !== fixed)
      return `The field ${f.key} must be of the type ${LEAD_FIELD_TYPE_LABELS[fixed]}`;
    if (!fixed && (f.type === 'email' || f.type === 'phone' || f.type === 'country'))
      return `Only the field ${f.type} can be of the type ${LEAD_FIELD_TYPE_LABELS[f.type]}`;
    if (typeof f.required !== 'boolean') return `Say whether ${f.key} must be sent`;
    if (f.type === 'select') {
      const o = f.options;
      if (!Array.isArray(o) || o.length < 1 || o.length > 50) return `Give ${f.key} 1 to 50 choices`;
      if (o.some((x) => typeof x !== 'string' || !x.trim() || x.length > 80))
        return `A choice of ${f.key} is empty or too long`;
      if (new Set(o).size !== o.length) return `A choice of ${f.key} is there twice`;
    } else if (f.options !== undefined) return `Only a list field has choices (${f.key})`;
  }
  for (const k of Object.keys(SYSTEM_LEAD_FIELDS))
    if (!seen.has(k)) return `The field ${k} cannot be removed`;
  return null;
}

export function readLeadFields(raw: unknown): LeadField[] {
  return Array.isArray(raw) && raw.length && !leadFieldsProblem(raw)
    ? (raw as LeadField[])
    : DEFAULT_LEAD_FIELDS;
}

// ─── Statuses advertisers report ──────────────────────────────────────

/** What a status means in the reports: still open, taken by the advertiser, turned down, a sale */
export const LEAD_STATUS_KINDS = ['open', 'accepted', 'rejected', 'converted'] as const;
export type LeadStatusKind = (typeof LEAD_STATUS_KINDS)[number];
export const LEAD_STATUS_KIND_LABELS: Record<LeadStatusKind, string> = {
  open: 'Still open',
  accepted: 'Taken by the advertiser',
  rejected: 'Turned down',
  converted: 'A sale',
};

export interface LeadStatus {
  key: string;
  label: Texts;
  kind: LeadStatusKind;
}

export const DEFAULT_LEAD_STATUSES: LeadStatus[] = [
  { key: 'new', label: { en: 'New', es: 'Nuevo' }, kind: 'open' },
  { key: 'contacted', label: { en: 'Contacted', es: 'Contactado' }, kind: 'open' },
  { key: 'qualified', label: { en: 'Qualified', es: 'Cualificado' }, kind: 'accepted' },
  { key: 'not_interested', label: { en: 'Not interested', es: 'No interesado' }, kind: 'rejected' },
  { key: 'wrong_details', label: { en: 'Wrong details', es: 'Datos erróneos' }, kind: 'rejected' },
  { key: 'bought', label: { en: 'Bought', es: 'Compró' }, kind: 'converted' },
];

export function leadStatusesProblem(list: unknown): string | null {
  if (!Array.isArray(list) || !list.length) return 'Keep at least one status';
  if (list.length > 30) return 'At most 30 statuses';
  const seen = new Set<string>();
  for (const s of list) {
    if (!isObj(s)) return 'Each status must be an object';
    if (typeof s.key !== 'string' || !KEY.test(s.key))
      return 'A status key is lower-case letters, digits and _, starting with a letter';
    if (seen.has(s.key)) return `The key ${s.key} is used twice`;
    seen.add(s.key);
    if (!textsOk(s.label, 60) || !hasEnglish(s.label)) return `Give the status ${s.key} a name in English`;
    if (!(LEAD_STATUS_KINDS as readonly unknown[]).includes(s.kind)) return `Say what ${s.key} means`;
  }
  return null;
}

export function readLeadStatuses(raw: unknown): LeadStatus[] {
  return Array.isArray(raw) && raw.length && !leadStatusesProblem(raw)
    ? (raw as LeadStatus[])
    : DEFAULT_LEAD_STATUSES;
}

// ─── The brand's lead settings ────────────────────────────────────────

export const RETENTION_DAYS = { min: 1, max: 3650, default: 90 } as const;
export const CONSENT_MAX_AGE_HOURS = { min: 1, max: 720, default: 24 } as const;

// ─── Country and phone rules ──────────────────────────────────────────

/** In a country, the phone must start with one of these (digits after +) and have this many digits */
export interface PhoneRule {
  country: string;
  prefixes: string[];
  minDigits: number;
  maxDigits: number;
}

export function phoneRulesProblem(list: unknown): string | null {
  if (!Array.isArray(list)) return 'Phone rules must be a list';
  if (list.length > 250) return 'At most 250 phone rules';
  const seen = new Set<string>();
  for (const r of list) {
    if (!isObj(r)) return 'Each phone rule must be an object';
    const c = normaliseCountry(r.country);
    if (!c) return 'A phone rule has no valid country';
    if (seen.has(c)) return `There are two phone rules for ${c}`;
    seen.add(c);
    if (!Array.isArray(r.prefixes) || !r.prefixes.length || r.prefixes.length > 20)
      return `Give ${c} 1 to 20 phone prefixes`;
    if (r.prefixes.some((p) => typeof p !== 'string' || !/^\d{1,6}$/.test(p)))
      return `A phone prefix of ${c} is 1 to 6 digits, without +`;
    const min = r.minDigits;
    const max = r.maxDigits;
    if (
      !Number.isInteger(min) ||
      !Number.isInteger(max) ||
      (min as number) < 7 ||
      (max as number) > 15 ||
      (min as number) > (max as number)
    )
      return `The digits of ${c} are 7 to 15, the least first`;
  }
  return null;
}

/** "+44 7700 900-123" → "447700900123"; null when it is not an international number */
export function normalisePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/[\s().-]/g, '');
  const m = /^(?:\+|00)(\d{7,15})$/.exec(s);
  return m ? (m[1] as string) : null;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$/;
export function normaliseEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  return s.length <= 254 && EMAIL.test(s) ? s : null;
}

// ─── What counts as a duplicate ───────────────────────────────────────

export const DUPLICATE_MATCH = ['off', 'email', 'phone', 'either', 'both'] as const;
export type DuplicateMatch = (typeof DUPLICATE_MATCH)[number];
export const DUPLICATE_MATCH_LABELS: Record<DuplicateMatch, string> = {
  off: 'Nothing: every lead is new',
  email: 'The same email',
  phone: 'The same phone',
  either: 'The same email or the same phone',
  both: 'The same email and the same phone',
};
export interface DuplicateRule {
  match: DuplicateMatch;
  /** Looked for in the leads of this many days before */
  days: number;
  /** In this offer's leads only, or in every offer's of the brand */
  across: 'offer' | 'brand';
}
export const DEFAULT_DUPLICATE_RULE: DuplicateRule = { match: 'either', days: 30, across: 'offer' };

export function duplicateRuleProblem(v: unknown): string | null {
  if (!isObj(v)) return 'The duplicate rule must be an object';
  if (!(DUPLICATE_MATCH as readonly unknown[]).includes(v.match)) return 'Say what counts as a duplicate';
  if (!Number.isInteger(v.days) || (v.days as number) < 1 || (v.days as number) > 365)
    return 'Look for duplicates in 1 to 365 days';
  if (v.across !== 'offer' && v.across !== 'brand') return 'Say where duplicates are looked for';
  return null;
}

export function readDuplicateRule(raw: unknown): DuplicateRule {
  return duplicateRuleProblem(raw) ? DEFAULT_DUPLICATE_RULE : (raw as DuplicateRule);
}

// ─── Checking a lead ──────────────────────────────────────────────────

/** Why a lead was refused; the partner reads the message (in their language in the portal) */
export const LEAD_REFUSALS = {
  fields: msg('A field is missing or not valid'),
  email: msg('The email is not valid'),
  phone: msg('The phone is not an international number (start with + and the country code)'),
  phone_country: msg('The phone does not match the rules of the lead’s country'),
  country: msg('The offer does not take leads from this country'),
  consent: msg('The visitor’s consent is missing, too old or not the current wording'),
  duplicate: msg('This lead was sent before'),
  cap: msg('The offer takes no more leads today or this month'),
  partner_cap: msg('You have sent all the leads you may send to this offer today or this month'),
  closed: msg('The offer does not take leads now'),
  not_allowed: msg('You may not send leads to this offer'),
  no_route: msg('No advertiser takes leads from this country'),
} as const;
export type LeadRefusal = keyof typeof LEAD_REFUSALS;

export interface LeadRules {
  fields: LeadField[];
  /** Fields this offer needs as well */
  alsoRequired: string[];
  /** Countries it takes; empty: every country */
  countries: string[];
  phoneRules: PhoneRule[];
}

export type LeadCheck =
  | {
      ok: true;
      /** Every field sent, cleaned (email lower case, phone digits, country upper case) */
      values: Record<string, string>;
      country: string;
      email: string | null;
      phone: string | null;
    }
  | { ok: false; reason: LeadRefusal; field?: string; message: string };

export function checkLead(input: Record<string, unknown>, rules: LeadRules): LeadCheck {
  const refuse = (reason: LeadRefusal, field?: string, detail?: string): LeadCheck => ({
    ok: false,
    reason,
    ...(field && { field }),
    message: detail ?? LEAD_REFUSALS[reason],
  });
  const values: Record<string, string> = {};
  const known = new Set(rules.fields.map((f) => f.key));
  for (const k of Object.keys(input)) if (!known.has(k)) return refuse('fields', k, `There is no field ${k}`);
  for (const f of rules.fields) {
    const raw = input[f.key];
    const empty = raw == null || (typeof raw === 'string' && !raw.trim());
    if (empty) {
      if (f.required || rules.alsoRequired.includes(f.key)) return refuse('fields', f.key, `Send ${f.key}`);
      continue;
    }
    if (typeof raw !== 'string' && typeof raw !== 'number')
      return refuse('fields', f.key, `${f.key} must be text`);
    const s = String(raw).trim();
    if (s.length > 500) return refuse('fields', f.key, `${f.key} is longer than 500 characters`);
    switch (f.type) {
      case 'email': {
        const e = normaliseEmail(s);
        if (!e) return refuse('email', f.key);
        values[f.key] = e;
        break;
      }
      case 'phone': {
        const p = normalisePhone(s);
        if (!p) return refuse('phone', f.key);
        values[f.key] = p;
        break;
      }
      case 'country': {
        const c = normaliseCountry(s);
        if (!c) return refuse('fields', f.key, `${f.key} is not a country code`);
        values[f.key] = c;
        break;
      }
      case 'select':
        if (!(f.options ?? []).includes(s))
          return refuse('fields', f.key, `${f.key} is not one of its choices`);
        values[f.key] = s;
        break;
      case 'number':
        if (!/^-?\d+(\.\d+)?$/.test(s)) return refuse('fields', f.key, `${f.key} must be a number`);
        values[f.key] = s;
        break;
      case 'date':
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)))
          return refuse('fields', f.key, `${f.key} must be a date (YYYY-MM-DD)`);
        values[f.key] = s;
        break;
      default:
        values[f.key] = s;
    }
  }
  const country = values.country;
  if (!country) return refuse('fields', 'country', 'Send country');
  if (rules.countries.length && !rules.countries.includes(country)) return refuse('country', 'country');
  const phone = values.phone ?? null;
  if (phone) {
    const rule = rules.phoneRules.find((r) => r.country === country);
    if (
      rule &&
      (!rule.prefixes.some((p) => phone.startsWith(p)) ||
        phone.length < rule.minDigits ||
        phone.length > rule.maxDigits)
    )
      return refuse('phone_country', 'phone');
  }
  return { ok: true, values, country, email: values.email ?? null, phone };
}

// ─── Consent ─────────────────────────────────────────────────────────

export interface ConsentIn {
  given?: unknown;
  at?: unknown;
  version?: unknown;
}

/** The visitor agreed to the brand's wording of that version, at that time, not long ago */
export function checkConsent(
  c: ConsentIn | null | undefined,
  opts: { versions: readonly number[]; maxAgeHours: number; now: Date },
): { ok: true; at: Date; version: number } | { ok: false } {
  if (!c || c.given !== true || typeof c.at !== 'string') return { ok: false };
  const at = new Date(c.at);
  if (Number.isNaN(at.getTime())) return { ok: false };
  const ms = opts.now.getTime() - at.getTime();
  if (ms < -5 * 60_000 || ms > opts.maxAgeHours * 3600_000) return { ok: false };
  const v = c.version;
  if (typeof v !== 'number' || !opts.versions.includes(v)) return { ok: false };
  return { ok: true, at, version: v };
}

export function consentTextsProblem(v: unknown): string | null {
  if (!textsOk(v, 4000)) return 'The consent wording must be a text per language';
  if (!hasEnglish(v)) return 'Write the consent wording in English';
  return null;
}

// ─── Forwarding: the request ─────────────────────────────────────────

/** Values of the lead itself that a mapping can send, besides its fields */
export const LEAD_MACROS = {
  lead_id: 'The lead’s ID here (send it so the advertiser can ignore a lead sent again)',
  phone_e164: 'The phone with + and the country code (the phone field has digits only)',
  partner_id: 'The partner’s code',
  offer_id: 'The offer’s ID',
  consent_at: 'When the visitor agreed (ISO time)',
  consent_text: 'The wording the visitor agreed to, in the lead’s language',
  received_at: 'When the lead came in (ISO time)',
  sub1: 'Sub-ID 1',
  sub2: 'Sub-ID 2',
  sub3: 'Sub-ID 3',
  sub4: 'Sub-ID 4',
  sub5: 'Sub-ID 5',
} as const;
export type LeadMacro = keyof typeof LEAD_MACROS;

/** One value sent: `to` is the name the advertiser wants (dots nest in JSON), from a field, a macro or a fixed value */
export interface MappingRow {
  to: string;
  from?: string;
  value?: string;
}

export const DEFAULT_MAPPING: MappingRow[] = [
  { to: 'first_name', from: 'first_name' },
  { to: 'last_name', from: 'last_name' },
  { to: 'email', from: 'email' },
  { to: 'phone', from: 'phone' },
  { to: 'country', from: 'country' },
  { to: 'reference', from: 'lead_id' },
];

const TARGET = /^[A-Za-z_][A-Za-z0-9_-]{0,59}(?:\.[A-Za-z_][A-Za-z0-9_-]{0,59}){0,3}$/;

export function mappingProblem(list: unknown, fields: readonly LeadField[]): string | null {
  if (!Array.isArray(list) || !list.length) return 'Send at least one value';
  if (list.length > 60) return 'At most 60 values';
  const keys = new Set(fields.map((f) => f.key));
  const seen = new Set<string>();
  for (const r of list) {
    if (!isObj(r)) return 'Each value must be an object';
    if (typeof r.to !== 'string' || !TARGET.test(r.to))
      return `${String(r.to ?? '')} is not a name the advertiser can get`;
    if (seen.has(r.to)) return `${r.to} is sent twice`;
    // a.b and a cannot both be sent
    for (const s of seen)
      if (s.startsWith(`${r.to}.`) || r.to.startsWith(`${s}.`)) return `${r.to} and ${s} overlap`;
    seen.add(r.to);
    const hasFrom = typeof r.from === 'string' && r.from !== '';
    const hasValue = typeof r.value === 'string';
    if (hasFrom === hasValue) return `${r.to}: send a field or a fixed value`;
    if (hasFrom && !keys.has(r.from as string) && !Object.hasOwn(LEAD_MACROS, r.from as string))
      return `${r.to}: there is no field or value ${r.from}`;
    if (hasValue && (r.value as string).length > 500) return `${r.to}: the fixed value is too long`;
  }
  return null;
}

/** The value of each row for one lead */
export function mappedValues(
  mapping: readonly MappingRow[],
  values: Record<string, string>,
): [string, string][] {
  return mapping.map((r) => [r.to, r.value ?? values[r.from ?? ''] ?? '']);
}

/** JSON (dots nest), a form, or the query string of a GET */
export function renderBody(pairs: readonly [string, string][], format: 'json' | 'form'): string {
  if (format === 'form') return new URLSearchParams(pairs as [string, string][]).toString();
  const out: Record<string, unknown> = {};
  for (const [to, v] of pairs) {
    const parts = to.split('.');
    let at = out;
    for (const p of parts.slice(0, -1)) {
      at[p] ??= {};
      at = at[p] as Record<string, unknown>;
    }
    at[parts[parts.length - 1] as string] = v;
  }
  return JSON.stringify(out);
}

export interface HeaderRow {
  name: string;
  value: string;
}

/** Headers we set ourselves, or that would change how the request is read */
const OWN_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'idempotency-key',
  'x-fb-lead',
  'x-fb-attempt',
  'user-agent',
]);

export function headersProblem(list: unknown, authHeader?: string | null): string | null {
  if (!Array.isArray(list)) return 'Headers must be a list';
  if (list.length > 20) return 'At most 20 headers';
  const seen = new Set<string>();
  for (const h of list) {
    if (!isObj(h) || typeof h.name !== 'string' || typeof h.value !== 'string')
      return 'Each header has a name and a value';
    const n = h.name.toLowerCase();
    if (!/^[a-z0-9-]{1,60}$/.test(n)) return `${h.name} is not a header name`;
    if (OWN_HEADERS.has(n)) return `The header ${h.name} is set by us`;
    if (authHeader && n === authHeader.toLowerCase())
      return `${h.name} carries the key: set it under sign-in`;
    if (seen.has(n)) return `The header ${h.name} is there twice`;
    seen.add(n);
    if (h.value.length > 500 || /[\r\n]/.test(h.value))
      return `The value of ${h.name} is too long or has a line break`;
  }
  return null;
}

// ─── Forwarding: signing in ──────────────────────────────────────────

export const LEAD_AUTH_TYPES = ['none', 'api_key', 'jwt'] as const;
export type LeadAuthType = (typeof LEAD_AUTH_TYPES)[number];
export const LEAD_AUTH_LABELS: Record<LeadAuthType, string> = {
  none: 'No key',
  api_key: 'An API key in a header',
  jwt: 'A JWT signed with a shared secret (HS256)',
};

/** How the key is sent; the key or secret itself is stored encrypted and never shown again */
export interface LeadAuth {
  type: LeadAuthType;
  /** The header carrying it, "Authorization" by default */
  header?: string;
  /** Put before the key, as in "Bearer " */
  prefix?: string;
  /** JWT claims */
  issuer?: string;
  audience?: string;
  /** How long a JWT is valid */
  ttlSeconds?: number;
}

export function authProblem(v: unknown): string | null {
  if (!isObj(v) || !(LEAD_AUTH_TYPES as readonly unknown[]).includes(v.type)) return 'Say how we sign in';
  if (v.type === 'none') return null;
  const header = v.header ?? 'Authorization';
  if (typeof header !== 'string' || !/^[A-Za-z0-9-]{1,60}$/.test(header))
    return 'The key’s header is not a header name';
  if (OWN_HEADERS.has(header.toLowerCase())) return `The header ${header} is set by us`;
  if (
    v.prefix !== undefined &&
    (typeof v.prefix !== 'string' || v.prefix.length > 30 || /[\r\n]/.test(v.prefix))
  )
    return 'The text before the key is too long';
  if (v.type === 'jwt') {
    for (const k of ['issuer', 'audience'] as const)
      if (v[k] !== undefined && (typeof v[k] !== 'string' || (v[k] as string).length > 200))
        return `The JWT ${k} is too long`;
    if (
      v.ttlSeconds !== undefined &&
      (!Number.isInteger(v.ttlSeconds) || (v.ttlSeconds as number) < 30 || (v.ttlSeconds as number) > 86400)
    )
      return 'A JWT is valid 30 seconds to a day';
  }
  return null;
}

// ─── Forwarding: the answer ──────────────────────────────────────────

/** How the advertiser's answer says it took the lead, its ID there, and why it did not */
export interface AnswerRule {
  /** Taken when the HTTP status is 2xx, or (with a path) when that field also has one of these values */
  okPath?: string;
  okValues?: string[];
  idPath?: string;
  reasonPath?: string;
}

const PATH = /^[A-Za-z0-9_-]{1,60}(?:\.[A-Za-z0-9_-]{1,60}){0,5}$/;

export function answerRuleProblem(v: unknown): string | null {
  if (!isObj(v)) return 'The answer rule must be an object';
  for (const k of ['okPath', 'idPath', 'reasonPath'] as const)
    if (v[k] !== undefined && v[k] !== '' && (typeof v[k] !== 'string' || !PATH.test(v[k] as string)))
      return `${v[k]} is not a field of a JSON answer (use dots: data.id)`;
  if (v.okPath) {
    const o = v.okValues;
    if (
      !Array.isArray(o) ||
      !o.length ||
      o.length > 10 ||
      o.some((x) => typeof x !== 'string' || x.length > 60)
    )
      return 'Give 1 to 10 values that mean the lead was taken';
  }
  return null;
}

function pick(body: unknown, path: string | undefined): string | null {
  if (!path) return null;
  let at: unknown = body;
  for (const p of path.split('.')) {
    if (!isObj(at) && !Array.isArray(at)) return null;
    at = (at as Record<string, unknown>)[p];
  }
  return at == null || typeof at === 'object' ? null : String(at);
}

export type AnswerReading =
  | { taken: true; externalId: string | null }
  /** The advertiser answered and does not want it: sending again does not help */
  | { taken: false; final: true; reason: string }
  /** The advertiser could not take it now: worth sending again */
  | { taken: false; final: false; reason: string };

export function readAnswer(code: number, body: string, rule: AnswerRule): AnswerReading {
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {
    /* not JSON */
  }
  const reason = (fallback: string) => (pick(json, rule.reasonPath) ?? fallback).slice(0, 300);
  if (code >= 500 || code === 408 || code === 425 || code === 429)
    return { taken: false, final: false, reason: reason(`HTTP ${code}`) };
  if (code < 200 || code >= 300) return { taken: false, final: true, reason: reason(`HTTP ${code}`) };
  if (rule.okPath) {
    const v = pick(json, rule.okPath);
    if (v == null || !(rule.okValues ?? []).includes(v))
      return { taken: false, final: true, reason: reason(`${rule.okPath} is ${v ?? 'missing'}`) };
  }
  return { taken: true, externalId: pick(json, rule.idPath)?.slice(0, 120) ?? null };
}

// ─── Calling hours (LEAD-4) ──────────────────────────────────────────

export const SCHEDULE_MODES = ['always', 'business', 'custom'] as const;
export type ScheduleMode = (typeof SCHEDULE_MODES)[number];
export const SCHEDULE_LABELS: Record<ScheduleMode, string> = {
  always: 'At any time',
  business: 'Business hours (Monday to Friday, 9:00 to 18:00)',
  custom: 'These hours',
};

/** Days are 1 (Monday) to 7 (Sunday); times "HH:MM" in the schedule's time zone, `to` not included */
export interface ScheduleWindow {
  days: number[];
  from: string;
  to: string;
}
export interface LeadSchedule {
  mode: ScheduleMode;
  timeZone: string;
  windows: ScheduleWindow[];
}
export const DEFAULT_SCHEDULE: LeadSchedule = { mode: 'always', timeZone: 'UTC', windows: [] };
const BUSINESS: ScheduleWindow[] = [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }];
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutes = (t: string) => {
  if (t === '24:00') return 1440;
  const m = HHMM.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
};

export function scheduleProblem(v: unknown): string | null {
  if (!isObj(v) || !(SCHEDULE_MODES as readonly unknown[]).includes(v.mode))
    return 'Say when leads may be sent';
  if (typeof v.timeZone !== 'string' || !isTimeZone(v.timeZone)) return 'Choose the time zone of the hours';
  if (v.mode !== 'custom') return null;
  const w = v.windows;
  if (!Array.isArray(w) || !w.length || w.length > 21) return 'Give 1 to 21 times of the week';
  for (const x of w) {
    if (
      !isObj(x) ||
      !Array.isArray(x.days) ||
      !x.days.length ||
      x.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)
    )
      return 'Each time has its days, Monday to Sunday';
    const a = minutes(String(x.from));
    const b = minutes(String(x.to));
    if (a < 0 || b < 0 || a >= b) return 'Each time starts before it ends (HH:MM, up to 24:00)';
  }
  return null;
}

const windowsOf = (s: LeadSchedule) => (s.mode === 'business' ? BUSINESS : s.windows);

/** The first moment at or after `at` when leads may be sent */
export function nextOpen(s: LeadSchedule, at: Date): Date {
  if (s.mode === 'always') return at;
  const local = zonedNow(at, s.timeZone);
  const offset = local.getTime() - at.getTime();
  const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  for (let d = 0; d <= 7; d++) {
    const dayStart = midnight + d * 86_400_000;
    const weekday = ((new Date(dayStart).getUTCDay() + 6) % 7) + 1;
    const starts = windowsOf(s)
      .filter((w) => w.days.includes(weekday))
      .map((w) => ({ from: minutes(w.from), to: minutes(w.to) }))
      .sort((a, b) => a.from - b.from);
    for (const w of starts) {
      if (d === 0 && nowMin >= w.from && nowMin < w.to) return at;
      if (d > 0 || w.from > nowMin) {
        const guess = new Date(dayStart + w.from * 60_000 - offset);
        // The offset may change on the way (summer time): use the one at that moment
        const off2 = zonedNow(guess, s.timeZone).getTime() - guess.getTime();
        return new Date(dayStart + w.from * 60_000 - off2);
      }
    }
  }
  return at; // no window at all: never happens once checked
}

export const isOpen = (s: LeadSchedule, at: Date) => nextOpen(s, at).getTime() === at.getTime();

// ─── Retries ─────────────────────────────────────────────────────────

/** Tries in all (the first one included), and minutes to wait before each retry */
export interface LeadRetries {
  attempts: number;
  minutes: number[];
}
export const DEFAULT_RETRIES: LeadRetries = { attempts: 6, minutes: [1, 5, 30, 120, 360] };

export function retriesProblem(v: unknown): string | null {
  if (!isObj(v) || !Number.isInteger(v.attempts) || (v.attempts as number) < 1 || (v.attempts as number) > 20)
    return 'Try 1 to 20 times';
  const m = v.minutes;
  if (!Array.isArray(m) || m.length > 19 || m.some((x) => !Number.isInteger(x) || x < 1 || x > 10080))
    return 'Each wait is 1 minute to 7 days';
  if (m.length < (v.attempts as number) - 1) return 'Give a wait before each retry';
  return null;
}

/** Minutes to wait after the `tried`-th try, or null when there are no tries left */
export function retryWait(r: LeadRetries, tried: number): number | null {
  if (tried >= r.attempts) return null;
  return r.minutes[tried - 1] ?? r.minutes[r.minutes.length - 1] ?? 60;
}

// ─── Status updates from the advertiser ──────────────────────────────

/** What the advertiser calls a status, and which of the brand's statuses it is */
export interface StatusMapRow {
  theirs: string;
  ours: string;
}

export function statusMapProblem(list: unknown, statuses: readonly LeadStatus[]): string | null {
  if (!Array.isArray(list)) return 'The status list must be a list';
  if (list.length > 60) return 'At most 60 statuses';
  const keys = new Set(statuses.map((s) => s.key));
  const seen = new Set<string>();
  for (const r of list) {
    if (!isObj(r) || typeof r.theirs !== 'string' || !r.theirs.trim() || r.theirs.length > 60)
      return 'Each row has the advertiser’s status';
    const t = r.theirs.trim().toLowerCase();
    if (seen.has(t)) return `${r.theirs} is there twice`;
    seen.add(t);
    if (typeof r.ours !== 'string' || !keys.has(r.ours)) return `${r.theirs}: choose one of your statuses`;
  }
  return null;
}

/** Our status for theirs: the map first, else one of ours with that key */
export function mapStatus(
  theirs: string,
  map: readonly StatusMapRow[],
  statuses: readonly LeadStatus[],
): string | null {
  const t = theirs.trim().toLowerCase();
  const row = map.find((r) => r.theirs.trim().toLowerCase() === t);
  if (row) return row.ours;
  return statuses.find((s) => s.key === t)?.key ?? null;
}

export const statusLabel = (
  statuses: readonly LeadStatus[],
  key: string | null | undefined,
  language = 'en',
) => {
  const s = statuses.find((x) => x.key === key);
  return s ? textIn(s.label, language) : (key ?? '');
};

// ─── What partners see of their own leads ────────────────────────────

/** "jo•••@g•••.com" */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return '';
  const [user = '', domain = ''] = email.split('@');
  const dot = domain.lastIndexOf('.');
  const name = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${user.slice(0, 2)}•••@${name.slice(0, 1)}•••${tld}`;
}

/** "+44•••••••23" */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  return `+${phone.slice(0, 2)}${'•'.repeat(Math.max(0, phone.length - 4))}${phone.slice(-2)}`;
}

/** The state of a lead here, apart from the advertiser's status */
export const LEAD_STATES = [
  'REFUSED',
  'WAITING',
  'QUEUED',
  'SENDING',
  'SENT',
  'REJECTED',
  'FAILED',
  'UNCLEAR',
  'UNPLACED',
] as const;
export type LeadStateKey = (typeof LEAD_STATES)[number];
export const LEAD_STATE_LABELS: Record<LeadStateKey, string> = {
  REFUSED: msg('Refused'),
  WAITING: msg('Kept, not forwarded'),
  QUEUED: msg('Waiting to be sent'),
  SENDING: msg('Being sent'),
  SENT: msg('Sent to the advertiser'),
  REJECTED: msg('Turned down by the advertiser'),
  FAILED: msg('Could not be sent'),
  UNCLEAR: msg('Being checked'),
  UNPLACED: msg('No advertiser took it'),
};
