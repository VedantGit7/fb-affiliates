/**
 * The sign-up form's configurable parts (ONB-1, ONB-6): the built-in fields staff switched on
 * (Brand.signupFields), the programme's questions for this applicant's country and partner type,
 * and the country of the address they apply from.
 *
 * The applicant's country comes from the edge in front of the app (e.g. Cloudflare's
 * `cf-ipcountry`), named by SIGNUP_COUNTRY_HEADER. Unset (the default), it is not used: the header
 * is only trustworthy when every request comes through that edge.
 */
import { type PartnerTypeKey, type QuestionKindKey, questionsFor } from '@fb/shared/compliance';
import { normaliseCountry } from '@fb/shared/countries';
import { readLists } from '@fb/shared/lists';
import { signupFieldSettings, signupFieldsFor } from '@fb/shared/signup-fields';
import { brandNow } from '@/lib/brand-context';
import { prisma } from './prisma';

/** The applicant's country by their address, when the edge says and it is set up. */
export function requestCountry(request: Request): string | null {
  const header = process.env.SIGNUP_COUNTRY_HEADER?.trim().toLowerCase();
  if (!header) return null;
  // XX: unknown; T1: Tor (Cloudflare)
  const raw = request.headers.get(header)?.trim().toUpperCase();
  if (!raw || raw === 'XX' || raw === 'T1') return null;
  return normaliseCountry(raw);
}

/** The built-in fields and the questions an applicant from `country` is asked. */
export async function signupForm(country: string | null, partnerType: PartnerTypeKey) {
  const [brand, all] = await Promise.all([
    prisma.brand.findUniqueOrThrow({
      where: { id: brandNow() },
      select: { signupFields: true, lists: true },
    }),
    prisma.applicationQuestion.findMany({
      where: { brandId: brandNow(), active: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        label: true,
        help: true,
        kind: true,
        options: true,
        required: true,
        countries: true,
        appliesTo: true,
      },
    }),
  ]);
  const settings = signupFieldSettings(brand.signupFields);
  const choices = { trafficSources: readLists(brand.lists).trafficSources };
  return {
    settings,
    /** What the form offers where staff edit the choices (SET-7) */
    choices,
    fields: signupFieldsFor(settings, partnerType, choices),
    questions: questionsFor(
      all.map((q) => ({ ...q, kind: q.kind as QuestionKindKey })),
      country,
      partnerType,
    ),
  };
}
