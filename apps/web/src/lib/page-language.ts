/** The language of the page being rendered, for the root layout (rules: lib/languages.ts). */
import type { PortalLanguage } from '@fb/i18n';
import { cookies, headers } from 'next/headers';
import { LANGUAGE_COOKIE, languageChoices, offeredLanguages, visitorLanguage } from './languages';
import { IMPERSONATOR_HEADER, USER_ID_HEADER, USER_ROLE_HEADER } from './permissions';
import { prisma } from './prisma';

export interface PageLanguage {
  locale: PortalLanguage;
  /** What the person can choose from; empty when there is nothing to choose */
  choices: { code: PortalLanguage; label: string }[];
  signedIn: boolean;
}

export async function pageLanguage(): Promise<PageLanguage> {
  const h = await headers();
  const userId = h.get(USER_ID_HEADER);
  // Staff work in English, also while signed in as a partner
  if (h.get(USER_ROLE_HEADER) === 'ADMIN' || h.get(IMPERSONATOR_HEADER))
    return { locale: 'en', choices: [], signedIn: true };
  const offered = await offeredLanguages();
  const choices = languageChoices(offered);
  if (userId) {
    const u = offered.length
      ? await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } })
      : null;
    return { locale: offered.find((l) => l === u?.locale) ?? 'en', choices, signedIn: true };
  }
  const cookie = (await cookies()).get(LANGUAGE_COOKIE)?.value;
  return { locale: visitorLanguage(cookie, h.get('accept-language'), offered), choices, signedIn: false };
}
