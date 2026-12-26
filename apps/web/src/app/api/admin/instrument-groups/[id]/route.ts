/**
 * One instrument group (SPEC IB-3). PATCH changes its name or symbols (from then on, and in a
 * recalculation); DELETE only when no IB plan version names it. plans.manage, audited.
 */
import { ibGroupIds, readIbRecords } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { badRequest, instrumentGroupSchema } from '@/lib/ib-plans';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function find(context: Ctx) {
  const { id } = await context.params;
  return prisma.instrumentGroup.findFirst({ where: { id, brandId: brandNow() } });
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const group = await find(context);
  if (!group) return NextResponse.json({ error: 'Instrument group not found' }, { status: 404 });
  const parsed = instrumentGroupSchema.partial().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const g = parsed.data;
  if (g.name && g.name.toLowerCase() !== group.name.toLowerCase()) {
    const taken = await prisma.instrumentGroup.findFirst({
      where: {
        brandId: brandNow(),
        id: { not: group.id },
        name: { equals: g.name, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (taken) return NextResponse.json({ error: 'A group with that name already exists' }, { status: 409 });
  }
  const updated = await prisma.instrumentGroup.update({ where: { id: group.id }, data: g });
  const staff = staffContext(request);
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'instrument_group.update',
    objectType: 'instrument_group',
    objectId: group.id,
    payload: { before: { name: group.name, symbols: group.symbols }, after: g },
  });
  return NextResponse.json({ group: updated });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const group = await find(context);
  if (!group) return NextResponse.json({ error: 'Instrument group not found' }, { status: 404 });
  const versions = await prisma.ibPlanVersion.findMany({
    where: { plan: { brandId: brandNow() } },
    select: { version: true, records: true, plan: { select: { name: true } } },
  });
  const using = versions.filter((v) => ibGroupIds(readIbRecords(v.records).records).includes(group.id));
  if (using.length)
    return NextResponse.json(
      {
        error: `Used by ${using.map((v) => `${v.plan.name} v${v.version}`).join(', ')}; it is kept for their history`,
      },
      { status: 409 },
    );
  await prisma.instrumentGroup.delete({ where: { id: group.id } });
  const staff = staffContext(request);
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'instrument_group.delete',
    objectType: 'instrument_group',
    objectId: group.id,
    payload: { name: group.name, symbols: group.symbols },
  });
  return NextResponse.json({ ok: true });
}
