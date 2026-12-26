/** One offer category: rename or reorder it, or remove it (its offers keep no category). */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { audit, bad, categoryInput, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.offerCategory.findUnique({ where: { id } });
  if (!before) return bad('Category not found', 404);
  const parsed = categoryInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const clash = await prisma.offerCategory.findFirst({
    where: { id: { not: id }, name: { equals: parsed.data.name, mode: 'insensitive' } },
  });
  if (clash) return bad('There is a category with this name already', 409);
  const row = await prisma.offerCategory.update({ where: { id }, data: parsed.data });
  await audit(
    request,
    'network.category.update',
    'offer_category',
    id,
    { name: before.name, sortOrder: before.sortOrder },
    parsed.data,
  );
  return NextResponse.json({ category: row });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.offerCategory.findUnique({ where: { id } });
  if (!before) return bad('Category not found', 404);
  await prisma.offerCategory.delete({ where: { id } });
  await audit(request, 'network.category.delete', 'offer_category', id, { name: before.name }, null);
  return NextResponse.json({ ok: true });
}
