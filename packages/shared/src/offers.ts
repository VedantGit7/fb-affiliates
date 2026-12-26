/**
 * Network mode rules (SPEC NET-1, NET-2, NET-4, NET-5), shared by the tracker, the engine and the
 * back office. No database here.
 *
 *   advertiserStatuses / advertiserFields   the brand's lists, as staff keep them (examples only)
 *   checkFieldValues        an advertiser's own field values against the brand's fields
 *   linkPatternProblem      what is wrong with an offer's link pattern, if anything
 *   offerLink               the address a visitor is sent to: the landing page in their language,
 *                           with the macros filled in (each value URL-encoded)
 *   payoutCents             a goal's amount for a sale (fixed, or a percentage of the net amount)
 *   marginCents             advertiser − partner − overrides, each less what refunds took back
 *   matchGoal               the goal an advertiser's event reaches
 *   capReached              which cap, if any, a new result would go over
 *   needsAccess             whether a partner must be let in before promoting an offer (NET-3)
 *   checkAnswers            a partner's answers to an offer's questions
 *   readAdvertiserSees      what advertisers see of each result in their portal (NET-1)
 *   nextInvoiceSeq          the next advertiser invoice number of a year, without gaps (NET-6)
 */
// ─── The brand's lists ─────────────────────────────────────────────

export interface AdvertiserStatus {
  key: string;
  label: string;
  /** Its advertisers' results are paid and charged; other statuses record results as over cap */
  active: boolean;
}

/** Examples only: staff rename, add and remove them (Network → Settings) */
export const DEFAULT_ADVERTISER_STATUSES: AdvertiserStatus[] = [
  { key: 'active', label: 'Active', active: true },
  { key: 'paused', label: 'Paused', active: false },
  { key: 'closed', label: 'Closed', active: false },
];

export const FIELD_TYPES = ['text', 'number', 'date', 'select'] as const;
export interface AdvertiserField {
  key: string;
  label: string;
  type: (typeof FIELD_TYPES)[number];
  options?: string[];
  required: boolean;
}

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const label = (v: unknown) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 60;

/** What is wrong with a list of statuses, or null */
export function statusesProblem(list: unknown): string | null {
  if (!Array.isArray(list) || !list.length) return 'Keep at least one status';
  if (list.length > 20) return 'At most 20 statuses';
  for (const s of list) {
    if (!isObj(s) || Object.keys(s).some((k) => !['key', 'label', 'active'].includes(k)))
      return 'A status is a key, a name and active';
    if (typeof s.key !== 'string' || !KEY.test(s.key)) return 'A key is lower-case letters, digits and _';
    if (!label(s.label)) return 'Give every status a name (at most 60 characters)';
    if (typeof s.active !== 'boolean') return 'Say whether each status may send results';
  }
  if (new Set(list.map((s) => s.key)).size !== list.length) return 'Two statuses have the same key';
  if (!list.some((s) => s.active)) return 'At least one status must let advertisers send results';
  return null;
}

/** What is wrong with a list of advertiser fields, or null */
export function fieldsProblem(list: unknown): string | null {
  if (!Array.isArray(list)) return 'The fields are a list';
  if (list.length > 30) return 'At most 30 fields';
  for (const f of list) {
    if (!isObj(f) || Object.keys(f).some((k) => !['key', 'label', 'type', 'options', 'required'].includes(k)))
      return 'A field is a key, a name, a type, its choices and whether it is required';
    if (typeof f.key !== 'string' || !KEY.test(f.key)) return 'A key is lower-case letters, digits and _';
    if (!label(f.label)) return 'Give every field a name (at most 60 characters)';
    if (!(FIELD_TYPES as readonly unknown[]).includes(f.type))
      return `A field type is one of ${FIELD_TYPES.join(', ')}`;
    if (typeof f.required !== 'boolean') return 'Say whether each field is required';
    if (f.options !== undefined) {
      if (!Array.isArray(f.options) || f.options.length > 30 || f.options.some((o) => !label(o)))
        return 'Choices are up to 30 names';
    }
    if (f.type === 'select' && !(Array.isArray(f.options) && f.options.length))
      return 'A list needs its choices';
  }
  if (new Set(list.map((f) => f.key)).size !== list.length) return 'Two fields have the same key';
  return null;
}

const tidyStatus = (s: AdvertiserStatus): AdvertiserStatus => ({
  key: s.key,
  label: s.label.trim(),
  active: s.active,
});
const tidyField = (f: AdvertiserField): AdvertiserField => ({
  key: f.key,
  label: f.label.trim(),
  type: f.type,
  ...(f.type === 'select' && { options: (f.options ?? []).map((o) => o.trim()) }),
  required: f.required,
});

/** The stored lists, or the examples when staff have not set them */
export function readStatuses(raw: unknown): AdvertiserStatus[] {
  return statusesProblem(raw) ? DEFAULT_ADVERTISER_STATUSES : (raw as AdvertiserStatus[]).map(tidyStatus);
}
export function readFields(raw: unknown): AdvertiserField[] {
  return fieldsProblem(raw) ? [] : (raw as AdvertiserField[]).map(tidyField);
}

/** An advertiser's field values: only the brand's fields, typed, the required ones present. */
export function checkFieldValues(
  fields: AdvertiserField[],
  values: Record<string, unknown>,
): { ok: true; values: Record<string, string | number> } | { ok: false; error: string } {
  const out: Record<string, string | number> = {};
  for (const f of fields) {
    const v = values[f.key];
    const empty = v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    if (empty) {
      if (f.required) return { ok: false, error: `${f.label} is required` };
      continue;
    }
    if (f.type === 'number') {
      const n = typeof v === 'number' ? v : Number(String(v).trim());
      if (!Number.isFinite(n)) return { ok: false, error: `${f.label} is a number` };
      out[f.key] = n;
    } else if (f.type === 'date') {
      const s = String(v).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)))
        return { ok: false, error: `${f.label} is a date (YYYY-MM-DD)` };
      out[f.key] = s;
    } else if (f.type === 'select') {
      const s = String(v).trim();
      if (!f.options?.includes(s))
        return { ok: false, error: `${f.label} is one of: ${f.options?.join(', ')}` };
      out[f.key] = s;
    } else {
      const s = String(v).trim();
      if (s.length > 500) return { ok: false, error: `${f.label} is at most 500 characters` };
      out[f.key] = s;
    }
  }
  return { ok: true, values: out };
}

/** Whose IDs an advertiser's traders are: its own namespace, never the brand's */
export const advertiserTraderPlatform = (advertiserId: string) =>
  `adv_${advertiserId.toLowerCase()}`.slice(0, 32);

// ─── Links ─────────────────────────────────────────────────────────

/** What a link pattern may use. {landing} is the landing page for the visitor's language. */
export const LINK_MACROS = [
  'landing',
  'click_id',
  'partner_id',
  'offer_id',
  'sub1',
  'sub2',
  'sub3',
  'sub4',
  'sub5',
  'country',
  'lang',
] as const;
export type LinkMacro = (typeof LINK_MACROS)[number];

/** Why a pattern cannot be used, or null. It must make an https address (or start with {landing}). */
export function linkPatternProblem(pattern: string): string | null {
  const p = pattern.trim();
  if (!p) return 'Give the link pattern';
  if (p.length > 2000) return 'The pattern is at most 2000 characters';
  for (const m of p.matchAll(/\{([^}]*)\}/g))
    if (!(LINK_MACROS as readonly string[]).includes(m[1] as string))
      return `{${m[1]}} is not a macro; use ${LINK_MACROS.map((x) => `{${x}}`).join(', ')}`;
  if (/[{}]/.test(p.replace(/\{[a-z0-9_]+\}/g, ''))) return 'A brace is not closed';
  if (!p.startsWith('{landing}') && !p.startsWith('https://'))
    return 'The pattern starts with {landing} or https://';
  if (p.startsWith('{landing}') && /^\{landing\}[^?&#/]/.test(p)) return 'After {landing} comes ?, &, / or #';
  return null;
}

/** A landing page address staff can enter: https only */
export function landingProblem(url: string): string | null {
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'https:') return 'A landing page starts with https://';
    if (u.username || u.password) return 'A landing page cannot hold a user name or password';
    return null;
  } catch {
    return 'This is not a web address';
  }
}

/** The landing page for a visitor: their first language that has one, else "default", else any. */
export function pickLanding(
  pages: readonly { language: string; url: string }[],
  acceptLanguage: string | null | undefined,
): { language: string; url: string } | null {
  if (!pages.length) return null;
  const wanted = (acceptLanguage ?? '')
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';');
      const q = params.find((x) => x.trim().startsWith('q='));
      return { lang: (tag ?? '').toLowerCase().slice(0, 2), q: q ? Number(q.trim().slice(2)) || 0 : 1 };
    })
    .filter((x) => /^[a-z]{2}$/.test(x.lang) && x.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const w of wanted) {
    const hit = pages.find((p) => p.language === w.lang);
    if (hit) return hit;
  }
  return pages.find((p) => p.language === 'default') ?? pages[0] ?? null;
}

/**
 * The visitor's address: the pattern with its macros filled. {landing} goes in as it is (staff
 * entered it); every other value is URL-encoded, and a missing one is empty.
 */
export function offerLink(
  pattern: string,
  landing: string,
  values: Partial<Record<Exclude<LinkMacro, 'landing'>, string | null | undefined>>,
): string {
  const filled = pattern.trim().replace(/\{([a-z0-9_]+)\}/g, (_, name: string) => {
    if (name === 'landing') return landing;
    const v = values[name as Exclude<LinkMacro, 'landing'>];
    return v == null ? '' : encodeURIComponent(v);
  });
  // {landing} already holds a "?": a pattern's "?" after it becomes "&"
  return filled.replace(/^([^?#]*\?[^#]*)\?/, '$1&');
}

export function countryAllowed(countries: readonly string[], country: string | null | undefined): boolean {
  if (!countries.length) return true;
  return !!country && countries.includes(country.toUpperCase());
}

// ─── Money ─────────────────────────────────────────────────────────

export type PayoutKind = 'FIXED' | 'PERCENT';

/**
 * A goal's amount in base-currency cents: a fixed amount (value in currency units, e.g. 25 = 25.00)
 * or a percentage of the sale's net amount. A percentage of nothing is nothing.
 */
export function payoutCents(type: PayoutKind, value: number, netCents: number | null | undefined): number {
  if (!(value > 0)) return 0;
  if (type === 'FIXED') return Math.round(value * 100);
  if (netCents == null || netCents <= 0) return 0;
  return Math.round((netCents * value) / 100);
}

export interface ConversionMoney {
  advertiserCents: number;
  advertiserReversedCents: number;
  partnerCents: number;
  partnerReversedCents: number;
  overrideCents: number;
  overrideReversedCents: number;
}

/** What the network keeps: advertiser − partner − overrides, each after refunds (NET-4) */
export function marginCents(m: ConversionMoney): number {
  return (
    m.advertiserCents -
    m.advertiserReversedCents -
    (m.partnerCents - m.partnerReversedCents) -
    (m.overrideCents - m.overrideReversedCents)
  );
}

/** The share of the advertiser's amount a refund takes back: the same share as of the sale. */
export function refundedShare(amountCents: number, refundedNet: number, saleNet: number | null): number {
  if (amountCents <= 0) return 0;
  if (!saleNet || saleNet <= 0) return refundedNet > 0 ? amountCents : 0;
  return Math.min(amountCents, Math.round((amountCents * Math.max(0, refundedNet)) / saleNet));
}

// ─── Goals ─────────────────────────────────────────────────────────

/** Event types that carry an amount, so a percentage payout can be worked out on them */
export const AMOUNT_EVENTS = ['PURCHASE', 'RESET', 'TRADER_PAYOUT'] as const;
/** Results a goal can pay for */
export const GOAL_EVENTS = [
  'SIGNUP',
  'PURCHASE',
  'RESET',
  'CHALLENGE_PASSED',
  'FUNDED',
  'TRADER_PAYOUT',
] as const;

export interface GoalRow {
  id: string;
  key: string;
  eventType: string;
  firstOnly: boolean;
  isActive: boolean;
  sortOrder: number;
}

/**
 * The goal an event reaches: the one the advertiser names, else the first active goal of the
 * event's type. A first-only goal is reached once per trader (`reached` holds the goals already
 * paid for this trader).
 */
export function matchGoal<G extends GoalRow>(
  goals: readonly G[],
  ev: { type: string; goalKey?: string | null },
  reached: ReadonlySet<string>,
): { goal: G } | { goal: null; reason: string } {
  const active = [...goals].filter((g) => g.isActive).sort((a, b) => a.sortOrder - b.sortOrder);
  let goal: G | undefined;
  if (ev.goalKey) {
    goal = active.find((g) => g.key === ev.goalKey);
    if (!goal) return { goal: null, reason: `the offer has no active goal "${ev.goalKey}"` };
    if (goal.eventType !== ev.type)
      return { goal: null, reason: `goal "${goal.key}" is reached by ${goal.eventType}, not ${ev.type}` };
  } else {
    goal = active.find((g) => g.eventType === ev.type && !(g.firstOnly && reached.has(g.id)));
    if (!goal) return { goal: null, reason: `no goal of the offer pays for ${ev.type}` };
  }
  if (goal.firstOnly && reached.has(goal.id))
    return { goal: null, reason: `goal "${goal.key}" was already reached by this trader` };
  return { goal };
}

export interface Caps {
  dailyCap: number | null;
  monthlyCap: number | null;
  monthlyBudgetCents: number | null;
}
export interface CapUse {
  today: number;
  month: number;
  monthAdvertiserCents: number;
}

/** The cap a new result (worth `advertiserCents`) would go over, or null */
export function capReached(caps: Caps, used: CapUse, advertiserCents: number): string | null {
  if (caps.dailyCap != null && used.today + 1 > caps.dailyCap) return `the daily cap of ${caps.dailyCap}`;
  if (caps.monthlyCap != null && used.month + 1 > caps.monthlyCap)
    return `the monthly cap of ${caps.monthlyCap}`;
  if (
    caps.monthlyBudgetCents != null &&
    used.monthAdvertiserCents + advertiserCents > caps.monthlyBudgetCents
  )
    return `the monthly budget of ${(caps.monthlyBudgetCents / 100).toFixed(2)}`;
  return null;
}

/** For the tracker: is a cap already full (a new visitor's result could not be paid)? */
export function capFull(caps: Caps, used: CapUse): boolean {
  return (
    (caps.dailyCap != null && used.today >= caps.dailyCap) ||
    (caps.monthlyCap != null && used.month >= caps.monthlyCap) ||
    (caps.monthlyBudgetCents != null && used.monthAdvertiserCents >= caps.monthlyBudgetCents)
  );
}

// ─── The marketplace (NET-3) ──────────────────────────────────────────

/** Marks a text partners read, so the portal translates it (the same as msg in @fb/i18n) */
const msg = <T extends string>(text: T): T => text;

/** A text in each portal language ({ en, es }); a language staff left empty falls back to English */
export type Texts = Record<string, string>;

export function textIn(texts: unknown, language: string): string {
  if (!texts || typeof texts !== 'object') return '';
  const t = texts as Record<string, unknown>;
  const own = typeof t[language] === 'string' ? (t[language] as string).trim() : '';
  if (own) return own;
  return typeof t.en === 'string' ? t.en.trim() : '';
}

const textsOk = (v: unknown, max: number) =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.entries(v as Record<string, unknown>).every(
    ([k, s]) => /^[a-z]{2}$/.test(k) && typeof s === 'string' && s.length <= max,
  );

/** What partners read about an offer, per language: its title, description and terms */
export interface PortalTexts {
  title: Texts;
  description: Texts;
  terms: Texts;
}

export function readPortalTexts(raw: unknown): PortalTexts {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pick = (k: string, max: number) => (textsOk(o[k], max) ? (o[k] as Texts) : {});
  return { title: pick('title', 120), description: pick('description', 4000), terms: pick('terms', 8000) };
}

export function portalTextsProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'Texts must be an object';
  const o = raw as Record<string, unknown>;
  for (const [k, max] of [
    ['title', 120],
    ['description', 4000],
    ['terms', 8000],
  ] as const)
    if (o[k] !== undefined && !textsOk(o[k], max))
      return `The ${k} must be a text per language, at most ${max} characters`;
  return null;
}

/** What an offer's card shows partners, as staff choose (all shown at first) */
export const OFFER_SHOWS = ['payouts', 'countries', 'caps', 'category', 'landing'] as const;
export type OfferShow = (typeof OFFER_SHOWS)[number];
export const OFFER_SHOW_LABELS: Record<OfferShow, string> = {
  payouts: 'What each goal pays the partner',
  countries: 'The countries it takes',
  caps: 'Its caps a day and a month',
  category: 'Its category',
  landing: 'Its landing page address',
};

export function readShows(raw: unknown): Record<OfferShow, boolean> {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(OFFER_SHOWS.map((k) => [k, o[k] !== false])) as Record<OfferShow, boolean>;
}

/** A question an offer asks partners who apply */
export const QUESTION_TYPES = ['text', 'yes_no', 'select'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export interface OfferQuestion {
  key: string;
  label: Texts;
  type: QuestionType;
  options?: Texts[];
  required: boolean;
}

export function questionsProblem(list: unknown): string | null {
  if (!Array.isArray(list)) return 'Questions must be a list';
  if (list.length > 20) return 'At most 20 questions';
  const keys = new Set<string>();
  for (const q of list as OfferQuestion[]) {
    if (!q || typeof q !== 'object') return 'Each question must be an object';
    if (typeof q.key !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(q.key))
      return 'A question key is lower-case letters, digits and _';
    if (keys.has(q.key)) return `The question key ${q.key} is used twice`;
    keys.add(q.key);
    if (!textsOk(q.label, 300) || !textIn(q.label, 'en')) return `Question ${q.key} needs an English text`;
    if (!QUESTION_TYPES.includes(q.type)) return `Question ${q.key} has an unknown type`;
    if (q.type === 'select') {
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 30)
        return `Question ${q.key} needs 2 to 30 choices`;
      if (!q.options.every((o) => textsOk(o, 120) && textIn(o, 'en')))
        return `Each choice of question ${q.key} needs an English text`;
    }
    if (typeof q.required !== 'boolean') return `Say whether question ${q.key} must be answered`;
  }
  return null;
}

export function readQuestions(raw: unknown): OfferQuestion[] {
  return questionsProblem(raw) ? [] : (raw as OfferQuestion[]);
}

/**
 * A partner's answers, checked against the questions: only known keys, the required ones there.
 * A select is answered with the choice's number (0, 1, …), a yes/no with true or false.
 */
export function checkAnswers(
  questions: readonly OfferQuestion[],
  answers: unknown,
):
  | { ok: true; answers: Record<string, string | boolean | number> }
  | { ok: false; key: string; error: string } {
  const a = (answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {}) as Record<
    string,
    unknown
  >;
  const out: Record<string, string | boolean | number> = {};
  for (const q of questions) {
    const v = a[q.key];
    const empty = v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    if (empty) {
      if (q.required) return { ok: false, key: q.key, error: msg('This question must be answered') };
      continue;
    }
    if (q.type === 'text') {
      if (typeof v !== 'string' || v.length > 2000)
        return { ok: false, key: q.key, error: msg('Write at most 2000 characters') };
      out[q.key] = v.trim();
    } else if (q.type === 'yes_no') {
      if (typeof v !== 'boolean') return { ok: false, key: q.key, error: msg('Answer yes or no') };
      out[q.key] = v;
    } else {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= (q.options?.length ?? 0))
        return { ok: false, key: q.key, error: msg('Choose one of the choices') };
      out[q.key] = v;
    }
  }
  return { ok: true, answers: out };
}

/** An answer as staff read it (in English) */
export function answerText(q: OfferQuestion, v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (q.type === 'yes_no') return v === true ? 'Yes' : 'No';
  if (q.type === 'select') return textIn(q.options?.[Number(v)], 'en') || String(v);
  return String(v);
}

/** How partners join an offer */
export type OfferJoining = 'OPEN' | 'AUTO' | 'REVIEW';
export const JOINING_LABELS: Record<OfferJoining, string> = {
  OPEN: 'Every partner may promote it, no request',
  AUTO: 'Partners ask and are let in at once',
  REVIEW: 'Partners ask and staff decide',
};

/** Whether a partner needs to be let in before promoting the offer (private, or joined by asking) */
export function needsAccess(offer: { visibility: 'PUBLIC' | 'PRIVATE'; joining: OfferJoining }): boolean {
  return offer.visibility === 'PRIVATE' || offer.joining !== 'OPEN';
}

// ─── Advertiser accounts (NET-1, NET-6) ──────────────────────────────

/** What advertisers see of each result in their own portal, as staff choose */
export interface AdvertiserSees {
  /** Which partner brought it: nothing, the partner's code, or their name */
  partner: 'none' | 'code' | 'name';
  /** The trader's country */
  country: boolean;
  /** Results not charged (over a cap, refused) and why */
  refused: boolean;
  /** The offers' caps and how much of them is used */
  caps: boolean;
  /** The trader's id on the advertiser's own side */
  trader: boolean;
}
export const DEFAULT_ADVERTISER_SEES: AdvertiserSees = {
  partner: 'code',
  country: true,
  refused: true,
  caps: true,
  trader: true,
};

export function readAdvertiserSees(raw: unknown): AdvertiserSees {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const flag = (k: keyof AdvertiserSees) =>
    typeof o[k] === 'boolean' ? (o[k] as boolean) : (DEFAULT_ADVERTISER_SEES[k] as boolean);
  return {
    partner: o.partner === 'none' || o.partner === 'name' || o.partner === 'code' ? o.partner : 'code',
    country: flag('country'),
    refused: flag('refused'),
    caps: flag('caps'),
    trader: flag('trader'),
  };
}

/** The brand's advertiser invoices: number prefix, first number of a year, payment terms and texts */
export interface AdvertiserInvoiceSettings {
  prefix: string;
  startAt: number;
  termsDays: number;
  notes: string;
  footer: string;
}
export const DEFAULT_ADVERTISER_INVOICE_SETTINGS: AdvertiserInvoiceSettings = {
  prefix: 'ADV',
  startAt: 1,
  termsDays: 14,
  notes: 'For results your offers received in the period, as reported through the Events API.',
  footer: '',
};

export function readAdvertiserInvoiceSettings(raw: unknown): AdvertiserInvoiceSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_ADVERTISER_INVOICE_SETTINGS;
  const int = (v: unknown, min: number, max: number, def: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : def;
  return {
    prefix: typeof o.prefix === 'string' && /^[A-Za-z0-9-]{1,12}$/.test(o.prefix) ? o.prefix : d.prefix,
    startAt: int(o.startAt, 1, 999_999, d.startAt),
    termsDays: int(o.termsDays, 0, 365, d.termsDays),
    notes: typeof o.notes === 'string' ? o.notes.slice(0, 2000) : d.notes,
    footer: typeof o.footer === 'string' ? o.footer.slice(0, 2000) : d.footer,
  };
}

/** "ADV-2026-0001": the prefix, the year and a number counted per year without gaps */
export function advertiserInvoiceNumber(prefix: string, year: number, seq: number): string {
  return `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
}

/** The next number of a year: one after the highest given, and never below the first number */
export function nextInvoiceSeq(
  prefix: string,
  year: number,
  numbers: readonly string[],
  startAt: number,
): number {
  const head = `${prefix}-${year}-`;
  let max = 0;
  for (const n of numbers)
    if (n.startsWith(head)) {
      const v = Number(n.slice(head.length));
      if (Number.isInteger(v) && v > max) max = v;
    }
  return Math.max(max + 1, startAt);
}

/** What is still open on an advertiser invoice */
export const invoiceOpenCents = (inv: { totalCents: number; paidCents: number; status: string }) =>
  inv.status === 'VOID' ? 0 : Math.max(0, inv.totalCents - inv.paidCents);
