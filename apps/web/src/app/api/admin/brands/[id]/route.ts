/**
 * Changes one brand (ROL-4). The base currency is fixed once money is recorded in the brand; a
 * portal or tracking address belongs to one brand only; the last open brand stays open.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandHasMoney, brandInput, brandSelect, listBrands, readTheme, unitLevels } from '@/lib/brand-admin';
import { withBrand } from '@/lib/brand-context';
import { forgetBrands } from '@/lib/brands';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'brands.manage');
  if (denied) return denied;
  const { id } = await params;
  const before = await prisma.brand.findUnique({ where: { id }, select: brandSelect });
  if (!before) return NextResponse.json({ error: 'Brand not found' }, { status: 404 });
  const parsed = brandInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const next = parsed.data;
  const old = { ...before, unitLevels: unitLevels(before.unitLevels), theme: readTheme(before.theme) };
  const changed = Object.entries(next).filter(([k, v]) => !same(old[k as keyof typeof old], v));
  if (!changed.length) return NextResponse.json({ brands: await listBrands() });
  const has = (k: keyof typeof next) => changed.some(([c]) => c === k);

  if (has('baseCurrency') && (await brandHasMoney(id)))
    return NextResponse.json(
      { error: 'Money is already recorded in this brand, so its base currency cannot change' },
      { status: 409 },
    );
  for (const key of ['domain', 'trackingDomain'] as const) {
    const value = next[key];
    if (!has(key) || !value) continue;
    const taken = await prisma.brand.findFirst({
      where: { id: { not: id }, OR: [{ domain: value }, { trackingDomain: value }] },
      select: { name: true },
    });
    if (taken)
      return NextResponse.json(
        { error: `${value} is already the address of ${taken.name}` },
        { status: 409 },
      );
  }
  if (next.domain && next.trackingDomain && next.domain === next.trackingDomain)
    return NextResponse.json(
      { error: 'The portal and the tracking links need different addresses' },
      { status: 400 },
    );
  if (has('isActive') && next.isActive === false) {
    const open = await prisma.brand.count({ where: { isActive: true, id: { not: id } } });
    if (!open) return NextResponse.json({ error: 'At least one brand stays open' }, { status: 409 });
  }

  await prisma.brand.update({ where: { id }, data: Object.fromEntries(changed) });
  forgetBrands();
  // In the audit log of the brand that changed (ROL-4)
  await withBrand(id, () =>
    logAuditAction({
      request,
      actorId: staffContext(request)?.userId ?? 'unknown',
      action: 'brand.update',
      objectType: 'brand',
      objectId: id,
      payload: {
        before: Object.fromEntries(changed.map(([k]) => [k, old[k as keyof typeof old]])),
        after: Object.fromEntries(changed),
      },
    }),
  );
  return NextResponse.json({ brands: await listBrands() });
}
