/**
 * One page of the public partner marketplace (MKP-1): an offer or a brand, as staff wrote it. A
 * signed-in partner applies or joins with one click; anyone else is asked to sign in or sign up.
 * Not found unless staff published it and what it points at is still live.
 */
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { ListingView } from '@/components/marketplace/public-marketplace';
import { auth } from '@/lib/auth';
import { marketplaceOrigin, pageBrandId } from '@/lib/marketplace-visitor';
import { pageLanguage } from '@/lib/page-language';
import { partnerOnListing, publicListing } from '@/lib/public-marketplace';

type Props = { params: Promise<{ slug: string }> };

async function load(params: Props['params']) {
  const brandId = await pageBrandId();
  const { locale } = await pageLanguage();
  return { brandId, locale, page: await publicListing(brandId, (await params).slug, locale) };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { brandId, locale, page } = await load(params);
  if (!page) return { title: 'Not found', robots: { index: false } };
  const origin = await marketplaceOrigin(brandId);
  const l = page.listing;
  const url = `${origin}/partners/${l.slug}`;
  return {
    title: { absolute: l.seoTitle },
    description: l.seoDescription || undefined,
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      url,
      title: l.seoTitle,
      description: l.seoDescription || undefined,
      locale,
      images: l.picture ? [`${origin}${l.picture}`] : undefined,
    },
  };
}

export default async function ListingPage({ params }: Props) {
  const { brandId, page } = await load(params);
  if (!page) notFound();
  const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
  const role = (session?.user as { role?: string } | undefined)?.role;
  // Staff look as visitors do; a partner gets their own state
  const state = await partnerOnListing(role === 'ADMIN' ? null : (session?.user.id ?? null), brandId, page);
  const { updatedAt: _u, ...listing } = page.listing;
  return (
    <ListingView
      listing={listing}
      categories={page.categories}
      brandName={page.targetBrand?.name ?? null}
      state={state.state}
      signedIn={!!session}
    />
  );
}
