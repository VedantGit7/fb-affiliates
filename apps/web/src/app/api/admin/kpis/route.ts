/**
 * The KPI dictionary (SPEC COM-16): the built-in KPIs (the report measures) and staff's formula
 * KPIs. List and add.
 */
import { BUILTIN_KPI_KEYS, BUILTIN_KPIS, checkFormulaKpis } from '@fb/shared/kpi';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { KIND_TO_DB, kpiCreateSchema, plansUsingKpi, presentKpi, problemAfter } from '@/lib/kpi-dictionary';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const rows = await prisma.kpiDefinition.findMany({
    where: { brandId: brandNow() },
    orderBy: [{ status: 'asc' }, { key: 'asc' }],
  });
  const checked = checkFormulaKpis(rows.filter((r) => r.status === 'ACTIVE'));
  const formulas = await Promise.all(
    rows.map(async (r) => {
      const usedBy = [
        ...(await plansUsingKpi(prisma, r.key)).map((name) => `plan “${name}”`),
        ...rows
          .filter(
            (o) => o.status === 'ACTIVE' && o.key !== r.key && new RegExp(`\\b${r.key}\\b`).test(o.formula),
          )
          .map((o) => `KPI ${o.key}`),
      ];
      return {
        ...presentKpi(r, r.status === 'ACTIVE' ? (checked.errors[r.key] ?? null) : null),
        usedBy,
      };
    }),
  );
  return NextResponse.json({ builtin: BUILTIN_KPIS, formulas });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const parsed = kpiCreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { error: issue?.message ?? 'Invalid KPI', field: issue?.path.join('.') },
      { status: 400 },
    );
  }
  const k = parsed.data;
  if (BUILTIN_KPI_KEYS.has(k.key))
    return NextResponse.json({ error: `“${k.key}” is a built-in KPI`, field: 'key' }, { status: 409 });
  const existing = await prisma.kpiDefinition.findUnique({
    where: { brandId_key: { brandId: brandNow(), key: k.key } },
  });
  if (existing)
    return NextResponse.json(
      {
        error: `The key “${k.key}” is taken${existing.status === 'ARCHIVED' ? ' by an archived KPI' : ''}`,
        field: 'key',
      },
      { status: 409 },
    );
  const active = await prisma.kpiDefinition.findMany({
    where: { brandId: brandNow(), status: 'ACTIVE' },
    select: { key: true, formula: true },
  });
  const problem = problemAfter(active, { key: k.key, formula: k.formula });
  if (problem) return NextResponse.json({ error: problem, field: 'formula' }, { status: 400 });

  const staff = staffContext(request);
  const row = await prisma.kpiDefinition.create({
    data: {
      brandId: brandNow(),
      key: k.key,
      label: k.label,
      description: k.description || null,
      kind: KIND_TO_DB[k.kind],
      formula: k.formula,
      partner: k.partner,
      createdById: staff?.userId ?? null,
    },
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? null,
    action: 'kpi.created',
    objectType: 'kpi_definition',
    objectId: row.id,
    payload: { key: row.key, formula: row.formula, kind: k.kind, partner: row.partner },
  });
  return NextResponse.json({ kpi: presentKpi(row) }, { status: 201 });
}
