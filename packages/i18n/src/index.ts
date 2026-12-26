/**
 * Languages of the partner portal, the emails and the Telegram bot (SPEC SET-6).
 *
 * The English text in the code is the key: `tr('Save details')`. A language is a folder in
 * `messages/` with files from English text to translation; a text it does not have shows in
 * English. Texts use ICU message syntax: `{name}`, and for counts
 * `{n, plural, one {# partner} other {# partners}}`. Links and bold inside a sentence are tags:
 * `Read the <link>terms</link>`.
 *
 * - `msg('…')` marks a text that is translated elsewhere (a label in a constant).
 * - `pnpm --filter @fb/i18n extract` lists texts without a translation and translations no text
 *   uses any more.
 */
import { IntlMessageFormat } from 'intl-messageformat';

/** Languages with translation files, in the order people choose from. English is the code itself. */
export const PORTAL_LANGUAGES = { en: 'English', es: 'Español' } as const;
export type PortalLanguage = keyof typeof PORTAL_LANGUAGES;
export const PORTAL_LANGUAGE_KEYS = Object.keys(PORTAL_LANGUAGES) as PortalLanguage[];
export const isPortalLanguage = (v: unknown): v is PortalLanguage =>
  typeof v === 'string' && Object.hasOwn(PORTAL_LANGUAGES, v);

/** English text → translation */
export type Messages = Readonly<Record<string, string>>;
export type Value = string | number | null | undefined;
export type Values = Record<string, Value>;

/** Marks a text for translation where it is written; `tr()` translates it where it is shown. */
export const msg = <T extends string>(text: T): T => text;

const cache = new Map<string, IntlMessageFormat>();
function compiled(text: string, locale: string): IntlMessageFormat {
  const key = `${locale}\n${text}`;
  let f = cache.get(key);
  if (!f) {
    f = new IntlMessageFormat(text, locale);
    // Server processes run long; texts are few, but never let a mistake fill the memory
    if (cache.size > 5000) cache.clear();
    cache.set(key, f);
  }
  return f;
}

/**
 * Texts the server made with values already in them ("At most 50 campaigns"), found by pattern
 * ("At most {n} campaigns"). The values are translated too where they are texts of ours. Sorted so
 * that the pattern with the most words of its own wins.
 */
export interface Patterns {
  find(text: string): string | null;
}

const SIMPLE_SLOT = /\{(\w+)\}/g;
/** Slots that only take numbers, so a sentence does not match with words in their place */
const SLOT_SHAPES: Record<string, string> = { n: '([\\d.,]+)', percent: '([\\d.,]+%?)' };
/** "3 Mar 2027", as the server writes dates in a sentence */
const ENGLISH_DATE = /^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)[a-z]* (\d{4})$/;

export function makePatterns(locale: string, messages: Messages, composed: readonly string[]): Patterns {
  const list = composed
    .map((key) => {
      const names: string[] = [];
      let own = 0;
      const source = key
        .split(/(\{\w+\})/)
        .map((part) => {
          const slot = /^\{(\w+)\}$/.exec(part)?.[1];
          if (slot) {
            names.push(slot);
            return SLOT_SHAPES[slot] ?? '([\\s\\S]+?)';
          }
          own += part.length;
          return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        })
        .join('');
      return { re: new RegExp(`^${source}$`), names, own, to: messages[key] as string };
    })
    .sort((a, b) => b.own - a.own);
  const seen = new Map<string, string | null>();
  const value = (v: string, depth: number): string => {
    if (Object.hasOwn(messages, v)) return messages[v] as string;
    const d = ENGLISH_DATE.exec(v);
    if (d)
      return new Date(`${d[1]} ${(d[2] as string).slice(0, 3)} ${d[3]} UTC`).toLocaleDateString(locale, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
    return (depth < 4 && search(v, depth + 1)) || v;
  };
  const search = (text: string, depth: number): string | null => {
    for (const p of list) {
      const m = p.re.exec(text);
      if (m)
        return p.to.replace(SIMPLE_SLOT, (_, name: string) =>
          value(m[p.names.indexOf(name) + 1] ?? '', depth),
        );
    }
    return null;
  };
  return {
    find(text) {
      let r = seen.get(text);
      if (r === undefined) {
        // Long texts are the partner's or the staff's own words, never a sentence of ours
        r = list.length && text.length <= 400 ? search(text, 0) : null;
        if (seen.size > 2000) seen.clear();
        seen.set(text, r);
      }
      return r;
    },
  };
}

/**
 * Looks a text up and fills it in. A translation that cannot be filled in (a mistake in its file)
 * gives way to the English text: a page never fails over a translation.
 */
export function formatParts<R>(
  locale: string,
  messages: Messages,
  text: string,
  // biome-ignore lint/suspicious/noExplicitAny: values are texts, numbers or functions for tags
  values?: Record<string, any>,
  patterns?: Patterns,
): string | R | (string | R)[] {
  const translated = Object.hasOwn(messages, text) ? messages[text] : undefined;
  if (!values) {
    // Nothing to fill in, so the text is meant as written (also server messages with odd characters)
    return translated ?? patterns?.find(text) ?? text;
  }
  if (translated !== undefined) {
    try {
      return compiled(translated, locale).format<R>(values) as string | R | (string | R)[];
    } catch {
      // fall through to English
    }
  }
  try {
    return compiled(text, 'en').format<R>(values) as string | R | (string | R)[];
  } catch {
    return text;
  }
}

export interface Translate {
  /** Empty stays empty, so an optional text can be passed as it is */
  (text: string | null | undefined, values?: Values): string;
  locale: string;
}

export function createTranslate(locale: string, messages: Messages = {}, patterns?: Patterns): Translate {
  const tr = (text: string | null | undefined, values?: Values) =>
    text ? String(formatParts(locale, messages, text, values, patterns)) : '';
  return Object.assign(tr, { locale });
}

export const english = createTranslate('en');

/** The best of the offered languages for a browser's Accept-Language header; English if none fits. */
export function matchLanguage(
  header: string | null | undefined,
  offered: readonly PortalLanguage[],
): PortalLanguage {
  const wanted = (header ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().toLowerCase().split(';');
      const q = params.map((p) => /^\s*q=([\d.]+)/.exec(p)?.[1]).find(Boolean);
      return { lang: tag.split('-')[0] as string, q: q === undefined ? 1 : Number(q) };
    })
    .filter((w) => w.lang && w.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { lang } of wanted)
    if (lang === 'en' || (offered as readonly string[]).includes(lang)) return lang as PortalLanguage;
  return 'en';
}
