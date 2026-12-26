/**
 * The public partner marketplace (MKP-1), for staff: its settings, every listing (published or
 * not, with why a hidden one is hidden), and what may be listed. Changes are audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from '@/lib/brand-context';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { can, requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { listingsOf, marketplaceSettings, saveSettings, settingsInput } from '@/lib/public-marketplace';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'marketplace.view');
  if (denied) return denied;
  const brandId = brandNow();
  const [{ settings, rows }, offers, brands] = await Promise.all([
    listingsOf(brandId),
    prisma.offer.findMany({
      where: { brandId, status: { not: 'ARCHIVED' } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, status: true, visibility: true },
    }),
    prisma.brand.findMany({
      where: { id: { not: brandId } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, isActive: true, joinFromOtherBrands: true },
    }),
  ]);
  return NextResponse.json({
    settings: {
      published: settings.published,
      texts: settings.texts,
      categories: settings.categories,
      filters: settings.filters,
      picture: settings.imageKey ? true : false,
    },
    listings: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      offerId: r.offerId,
      targetBrandId: r.targetBrandId,
      target: r.offer?.name ?? r.targetBrand?.name ?? null,
      slug: r.slug,
      published: r.published,
      position: r.position,
      texts: r.texts,
      categories: r.categories,
      showCountries: r.showCountries,
      picture: !!r.imageKey,
      hidden: r.hidden,
    })),
    offers,
    brands,
    canManage: can(request, 'marketplace.manage'),
  });
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  const parsed = settingsInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const brandId = brandNow();
  const before = await marketplaceSettings(brandId);
  await saveSettings(brandId, parsed.data);
  const after = await marketplaceSettings(brandId);
  const strip = ({ updatedAt: _u, imageKey: _i, ...rest }: typeof before) => rest;
  await audit(request, 'marketplace.settings_changed', 'marketplace', brandId, strip(before), strip(after));
  return NextResponse.json({ ok: true });
}
