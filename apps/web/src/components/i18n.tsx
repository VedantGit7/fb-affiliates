'use client';

/**
 * The portal's language (SET-6). `const tr = useT()` in a component, then `tr('English text')`.
 * Without a provider around it (the back office) everything stays English, so shared components
 * need no second version.
 */
import {
  formatParts,
  type Messages,
  makePatterns,
  type Patterns,
  type Translate,
  type Value,
} from '@fb/i18n';
import { createContext, createElement, Fragment, type ReactNode, useContext, useMemo } from 'react';

type RichValue = Value | ReactNode | ((inside: ReactNode) => ReactNode);

export interface PageTranslate extends Translate {
  /** A text with tags or elements in it: `tr.rich('Read the <link>terms</link>', { link: (c) => <a>{c}</a> })` */
  rich: (text: string, values: Record<string, RichValue>) => ReactNode;
  /**
   * For toLocaleDateString and friends: the browser's own way of writing dates when it speaks this
   * language (en-GB, es-MX), else the language's usual one.
   */
  dates: string | undefined;
  /** The same where English pages write dates one fixed way: `datesOr('en-GB')` */
  datesOr: (english: string) => string;
}

const list = (parts: unknown): ReactNode =>
  Array.isArray(parts) ? createElement(Fragment, null, ...(parts as ReactNode[])) : (parts as ReactNode);

function makeTranslate(locale: string, messages: Messages, patterns?: Patterns): PageTranslate {
  const tr = (text: string | null | undefined, values?: Record<string, Value>) =>
    text ? String(formatParts(locale, messages, text, values, patterns)) : '';
  const rich = (text: string, values: Record<string, RichValue>) =>
    list(
      formatParts<ReactNode>(
        locale,
        messages,
        text,
        Object.fromEntries(
          Object.entries(values).map(([k, v]) => [
            k,
            typeof v === 'function' ? (inside: unknown) => v(list(inside)) : v,
          ]),
        ),
      ),
    );
  const browser = typeof navigator === 'undefined' ? '' : navigator.language;
  const dates =
    locale === 'en' ? undefined : browser.toLowerCase().split('-')[0] === locale ? browser : locale;
  return Object.assign(tr, { locale, rich, dates, datesOr: (english: string) => dates ?? english });
}

const Context = createContext<PageTranslate>(makeTranslate('en', {}));

export interface LanguageChoices {
  choices: { code: string; label: string }[];
  signedIn: boolean;
}
const Choices = createContext<LanguageChoices>({ choices: [], signedIn: false });
/** The languages this person can pick from (components/language-picker.tsx) */
export const useLanguageChoices = () => useContext(Choices);

export function LanguageProvider({
  locale,
  messages,
  composed = [],
  choices = [],
  signedIn = false,
  children,
}: Partial<LanguageChoices> & {
  locale: string;
  messages: Messages;
  /** Keys of `messages` that are patterns for the server's sentences */
  composed?: readonly string[];
  children: ReactNode;
}) {
  const value = useMemo(
    () => makeTranslate(locale, messages, makePatterns(locale, messages, composed)),
    [locale, messages, composed],
  );
  const picker = useMemo(() => ({ choices, signedIn }), [choices, signedIn]);
  return (
    <Context.Provider value={value}>
      <Choices.Provider value={picker}>{children}</Choices.Provider>
    </Context.Provider>
  );
}

export const useT = (): PageTranslate => useContext(Context);
