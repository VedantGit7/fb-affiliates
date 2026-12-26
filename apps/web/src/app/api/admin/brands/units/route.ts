/**
 * Business units of the brand being worked in (ROL-4): a tree, up to six levels deep, whose level
 * names staff choose on the brand. Partners belong to a unit; staff can be limited to units.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { MAX_UNIT_DEPTH, unitDepths, unitName, unitView } from '@/lib/brand-admin';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'brands.view');
  if (denied) return denied;
  const scoped = await requireFullScope(request);
  if (scoped) return scoped;
  return NextResponse.json(await unitView(currentBrandId(request)));
}

const input = z.object({ name: unitName, parentId: z.string().min(1).nullable().default(null) }).strict();

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'brands.manage');
  if (denied) return denied;
  const scoped = await requireFullScope(request);
  if (scoped) return scoped;
  const brandId = currentBrandId(request);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { name, parentId } = parsed.data;
  if (parentId) {
    const units = await prisma.businessUnit.findMany({
      select: { id: true, parentId: true, name: true, sortOrder: true },
    });
    if (!units.some((u) => u.id === parentId))
      return NextResponse.json({ error: 'That unit is not in this brand' }, { status: 404 });
    if ((unitDepths(units).get(parentId) ?? 0) + 1 >= MAX_UNIT_DEPTH)
      return NextResponse.json({ error: `Units go at most ${MAX_UNIT_DEPTH} levels deep` }, { status: 400 });
  }
  const last = await prisma.businessUnit.aggregate({ where: { parentId }, _max: { sortOrder: true } });
  const unit = await prisma.businessUnit.create({
    data: { brandId, name, parentId, sortOrder: (last._max.sortOrder ?? -1) + 1 },
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'business_unit.create',
    objectType: 'business_unit',
    objectId: unit.id,
    payload: { after: { name, parentId } },
  });
  return NextResponse.json(await unitView(brandId));
}
