/** A picture of the public marketplace (MKP-1), served only while what shows it is published. */
import { type NextRequest, NextResponse } from 'next/server';
import { readCreativeFile } from '@/lib/creative-files';
import { visitorOf } from '@/lib/marketplace-visitor';
import { publicPicture } from '@/lib/public-marketplace';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-z0-9]{1,40}$/i.test(id)) return new NextResponse('Not found', { status: 404 });
  const { brandId } = await visitorOf(request);
  const p = await publicPicture(brandId, id);
  if (!p?.type) return new NextResponse('Not found', { status: 404 });
  const etag = `"${p.key.replace('/', '')}"`;
  if (request.headers.get('if-none-match') === etag) return new NextResponse(null, { status: 304 });
  let data: Buffer;
  try {
    data = await readCreativeFile(p.key);
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }
  return new NextResponse(new Uint8Array(data), {
    headers: {
      'content-type': p.type,
      etag,
      // Short: a picture taken off or unpublished stops being served soon
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
    },
  });
}
