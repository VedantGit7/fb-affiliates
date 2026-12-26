/**
 * A new version of an IB plan (SPEC IB-1): from its date, trades are paid by its records. Earlier
 * versions are kept for history and recalculation. A date in the past changes days that may
 * already be paid: the answer says from when to recalculate. plans.manage, audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { badRequest, checkGroups, ibPlanInclude, ibVersionSchema, presentIbPlan } from '@/lib/ib-plans';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await context.params;
  const plan = await prisma.ibPlan.findFirst({ where: { id, brandId: brandNow() } });
  if (!plan) return NextResponse.json({ error: 'IB plan not found' }, { status: 404 });
  if (plan.status !== 'ACTIVE')
    return NextResponse.json({ error: 'The IB plan is archived' }, { status: 409 });
  const parsed = ibVersionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const v = parsed.data;
  const groups = await checkGroups(v.records);
  if (groups) return NextResponse.json({ error: groups }, { status: 400 });
  const created = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM ib_plans WHERE id = ${plan.id} FOR NO KEY UPDATE`;
    const last = await tx.ibPlanVersion.findFirst({
      where: { planId: plan.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    return tx.ibPlanVersion.create({
      data: {
        planId: plan.id,
        version: (last?.version ?? 0) + 1,
        effectiveFrom: v.effectiveFrom,
        note: v.note ?? null,
        records: v.records,
        createdById: staff?.userId ?? null,
      },
    });
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'ib_plan.version',
    objectType: 'ib_plan',
    objectId: plan.id,
    payload: {
      version: created.version,
      effectiveFrom: v.effectiveFrom,
      note: v.note ?? null,
      records: v.records,
    },
  });
  const full = await prisma.ibPlan.findUniqueOrThrow({ where: { id: plan.id }, include: ibPlanInclude });
  const now = new Date();
  return NextResponse.json(
    {
      plan: presentIbPlan(full, now),
      version: created.version,
      // Ended days from this date may already be paid under the old version (today is not settled yet)
      recalculateFrom:
        v.effectiveFrom.toISOString().slice(0, 10) < now.toISOString().slice(0, 10)
          ? v.effectiveFrom.toISOString().slice(0, 10)
          : null,
    },
    { status: 201 },
  );
}
