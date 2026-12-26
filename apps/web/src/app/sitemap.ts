/**
 * The sitemap for search engines: the public partner marketplace (MKP-1) and the pages staff
 * published in it, on the brand's own address. Nothing else of the app is public.
 */
import type { MetadataRoute } from 'next';
import { marketplaceOrigin, pageBrandId } from '@/lib/marketplace-visitor';
import { publicDirectory } from '@/lib/public-marketplace';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const brandId = await pageBrandId();
  const d = await publicDirectory(brandId, 'en');
  if (!d) return [];
  const origin = await marketplaceOrigin(brandId);
  return [
    {
      url: `${origin}/partners`,
      lastModified: d.updatedAt ?? undefined,
      changeFrequency: 'weekly',
      priority: 1,
    },
    ...d.listings.map((l) => ({
      url: `${origin}/partners/${l.slug}`,
      lastModified: l.updatedAt,
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    })),
  ];
}
