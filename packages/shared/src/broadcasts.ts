/**
 * News and offers sent to many partners at once (SPEC COMM-2): who gets them (the segment) and
 * what they say, per language. Pure checks shared by the screens, the API and the worker; finding
 * the partners and sending is in @fb/mail (broadcasts.ts).
 */
import { countryName, isCountry } from './countries';
import { EMAIL_LANGUAGES, isEmailLanguage } from './notifications';

// ─── Who gets it ─────────────────────────────────────────────────────

/** Rejected and closed partners never get news: they have left the program. */
export const SEGMENT_STATUSES = ['ACTIVE', 'PENDING', 'SUSPENDED'] as const;
export type SegmentStatus = (typeof SEGMENT_STATUSES)[number];

/** What a partner's results can be compared on, from the report totals. */
export const SEGMENT_MEASURES = {
  clicks: { label: 'Clicks', money: false },
  signups: { label: 'Sign-ups', money: false },
  sales: { label: 'Sales (number)', money: false },
  netSalesCents: { label: 'Net sales', money: true },
  commissionCents: { label: 'Commission', money: true },
} as const;
export type SegmentMeasure = keyof typeof SEGMENT_MEASURES;
export const SEGMENT_MEASURE_KEYS = Object.keys(SEGMENT_MEASURES) as SegmentMeasure[];

/** The last N days up to today (UTC); 0: since the beginning */
export const SEGMENT_DAYS = [7, 30, 90, 365, 0] as const;
export const SEGMENT_OPS = { gte: 'at least', lte: 'at most' } as const;

export interface SegmentRule {
  measure: SegmentMeasure;
  days: number;
  op: keyof typeof SEGMENT_OPS;
  /** Cents for money */
  value: number;
}

/** Empty lists mean "any". Within a list any match counts; the lists and rules must all match. */
export interface Segment {
  statuses: SegmentStatus[];
  /** Partner group IDs, or "none" */
  groupIds: string[];
  tags: string[];
  countries: string[];
  /** Affiliate managers' user IDs, or "none" */
  managerIds: string[];
  rules: SegmentRule[];
}

export const EVERY_ACTIVE_PARTNER: Segment = {
  statuses: ['ACTIVE'],
  groupIds: [],
  tags: [],
  countries: [],
  managerIds: [],
  rules: [],
};

const MAX_LIST = 100;
export const MAX_RULES = 5;

const strings = (v: unknown, ok: (s: string) => boolean): string[] | null => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_LIST) return null;
  if (!v.every((s): s is string => typeof s === 'string' && ok(s))) return null;
  return [...new Set(v)];
};
const isId = (s: string) => /^[A-Za-z0-9_-]{1,40}$/.test(s);

/** A segment from outside (a form, the database), or why it is not one. */
export function parseSegment(input: unknown): { segment: Segment } | { error: string } {
  const s = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<
    string,
    unknown
  >;
  const statuses = strings(s.statuses, (x) => (SEGMENT_STATUSES as readonly string[]).includes(x));
  if (!statuses) return { error: 'Choose from active, pending and suspended partners' };
  if (!statuses.length) return { error: 'Choose at least one partner status' };
  const groupIds = strings(s.groupIds, isId);
  if (!groupIds) return { error: 'One of the groups is not valid' };
  const tags = strings(s.tags, (t) => t.length > 0 && t.length <= 64);
  if (!tags) return { error: 'One of the tags is not valid' };
  const countries = strings(s.countries, isCountry);
  if (!countries) return { error: 'One of the countries is not valid' };
  const managerIds = strings(s.managerIds, isId);
  if (!managerIds) return { error: 'One of the managers is not valid' };
  const rules = s.rules === undefined ? [] : s.rules;
  if (!Array.isArray(rules) || rules.length > MAX_RULES)
    return { error: `At most ${MAX_RULES} conditions on results` };
  const out: SegmentRule[] = [];
  for (const r of rules as Partial<SegmentRule>[]) {
    if (
      !r ||
      typeof r !== 'object' ||
      !Object.hasOwn(SEGMENT_MEASURES, String(r.measure)) ||
      !Object.hasOwn(SEGMENT_OPS, String(r.op)) ||
      !(SEGMENT_DAYS as readonly number[]).includes(r.days as number)
    )
      return { error: 'One of the conditions on results is not complete' };
    if (!Number.isSafeInteger(r.value) || Math.abs(r.value as number) > 1e12)
      return { error: 'Enter a number in every condition on results' };
    out.push({ measure: r.measure, days: r.days, op: r.op, value: r.value } as SegmentRule);
  }
  return {
    segment: { statuses: statuses as SegmentStatus[], groupIds, tags, countries, managerIds, rules: out },
  };
}

const STATUS_WORD: Record<SegmentStatus, string> = {
  ACTIVE: 'active',
  PENDING: 'pending',
  SUSPENDED: 'suspended',
};
const either = (list: string[]) =>
  list.length < 2 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`;

/** The segment in words: "Active partners in Gold or VIP, from Spain, with net sales at least $500 …" */
export function describeSegment(
  s: Segment,
  names: { groups?: Record<string, string>; managers?: Record<string, string> } = {},
): string {
  const word = either(s.statuses.map((x) => STATUS_WORD[x]));
  const parts = [`${word.charAt(0).toUpperCase()}${word.slice(1)} partners`];
  const named = (ids: string[], of: Record<string, string> | undefined, none: string, gone: string) =>
    either(ids.map((id) => (id === 'none' ? none : (of?.[id] ?? gone))));
  if (s.groupIds.length) parts.push(`in ${named(s.groupIds, names.groups, 'no group', 'a deleted group')}`);
  if (s.tags.length) parts.push(`tagged ${either(s.tags)}`);
  if (s.countries.length) parts.push(`from ${either(s.countries.map((c) => countryName(c)))}`);
  if (s.managerIds.length)
    parts.push(`managed by ${named(s.managerIds, names.managers, 'nobody', 'a former manager')}`);
  for (const r of s.rules) {
    const m = SEGMENT_MEASURES[r.measure];
    const value = m.money
      ? `$${(r.value / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
      : r.value.toLocaleString('en-US');
    parts.push(
      `with ${m.label.toLowerCase()} ${SEGMENT_OPS[r.op]} ${value} ${r.days ? `in the last ${r.days} days` : 'in total'}`,
    );
  }
  return parts.join(', ');
}

// ─── What it says ────────────────────────────────────────────────────

export interface BroadcastText {
  subject: string;
  /** Plain text; a blank line starts a new paragraph */
  body: string;
  actionLabel?: string;
}
export type BroadcastContent = Partial<Record<string, BroadcastText>> & { en: BroadcastText };

/** What the text can use for each partner. */
export const BROADCAST_PLACEHOLDERS = ['firstName', 'name', 'referralCode'] as const;
export const BROADCAST_LIMITS = { subject: 150, body: 5000, actionLabel: 40, actionUrl: 500 } as const;

const unknownIn = (text: string) =>
  [...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)]
    .map((m) => m[1] as string)
    .find((k) => !(BROADCAST_PLACEHOLDERS as readonly string[]).includes(k));

/** The button's address: a page of the portal ("/affiliate/creatives") or an https address. */
export function broadcastLinkProblem(url: string): string | null {
  if (url.length > BROADCAST_LIMITS.actionUrl) return 'The button’s address is too long';
  if (/^\/affiliate(\/[A-Za-z0-9/_-]*)?(\?[A-Za-z0-9=&_.-]*)?$/.test(url)) return null;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && !u.username && !u.password) return null;
  } catch {
    // not an address
  }
  return 'The button’s address must start with https:// or be a portal page such as /affiliate/creatives';
}

/**
 * Texts from outside, cleaned, or why they cannot be used. `draft` lets texts be incomplete: a
 * draft can be saved at any time, only sending needs everything.
 */
export function parseBroadcastContent(
  input: unknown,
  actionUrl: string | null,
  draft = false,
): { content: BroadcastContent } | { error: string; locale?: string } {
  const raw = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<
    string,
    unknown
  >;
  const out: Record<string, BroadcastText> = {};
  for (const [locale, v] of Object.entries(raw)) {
    if (!isEmailLanguage(locale)) return { error: `Not a language emails can be written in: ${locale}` };
    const lang = EMAIL_LANGUAGES[locale];
    const t = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const text = (k: 'subject' | 'body' | 'actionLabel') =>
      typeof t[k] === 'string' ? (t[k] as string).replace(/\r\n/g, '\n').trim() : '';
    const subject = text('subject').replace(/\s+/g, ' ');
    const body = text('body');
    const actionLabel = text('actionLabel').replace(/\s+/g, ' ');
    if (!subject && !body && !actionLabel && locale !== 'en') continue;
    for (const [k, value] of Object.entries({ subject, body, actionLabel }))
      if (value.length > BROADCAST_LIMITS[k as 'subject' | 'body' | 'actionLabel'])
        return {
          error: `${lang}: at most ${BROADCAST_LIMITS[k as 'subject']} characters for the ${k === 'body' ? 'text' : k === 'subject' ? 'subject' : 'button'}`,
          locale,
        };
    const unknown = unknownIn(`${subject} ${body} ${actionLabel}`);
    if (unknown)
      return {
        error: `${lang}: there is no {${unknown}}. Use ${BROADCAST_PLACEHOLDERS.map((p) => `{${p}}`).join(', ')}.`,
        locale,
      };
    if (!draft) {
      if (!subject) return { error: `${lang}: write a subject`, locale };
      if (!body) return { error: `${lang}: write the message`, locale };
      if (actionUrl && !actionLabel) return { error: `${lang}: write the text on the button`, locale };
    }
    out[locale] = { subject, body, ...(actionLabel && { actionLabel }) };
  }
  if (!out.en) {
    if (!draft) return { error: 'Write the message in English: it goes to everyone without a translation' };
    out.en = { subject: '', body: '' };
  }
  return { content: out as BroadcastContent };
}

/** The text for a partner's language, else English. */
export function textFor(content: BroadcastContent, locale: string): { locale: string; text: BroadcastText } {
  const t = Object.hasOwn(content, locale) ? content[locale] : undefined;
  return t ? { locale, text: t } : { locale: 'en', text: content.en };
}
