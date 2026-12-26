/**
 * One IB plan (SPEC IB-1): GET with every version and its assignments; PATCH renames it, changes
 * its hold period or archives it. Archiving ends its assignments now and removes those not yet
 * started, so it pays nothing from then on and earlier days stay as paid; restoring does not
 * bring them back. plans.manage, audited. Rates change by adding a version, never by editing one.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import {
  badRequest,
  ibAssignmentInclude,
  ibPlanInclude,
  presentIbAssignment,
  presentIbPlan,
  updateIbPlanSchema,
} from '@/lib/ib-plans';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await context.params;
  const plan = await prisma.ibPlan.findFirst({
    where: { id, brandId: brandNow() },
    include: ibPlanInclude,
  });
  if (!plan) return NextResponse.json({ error: 'IB plan not found' }, { status: 404 });
  // Programme-wide assignments only; a partner's own are on the assignments list (data scope)
  const assignments = await prisma.ibAssignment.findMany({
    where: { planId: plan.id, affiliateId: null, campaignId: null },
    include: ibAssignmentInclude,
    orderBy: { effectiveFrom: 'desc' },
    take: 200,
  });
  const now = new Date();
  return NextResponse.json({
    plan: presentIbPlan(plan, now),
    assignments: assignments.map((a) => presentIbAssignment(a, now)),
  });
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await context.params;
  const plan = await prisma.ibPlan.findFirst({ where: { id, brandId: brandNow() } });
  if (!plan) return NextResponse.json({ error: 'IB plan not found' }, { status: 404 });
  const parsed = updateIbPlanSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const p = parsed.data;
  if (p.name && p.name.toLowerCase() !== plan.name.toLowerCase()) {
    const taken = await prisma.ibPlan.findFirst({
      where: {
        brandId: brandNow(),
        id: { not: plan.id },
        name: { equals: p.name, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (taken)
      return NextResponse.json({ error: 'An IB plan with that name already exists' }, { status: 409 });
  }
  const archiving = p.status === 'ARCHIVED' && plan.status === 'ACTIVE';
  const now = new Date();
  const [updated, removed, ended] = await prisma.$transaction(async (tx) => {
    const u = await tx.ibPlan.update({
      where: { id: plan.id },
      data: {
        ...(p.name !== undefined && { name: p.name }),
        ...(p.description !== undefined && { description: p.description }),
        ...(p.holdDays !== undefined && { holdDays: p.holdDays }),
        ...(p.status !== undefined && { status: p.status }),
      },
      include: ibPlanInclude,
    });
    if (!archiving) return [u, 0, 0] as const;
    const r = await tx.ibAssignment.deleteMany({ where: { planId: plan.id, effectiveFrom: { gt: now } } });
    const e = await tx.ibAssignment.updateMany({
      where: { planId: plan.id, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
      data: { effectiveTo: now },
    });
    return [u, r.count, e.count] as const;
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action:
      p.status && p.status !== plan.status
        ? `ib_plan.${p.status === 'ARCHIVED' ? 'archive' : 'restore'}`
        : 'ib_plan.update',
    objectType: 'ib_plan',
    objectId: plan.id,
    payload: {
      before: {
        name: plan.name,
        description: plan.description,
        holdDays: plan.holdDays,
        status: plan.status,
      },
      after: p,
      ...(archiving && { assignmentsEnded: ended, upcomingRemoved: removed }),
    },
  });
  return NextResponse.json({
    plan: presentIbPlan(updated),
    assignmentsEnded: ended,
    upcomingRemoved: removed,
  });
}
