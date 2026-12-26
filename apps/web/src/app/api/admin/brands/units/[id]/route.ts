/**
 * Renames, moves or removes one business unit of the brand being worked in (ROL-4). A unit moves
 * only within its brand and never under itself; one with units or partners in it stays until they
 * are moved.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { heightBelow, MAX_UNIT_DEPTH, subtree, unitDepths, unitName, unitView } from '@/lib/brand-admin';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const input = z
  .object({
    name: unitName,
    parentId: z.string().min(1).nullable(),
    sortOrder: z.number().int().min(0).max(10_000),
  })
  .partial()
  .strict();

const all = () =>
  prisma.businessUnit.findMany({ select: { id: true, parentId: true, name: true, sortOrder: true } });

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'brands.manage');
  if (denied) return denied;
  const scoped = await requireFullScope(request);
  if (scoped) return scoped;
  const { id } = await params;
  const units = await all();
  const before = units.find((u) => u.id === id);
  if (!before) return NextResponse.json({ error: 'Unit not found' }, { status: 404 });
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const next = parsed.data;
  if (next.parentId !== undefined && next.parentId !== before.parentId && next.parentId !== null) {
    if (!units.some((u) => u.id === next.parentId))
      return NextResponse.json({ error: 'That unit is not in this brand' }, { status: 404 });
    if (subtree(units, id).has(next.parentId))
      return NextResponse.json(
        { error: 'A unit cannot go under itself or a unit below it' },
        { status: 400 },
      );
    const depth = (unitDepths(units).get(next.parentId) ?? 0) + 1;
    if (depth + heightBelow(units, id) >= MAX_UNIT_DEPTH)
      return NextResponse.json({ error: `Units go at most ${MAX_UNIT_DEPTH} levels deep` }, { status: 400 });
  }
  await prisma.businessUnit.update({ where: { id }, data: next });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'business_unit.update',
    objectType: 'business_unit',
    objectId: id,
    payload: {
      before: Object.fromEntries(Object.keys(next).map((k) => [k, before[k as keyof typeof before]])),
      after: next,
    },
  });
  return NextResponse.json(await unitView(currentBrandId(request)));
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'brands.manage');
  if (denied) return denied;
  const scoped = await requireFullScope(request);
  if (scoped) return scoped;
  const { id } = await params;
  const units = await all();
  const unit = units.find((u) => u.id === id);
  if (!unit) return NextResponse.json({ error: 'Unit not found' }, { status: 404 });
  if (units.some((u) => u.parentId === id))
    return NextResponse.json({ error: 'Move or remove the units below it first' }, { status: 409 });
  const partners = await prisma.affiliate.count({ where: { businessUnitId: id } });
  if (partners)
    return NextResponse.json(
      { error: `${partners} partner${partners === 1 ? ' is' : 's are'} in this unit. Move them first.` },
      { status: 409 },
    );
  await prisma.businessUnit.delete({ where: { id } });
  // Staff limited to it are no longer limited by it
  await prisma.$executeRaw`UPDATE users SET staff_unit_ids = array_remove(staff_unit_ids, ${id}) WHERE ${id} = ANY(staff_unit_ids)`;
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'business_unit.delete',
    objectType: 'business_unit',
    objectId: id,
    payload: { before: { name: unit.name, parentId: unit.parentId } },
  });
  return NextResponse.json(await unitView(currentBrandId(request)));
}
