/**
 * The public partner marketplace (MKP-1), for anyone: what staff published, filtered as the
 * visitor asks (only by the filters staff show). 404 while the marketplace is not published.
 */
import { filterCards } from '@fb/shared/public-marketplace';
import { type NextRequest, NextResponse } from 'next/server';
import { visitorOf } from '@/lib/marketplace-visitor';
import { publicDirectory } from '@/lib/public-marketplace';

export async function GET(request: NextRequest) {
  const { brandId, lang } = await visitorOf(request);
  const d = await publicDirectory(brandId, lang);
  if (!d) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const q = request.nextUrl.searchParams;
  const listings = filterCards(
    d.listings,
    { q: q.get('q'), kind: q.get('kind'), category: q.get('category'), country: q.get('country') },
    d.filters,
  );
  const { updatedAt: _u, ...rest } = d;
  return NextResponse.json(
    { ...rest, lang, listings: listings.map(({ updatedAt: _x, body: _b, ...l }) => l) },
    { headers: { 'cache-control': 'no-store' } },
  );
}
