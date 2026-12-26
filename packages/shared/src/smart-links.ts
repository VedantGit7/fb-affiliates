/**
 * Smart links (SPEC TRK-11): one link that sends each visitor to a landing page by their country,
 * device and language, and splits visitors between pages by weight (an A/B test). Pure code,
 * shared by the tracker (which routes) and the web app (which checks and describes the rules).
 *
 * How a visitor is routed:
 * - Rules are read in order; the first whose countries, devices and languages all match is used.
 *   An empty list matches everyone. A visitor whose country or language is not known matches only
 *   rules that do not ask for one.
 * - Within the rule, visitors are split between its pages by weight. The same visitor gets the
 *   same page each time, as long as the pages and weights stay the same.
 * - A page that is hidden, or no longer on an allowed site, is left out and the others share its
 *   visitors; a rule left with no page is passed over.
 * - When no rule matches, the visitor goes where the link would go without the smart link.
 */
import { LANGUAGES } from './marketing';

export const DEVICES = { desktop: 'Desktop', mobile: 'Phone', tablet: 'Tablet' } as const;
export type DeviceKey = keyof typeof DEVICES;
export const DEVICE_KEYS = Object.keys(DEVICES) as DeviceKey[];

export const MAX_SMART_RULES = 20;
export const MAX_SMART_PAGES = 10;
export const MAX_SMART_WEIGHT = 1000;

export interface SmartConditions {
  countries: readonly string[];
  devices: readonly string[];
  languages: readonly string[];
}
export interface SmartVisitor {
  country: string | null;
  device: string | null;
  language: string | null;
}
export interface SmartRule<T extends { weight: number }> extends SmartConditions {
  id: string;
  targets: readonly T[];
}

/** A rule without conditions matches every visitor. */
export const matchesEveryone = (r: SmartConditions) =>
  !r.countries.length && !r.devices.length && !r.languages.length;

export function ruleMatches(r: SmartConditions, v: SmartVisitor): boolean {
  const has = (list: readonly string[], value: string | null) =>
    !list.length || (value !== null && list.includes(value));
  return has(r.countries, v.country) && has(r.devices, v.device) && has(r.languages, v.language);
}

/** The item at `point` (0 ≤ point < 1) of the list laid out by weight; null when none has weight. */
export function pickWeighted<T extends { weight: number }>(items: readonly T[], point: number): T | null {
  const total = items.reduce((s, i) => s + Math.max(0, i.weight), 0);
  if (total <= 0) return null;
  let left = Math.min(Math.max(point, 0), 1 - Number.EPSILON) * total;
  for (const i of items) {
    if (i.weight <= 0) continue;
    left -= i.weight;
    if (left < 0) return i;
  }
  return items.filter((i) => i.weight > 0).at(-1) ?? null;
}

/**
 * The page for a visitor, or null when no rule gives one. `point` says where the visitor falls in
 * a rule's split (0–1): the same visitor must get the same number each time.
 */
export function routeVisitor<T extends { weight: number }>(
  rules: readonly SmartRule<T>[],
  visitor: SmartVisitor,
  point: (ruleId: string) => number,
  usable: (target: T) => boolean = () => true,
): { rule: SmartRule<T>; target: T } | null {
  for (const rule of rules) {
    if (!ruleMatches(rule, visitor)) continue;
    const target = pickWeighted(rule.targets.filter(usable), point(rule.id));
    if (target) return { rule, target };
  }
  return null;
}

/** Older or three-letter codes browsers still send for languages in our list. */
const LANGUAGE_ALIASES: Record<string, string> = {
  iw: 'he',
  in: 'id',
  nb: 'no',
  nn: 'no',
  fil: 'tl',
};

/** The visitor's first choice of language from an Accept-Language header ("de-AT,en;q=0.7" → "de"). */
export function preferredLanguage(header: string | null | undefined): string | null {
  if (!header) return null;
  let best: { code: string; q: number } | null = null;
  for (const part of header.slice(0, 1000).split(',')) {
    const [tag, ...params] = part.split(';').map((x) => x.trim());
    const primary = (tag ?? '').toLowerCase().split('-')[0] ?? '';
    const code = LANGUAGE_ALIASES[primary] ?? primary;
    if (!/^[a-z]{2}$/.test(code)) continue;
    const given = params.find((p) => /^q=/i.test(p))?.slice(2);
    const q = given === undefined ? 1 : Number(given);
    if (!(q > 0)) continue;
    if (!best || q > best.q) best = { code, q };
  }
  return best?.code ?? null;
}

/** What is wrong with a set of rules, in words, or null. */
export function smartRulesProblem(
  rules: readonly (SmartConditions & { targets: readonly { weight: number }[] })[],
): string | null {
  if (!rules.length) return 'Add at least one rule';
  if (rules.length > MAX_SMART_RULES) return `At most ${MAX_SMART_RULES} rules`;
  for (const [i, r] of rules.entries()) {
    const n = i + 1;
    if (!r.targets.length) return `Rule ${n} needs a page`;
    if (r.targets.length > MAX_SMART_PAGES) return `Rule ${n}: at most ${MAX_SMART_PAGES} pages`;
    if (r.targets.every((t) => t.weight <= 0)) return `Rule ${n}: give at least one page a share above 0`;
    if (matchesEveryone(r) && i < rules.length - 1)
      return `Rule ${n} matches everyone, so the rules after it would never be used. Move it to the end`;
  }
  return null;
}

/** "Germany, Austria · Phone · German", or "Everyone else" / "Everyone" for a rule without conditions. */
export function describeConditions(
  r: SmartConditions,
  countryName: (code: string) => string,
  first = false,
  /** Translates the words, where the reader's language is not English */
  tr: (text: string, values?: Record<string, string | number>) => string = (text, values = {}) =>
    text.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k])),
): string {
  if (matchesEveryone(r)) return first ? tr('Everyone') : tr('Everyone else');
  const some = (list: string[]) =>
    list.length > 4
      ? tr('{list} and {n} more', { list: list.slice(0, 3).join(', '), n: list.length - 3 })
      : list.join(', ');
  return [
    some(r.countries.map(countryName)),
    some(r.devices.map((d) => tr(DEVICES[d as DeviceKey] ?? d))),
    some(r.languages.map((l) => tr(LANGUAGES[l] ?? l))),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A page's share of its rule's visitors, 0–1. */
export function weightShare(weight: number, all: readonly { weight: number }[]): number {
  const total = all.reduce((s, t) => s + Math.max(0, t.weight), 0);
  return total > 0 ? Math.max(0, weight) / total : 0;
}
