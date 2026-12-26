/** The order of the public marketplace's listings (MKP-1), as staff set it. Audited. */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { MarketplaceError, orderListings } from '@/lib/public-marketplace';

const input = z.object({ ids: z.array(z.string().min(1).max(40)).max(500) }).strict();

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const brandId = brandNow();
  const before = await prisma.marketplaceListing.findMany({
    where: { brandId },
    orderBy: { position: 'asc' },
    select: { slug: true },
  });
  try {
    await orderListings(brandId, parsed.data.ids);
  } catch (e) {
    if (e instanceof MarketplaceError) return bad(e.message, e.status);
    throw e;
  }
  const after = await prisma.marketplaceListing.findMany({
    where: { brandId },
    orderBy: { position: 'asc' },
    select: { slug: true },
  });
  await audit(
    request,
    'marketplace.order_changed',
    'marketplace',
    brandId,
    before.map((l) => l.slug),
    after.map((l) => l.slug),
  );
  return NextResponse.json({ ok: true });
}
