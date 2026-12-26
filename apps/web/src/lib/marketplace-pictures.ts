/**
 * Pictures of the public partner marketplace (MKP-1): the directory's and each listing's. PNG,
 * JPEG, GIF or WebP up to 5 MB, stored like creatives, served from /partners/picture/<id> only
 * while what shows them is published.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from './brand-context';
import { CreativeError, storeUpload } from './creatives';
import { limitByKey } from './limits';
import { audit, bad } from './network-admin';
import { staffContext } from './permissions';
import { prisma } from './prisma';
import { dropMarketplacePicture } from './public-marketplace';

const MAX = 5 * 1024 * 1024;

/** Puts a new picture on the directory (listingId null) or a listing, or takes it off */
export async function changeMarketplacePicture(
  request: NextRequest,
  listingId: string | null,
  upload: boolean,
) {
  const brandId = brandNow();
  const listing = listingId
    ? await prisma.marketplaceListing.findFirst({ where: { id: listingId, brandId } })
    : null;
  if (listingId && !listing) return bad('Listing not found', 404);
  const settings = listingId ? null : await prisma.marketplaceSettings.findUnique({ where: { brandId } });
  let saved: Awaited<ReturnType<typeof storeUpload>> | null = null;
  if (upload) {
    const limited = await limitByKey(
      `staff:${staffContext(request)?.userId}`,
      'documentUpload',
      'Too many uploads. Try again in an hour.',
    );
    if (limited) return limited;
    const file = (await request.formData().catch(() => null))?.get('file');
    if (!(file instanceof File)) return bad('Pick a picture');
    if (file.size > MAX) return bad('A picture can be at most 5 MB');
    try {
      saved = await storeUpload(file, 'BANNER');
    } catch (e) {
      if (e instanceof CreativeError) return bad(e.message, e.status);
      throw e;
    }
  }
  const data = { imageKey: saved?.fileKey ?? null, imageType: saved?.mimeType ?? null };
  const oldKey = listing ? listing.imageKey : (settings?.imageKey ?? null);
  if (listing) await prisma.marketplaceListing.update({ where: { id: listing.id }, data });
  else
    await prisma.marketplaceSettings.upsert({
      where: { brandId },
      create: { brandId, ...data },
      update: data,
    });
  await dropMarketplacePicture(oldKey);
  await audit(
    request,
    'marketplace.picture',
    listing ? 'marketplace_listing' : 'marketplace',
    listing?.id ?? brandId,
    { picture: !!oldKey },
    { picture: !!saved, file: saved?.fileName ?? null },
  );
  return NextResponse.json({ picture: !!saved });
}
