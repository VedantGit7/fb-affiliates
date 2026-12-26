/**
 * The translation files, for servers. The portal's go to the browser with the page that needs them:
 *
 * - `portal.json`: texts written in the portal's screens.
 * - `server.json`: texts the server makes and the portal shows (labels, reasons, errors). A text
 *   with values in it is found by pattern: "At most {n} campaigns".
 * - `mail.json`: emails, notifications and the Telegram bot.
 */
import esMail from '../messages/es/mail.json' with { type: 'json' };
import esPortal from '../messages/es/portal.json' with { type: 'json' };
import esServer from '../messages/es/server.json' with { type: 'json' };
import {
  createTranslate,
  isPortalLanguage,
  type Messages,
  makePatterns,
  type PortalLanguage,
  type Translate,
} from './index';

interface Files {
  portal: Messages;
  server: Messages;
  mail: Messages;
}
const FILES: Record<Exclude<PortalLanguage, 'en'>, Files> = {
  es: { portal: esPortal, server: esServer, mail: esMail },
};

/**
 * For finding texts that are not translated: with PSEUDO_TRANSLATION=1 every translation is shown
 * between ⟦ and ⟧, so whatever is on the screen without them never went through tr(). Never on a
 * server partners use.
 */
if (process.env.PSEUDO_TRANSLATION === '1')
  for (const f of Object.values(FILES))
    for (const part of ['portal', 'server', 'mail'] as const)
      f[part] = Object.fromEntries(Object.entries(f[part]).map(([en, text]) => [en, `⟦${text}⟧`]));

const filesOf = (locale: string | null | undefined): Files | null =>
  isPortalLanguage(locale) && locale !== 'en' ? FILES[locale] : null;

export interface PortalTexts {
  messages: Messages;
  /** The keys of `messages` that are patterns */
  composed: readonly string[];
}
const NONE: PortalTexts = { messages: {}, composed: [] };
const portal = new Map<string, PortalTexts>();

/** The portal's texts in a language (sent to the browser); nothing for English */
export function portalTexts(locale: string): PortalTexts {
  const f = filesOf(locale);
  if (!f) return NONE;
  let t = portal.get(locale);
  if (!t) {
    t = {
      messages: { ...f.server, ...f.portal },
      composed: Object.keys(f.server).filter((k) => /\{\w+\}/.test(k)),
    };
    portal.set(locale, t);
  }
  return t;
}

const made = new Map<string, Translate>();
/** Translates the texts of emails, notifications and the Telegram bot. */
export function mailTranslate(locale: string | null | undefined): Translate {
  const f = filesOf(locale);
  const l = f ? (locale as string) : 'en';
  let t = made.get(l);
  if (!t) {
    // Reasons, document names and the like come from the server's own texts
    const all = f && { ...f.portal, ...f.server, ...f.mail };
    t = all ? createTranslate(l, all, makePatterns(l, all, portalTexts(l).composed)) : createTranslate('en');
    made.set(l, t);
  }
  return t;
}
