/**
 * The languages partners can use (SPEC SET-6): the portal, the built-in emails and the Telegram
 * bot. English is always there; staff switch on others that have translation files
 * (Program settings → Portal languages). Which one a person gets:
 *
 * - signed in: the one they chose (users.locale);
 * - before that: the one picked on the page (a cookie), else the browser's own.
 *
 * The back office is in English, and so is the portal for staff signed in as a partner.
 */
import { isPortalLanguage, matchLanguage, PORTAL_LANGUAGES, type PortalLanguage } from '@fb/i18n';
import { brandNow } from '@/lib/brand-context';
import { prisma } from './prisma';

export { LANGUAGE_COOKIE } from './language-client';

/** What staff switched on besides English, and that still has files */
export async function offeredLanguages(): Promise<PortalLanguage[]> {
  const b = await prisma.brand.findUnique({
    where: { id: brandNow() },
    select: { portalLanguages: true },
  });
  return (b?.portalLanguages ?? []).filter((l): l is PortalLanguage => isPortalLanguage(l) && l !== 'en');
}

/** For a picker: nothing to choose from when only English is on */
export function languageChoices(offered: readonly PortalLanguage[]) {
  if (!offered.length) return [];
  return (['en', ...offered] as PortalLanguage[]).map((code) => ({ code, label: PORTAL_LANGUAGES[code] }));
}

/** Of somebody who is not signed in */
export function visitorLanguage(
  cookie: string | null | undefined,
  acceptLanguage: string | null | undefined,
  offered: readonly PortalLanguage[],
): PortalLanguage {
  if (cookie === 'en' || (offered as readonly string[]).includes(cookie ?? ''))
    return cookie as PortalLanguage;
  return matchLanguage(acceptLanguage, offered);
}
