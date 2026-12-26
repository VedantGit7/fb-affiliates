/** One listing of the public partner marketplace (MKP-1): change it or take it away. Audited. */
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from '@/lib/brand-context';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import {
  changeListing,
  dropMarketplacePicture,
  listingInput,
  MarketplaceError,
} from '@/lib/public-marketplace';

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  const { id } = await params;
  const parsed = listingInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  try {
    const { was, now } = await changeListing(brandNow(), id, parsed.data);
    const pick = (l: typeof was) => ({
      kind: l.kind,
      offerId: l.offerId,
      targetBrandId: l.targetBrandId,
      slug: l.slug,
      published: l.published,
      texts: l.texts,
      categories: l.categories,
      showCountries: l.showCountries,
    });
    await audit(request, 'marketplace.listing_changed', 'marketplace_listing', id, pick(was), pick(now));
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof MarketplaceError) return bad(e.message, e.status);
    throw e;
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  const { id } = await params;
  const l = await prisma.marketplaceListing.findFirst({ where: { id, brandId: brandNow() } });
  if (!l) return bad('Listing not found', 404);
  await prisma.marketplaceListing.delete({ where: { id } });
  await dropMarketplacePicture(l.imageKey);
  await audit(
    request,
    'marketplace.listing_deleted',
    'marketplace_listing',
    id,
    { slug: l.slug, kind: l.kind },
    null,
  );
  return NextResponse.json({ ok: true });
}
