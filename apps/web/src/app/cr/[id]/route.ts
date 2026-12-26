/**
 * A creative's file, public (MKT-1): banners are embedded on partners' sites from here and
 * partners download files from here. `?download=1` sends it as a download and counts it, once an
 * hour per address.
 * Hidden creatives keep being served, so banners already on partners' sites do not break;
 * a deleted creative is gone.
 * A competition's picture (GAM-2) is served from here too, by the competition's ID.
 */
import { ipRateKey } from '@fb/shared/ip';
import { type NextRequest, NextResponse } from 'next/server';
import { requestIp } from '@/lib/client-ip';
import { type CreativeMime, readCreativeFile, safeFileName } from '@/lib/creative-files';
import { limitByKey } from '@/lib/limits';
import { prisma } from '@/lib/prisma';

async function competitionPicture(id: string) {
  const c = await prisma.competition.findUnique({
    where: { id },
    select: { imageKey: true, imageType: true },
  });
  return c && { fileKey: c.imageKey, fileName: 'competition', mimeType: c.imageType };
}

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return new NextResponse('Not found', { status: 404 });
  const creative = await prisma.creative.findUnique({
    where: { id },
    select: { fileKey: true, fileName: true, mimeType: true },
  });
  const c = creative ?? (await competitionPicture(id));
  if (!c?.fileKey || !c.mimeType) return new NextResponse('Not found', { status: 404 });
  const type = c.mimeType as CreativeMime;
  const etag = `"${c.fileKey.replace('/', '')}"`;
  const download = request.nextUrl.searchParams.get('download') === '1';
  if (download && creative) {
    // The file is always sent; the counter moves once an hour per address, so it can't be inflated
    if (!(await limitByKey(`${ipRateKey(requestIp(request.headers))}:${id}`, 'creativeDownload')))
      await prisma.creative.update({ where: { id }, data: { downloads: { increment: 1 } } });
  } else if (request.headers.get('if-none-match') === etag) return new NextResponse(null, { status: 304 });
  let data: Buffer;
  try {
    data = await readCreativeFile(c.fileKey);
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }
  // Documents and archives are always downloaded, never opened on this site
  const attach = download || !(type.startsWith('image/') || type.startsWith('video/'));
  const name = safeFileName(c.fileName ?? 'creative', type);
  return new NextResponse(new Uint8Array(data), {
    headers: {
      'Content-Type': type,
      'Content-Length': String(data.length),
      'Content-Disposition': `${attach ? 'attachment' : 'inline'}; filename="${name}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': download ? 'no-store' : 'public, max-age=3600',
      ETag: etag,
    },
  });
}
