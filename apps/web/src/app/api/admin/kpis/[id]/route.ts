/**
 * One formula KPI: change it, or archive it (a KPI is never deleted, so reports and audit entries
 * that name it stay readable). The key never changes. A KPI that a plan or another KPI uses cannot
 * be archived.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { KIND_TO_DB, kpiUpdateSchema, plansUsingKpi, presentKpi, problemAfter } from '@/lib/kpi-dictionary';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const { id } = await params;
  const parsed = kpiUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { error: issue?.message ?? 'Invalid KPI', field: issue?.path.join('.') },
      { status: 400 },
    );
  }
  const patch = parsed.data;
  const current = await prisma.kpiDefinition.findUnique({ where: { id } });
  if (!current) return NextResponse.json({ error: 'KPI not found' }, { status: 404 });

  const status = patch.status ?? current.status;
  const active = (
    await prisma.kpiDefinition.findMany({
      where: { brandId: current.brandId, status: 'ACTIVE' },
      select: { key: true, formula: true },
    })
  ).filter((d) => d.key !== current.key);
  if (status === 'ARCHIVED' && current.status === 'ACTIVE') {
    const plans = await plansUsingKpi(prisma, current.key, current.brandId);
    if (plans.length)
      return NextResponse.json(
        { error: `Plan “${plans[0]}” uses this KPI. Take it out of the plan first.` },
        { status: 409 },
      );
  }
  const problem = problemAfter(current.status === 'ACTIVE' ? [...active, current] : active, {
    key: current.key,
    formula: status === 'ACTIVE' ? (patch.formula ?? current.formula) : null,
  });
  if (problem)
    return NextResponse.json(
      { error: status === 'ARCHIVED' ? `Another KPI uses this one: ${problem}` : problem, field: 'formula' },
      { status: status === 'ARCHIVED' ? 409 : 400 },
    );

  const row = await prisma.kpiDefinition.update({
    where: { id },
    data: {
      ...(patch.label !== undefined && { label: patch.label }),
      ...(patch.description !== undefined && { description: patch.description || null }),
      ...(patch.kind !== undefined && { kind: KIND_TO_DB[patch.kind] }),
      ...(patch.formula !== undefined && { formula: patch.formula }),
      ...(patch.partner !== undefined && { partner: patch.partner }),
      ...(patch.status !== undefined && { status: patch.status }),
    },
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? null,
    action: patch.status === 'ARCHIVED' ? 'kpi.archived' : 'kpi.updated',
    objectType: 'kpi_definition',
    objectId: row.id,
    payload: {
      key: row.key,
      changed: Object.keys(patch),
      ...(patch.formula !== undefined && { formula: { from: current.formula, to: row.formula } }),
    },
  });
  return NextResponse.json({ kpi: presentKpi(row) });
}
