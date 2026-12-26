/** One page of the public partner marketplace (MKP-1); 404 unless staff published it. */
import { type NextRequest, NextResponse } from 'next/server';
import { visitorOf } from '@/lib/marketplace-visitor';
import { publicListing } from '@/lib/public-marketplace';

export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { brandId, lang } = await visitorOf(request);
  const page = await publicListing(brandId, (await params).slug, lang);
  if (!page) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const { updatedAt: _u, ...listing } = page.listing;
  return NextResponse.json(
    {
      lang,
      listing,
      categories: page.categories,
      // Only what the apply button needs: no offer IDs or settings beyond it
      apply: page.offer ? 'offer' : 'brand',
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}
