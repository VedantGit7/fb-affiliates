/**
 * One region (SPEC SET-3). PATCH renames it; DELETE removes it and takes its countries out of it.
 * A region that has ever had a plan assigned is kept, so the plan history stays (end the plan and
 * leave the region empty instead). Both need settings.manage and are audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const regionName = z.object({ name: z.string().trim().min(1, 'Name the region').max(60) }).strict();

async function find(context: Ctx) {
  const { id } = await context.params;
  return prisma.region.findFirst({
    where: { id, brandId: brandNow() },
    select: { id: true, name: true, _count: { select: { planAssignments: true, countries: true } } },
  });
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const region = await find(context);
  if (!region) return NextResponse.json({ error: 'Region not found' }, { status: 404 });
  const parsed = regionName.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const taken = await prisma.region.findFirst({
    where: {
      brandId: brandNow(),
      id: { not: region.id },
      name: { equals: parsed.data.name, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (taken) return NextResponse.json({ error: 'A region with that name already exists' }, { status: 409 });
  const updated = await prisma.region.update({
    where: { id: region.id },
    data: { name: parsed.data.name },
    select: { id: true, name: true },
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'region.renamed',
    objectType: 'SETTINGS',
    objectId: region.id,
    payload: { from: region.name, to: updated.name },
  });
  return NextResponse.json({ region: updated });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const region = await find(context);
  if (!region) return NextResponse.json({ error: 'Region not found' }, { status: 404 });
  if (region._count.planAssignments)
    return NextResponse.json(
      {
        error:
          'This region has had a default plan, so it is kept for the plan history. Take its countries out instead.',
      },
      { status: 409 },
    );
  await prisma.region.delete({ where: { id: region.id } });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'region.deleted',
    objectType: 'SETTINGS',
    objectId: region.id,
    payload: { name: region.name, countries: region._count.countries },
  });
  return NextResponse.json({ ok: true });
}
