/**
 * What search engines may read: the public partner marketplace (MKP-1). The back office, the
 * portals and the API are for signed-in people only, so they are left out. Staging lets nothing
 * be read.
 */
import type { MetadataRoute } from 'next';
import { marketplaceOrigin, pageBrandId } from '@/lib/marketplace-visitor';
import { searchEnginesAllowed } from '@/lib/security-headers';

export default async function robots(): Promise<MetadataRoute.Robots> {
  if (!searchEnginesAllowed()) return { rules: { userAgent: '*', disallow: '/' } };
  const origin = await marketplaceOrigin(await pageBrandId());
  return {
    rules: {
      userAgent: '*',
      allow: ['/partners'],
      disallow: ['/admin', '/affiliate', '/advertiser', '/account', '/api/'],
    },
    sitemap: `${origin}/sitemap.xml`,
  };
}
