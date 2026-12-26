/** Who is looking at the public marketplace (MKP-1): the brand of the address and the language. */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { isPortalLanguage, type PortalLanguage } from '@fb/i18n';
import { headers } from 'next/headers';
import { appUrl } from './brand';
import { withBrand } from './brand-context';
import { brandList } from './brands';
import { BRAND_HEADER } from './current-brand';
import { LANGUAGE_COOKIE, offeredLanguages, visitorLanguage } from './languages';
import { prisma } from './prisma';

/** For the JSON routes: ?lang= first, then the language cookie and the browser's languages */
export async function visitorOf(request: Request): Promise<{ brandId: string; lang: PortalLanguage }> {
  const brandId = request.headers.get(BRAND_HEADER) || DEFAULT_BRAND_ID;
  const offered = await withBrand(brandId, () => offeredLanguages());
  const asked = new URL(request.url).searchParams.get('lang');
  if (isPortalLanguage(asked) && (asked === 'en' || offered.includes(asked))) return { brandId, lang: asked };
  const cookie = request.headers
    .get('cookie')
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${LANGUAGE_COOKIE}=`))
    ?.slice(LANGUAGE_COOKIE.length + 1);
  return { brandId, lang: visitorLanguage(cookie, request.headers.get('accept-language'), offered) };
}

/** Where the brand's pages live, for search engines: its own domain, else the app's address */
export async function marketplaceOrigin(brandId: string): Promise<string> {
  const b = (await brandList(prisma)).find((x) => x.id === brandId);
  const d = b?.domain?.trim().replace(/\/+$/, '');
  if (!d) return appUrl();
  return /^https?:\/\//.test(d) ? d : `https://${d}`;
}

/** For pages: the brand of the address */
export async function pageBrandId(): Promise<string> {
  return (await headers()).get(BRAND_HEADER) || DEFAULT_BRAND_ID;
}
