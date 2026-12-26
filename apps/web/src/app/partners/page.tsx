/**
 * The public partner marketplace (MKP-1): what staff published, for anyone, without signing in.
 * Not found while staff have not published it. Its texts for search engines are staff's.
 */
import { filterCards } from '@fb/shared/public-marketplace';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { DirectoryView } from '@/components/marketplace/public-marketplace';
import { auth } from '@/lib/auth';
import { marketplaceOrigin, pageBrandId } from '@/lib/marketplace-visitor';
import { pageLanguage } from '@/lib/page-language';
import { publicDirectory } from '@/lib/public-marketplace';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v.slice(0, 80) : '');

async function load() {
  const brandId = await pageBrandId();
  const { locale } = await pageLanguage();
  return { brandId, locale, d: await publicDirectory(brandId, locale) };
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { brandId, locale, d } = await load();
  if (!d) return { title: 'Not found', robots: { index: false } };
  const origin = await marketplaceOrigin(brandId);
  const q = await searchParams;
  const filtered = ['q', 'kind', 'category', 'country'].some((k) => one(q[k]));
  const title = d.seoTitle || 'Partner marketplace';
  return {
    title: { absolute: title },
    description: d.seoDescription || undefined,
    alternates: { canonical: `${origin}/partners` },
    // A filtered list is the same page for search engines
    robots: filtered ? { index: false, follow: true } : undefined,
    openGraph: {
      type: 'website',
      url: `${origin}/partners`,
      title,
      description: d.seoDescription || undefined,
      locale,
      images: d.picture ? [`${origin}${d.picture}`] : undefined,
    },
  };
}

export default async function MarketplacePage({ searchParams }: Props) {
  const { d } = await load();
  if (!d) notFound();
  const q = await searchParams;
  const query = { q: one(q.q), kind: one(q.kind), category: one(q.category), country: one(q.country) };
  const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
  return (
    <DirectoryView
      data={d}
      cards={filterCards(d.listings, query, d.filters).map(({ body: _b, updatedAt: _u, ...c }) => c)}
      query={query}
      signedIn={!!session}
    />
  );
}
