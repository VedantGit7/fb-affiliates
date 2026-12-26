/**
 * Brands (ROL-4): the list, with how many partners each has, and a new brand. A new brand starts
 * empty with the default settings; staff then set it up in that brand (plans, agreements, company
 * details) after choosing it with the brand switch.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandSelect, listBrands, newBrandInput } from '@/lib/brand-admin';
import { withBrand } from '@/lib/brand-context';
import { forgetBrands } from '@/lib/brands';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'brands.view');
  if (denied) return denied;
  const scoped = await requireFullScope(request);
  if (scoped) return scoped;
  return NextResponse.json({ brands: await listBrands() });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'brands.manage');
  if (denied) return denied;
  const scoped = await requireFullScope(request);
  if (scoped) return scoped;
  const parsed = newBrandInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const d = parsed.data;
  if (await prisma.brand.findUnique({ where: { id: d.id }, select: { id: true } }))
    return NextResponse.json({ error: `There is already a brand with the ID “${d.id}”` }, { status: 409 });
  const brand = await prisma.brand.create({ data: d, select: brandSelect });
  forgetBrands();
  // In the audit log of the brand that changed (ROL-4)
  await withBrand(brand.id, () =>
    logAuditAction({
      request,
      actorId: staffContext(request)?.userId ?? 'unknown',
      action: 'brand.create',
      objectType: 'brand',
      objectId: brand.id,
      payload: { after: d },
    }),
  );
  return NextResponse.json({ brand, brands: await listBrands() });
}
