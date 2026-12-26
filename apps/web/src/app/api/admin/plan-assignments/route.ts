/**
 * Plan assignments (SPEC COM-5, COM-6): who gets which plan, from when. A new assignment ends the
 * one in force for the same target at its start date; history is kept, never deleted.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { targetOutOfScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { assignmentInclude, createAssignmentSchema, presentAssignment, targetWhere } from '@/lib/plans';
import { createPlanAssignment, resolveTarget } from '@/lib/plans-db';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const sp = request.nextUrl.searchParams;
  const now = new Date();
  const current = sp.get('state') !== 'all';
  // Staff with a data scope see programme-wide assignments and those of their partners only
  const ids = await visibleAffiliateIds(request);
  const rows = await prisma.planAssignment.findMany({
    where: {
      plan: { brandId: brandNow() },
      ...(sp.get('planId') && { planId: sp.get('planId') as string }),
      AND: [
        // One partner's own assignments and their campaigns' (the partner page)
        ...(sp.get('affiliateId')
          ? [
              {
                OR: [
                  { affiliateId: sp.get('affiliateId') as string },
                  { campaign: { affiliateId: sp.get('affiliateId') as string } },
                ],
              },
            ]
          : []),
        ...(ids
          ? [
              {
                OR: [
                  { affiliateId: null, campaignId: null },
                  { affiliateId: { in: ids } },
                  { campaign: { affiliateId: { in: ids } } },
                ],
              },
            ]
          : []),
      ],
      ...(current && { OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] }),
    },
    include: assignmentInclude,
    orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    take: 500,
  });
  return NextResponse.json({ assignments: rows.map((a) => presentAssignment(a, now)) });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = createAssignmentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const a = parsed.data;
  const plan = await prisma.commissionPlan.findFirst({ where: { id: a.planId, brandId: brandNow() } });
  if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
  if (plan.status !== 'ACTIVE') return NextResponse.json({ error: 'The plan is archived' }, { status: 409 });
  const target = await resolveTarget(a.target, a.targetId);
  if ('error' in target) return NextResponse.json({ error: target.error }, { status: 400 });
  const outside = await targetOutOfScope(request, a.target, target.id);
  if (outside) return outside;
  const where = targetWhere(a.target, target.id);

  const result = await createPlanAssignment({
    planId: a.planId,
    where,
    effectiveFrom: a.effectiveFrom,
    appliesToExisting: a.appliesToExisting,
    staffId: staff?.userId ?? null,
  });
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 409 });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'plan_assignment.create',
    objectType: 'plan_assignment',
    objectId: result.created.id,
    payload: {
      planId: a.planId,
      target: a.target,
      targetId: target.id,
      effectiveFrom: a.effectiveFrom,
      ended: result.ended.map((e) => e.id),
    },
  });
  return NextResponse.json(
    { assignment: presentAssignment(result.created), ended: result.ended.map((e) => e.id) },
    { status: 201 },
  );
}
