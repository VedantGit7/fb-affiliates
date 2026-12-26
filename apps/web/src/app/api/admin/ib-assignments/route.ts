/**
 * IB plan assignments (SPEC IB-4): which partners, campaigns or groups are on which IB plan,
 * from when. A new one ends the one in force for the same target at its start; history is
 * kept. GET plans.view (within the data scope), POST plans.manage (audited).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { targetOutOfScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import {
  badRequest,
  createIbAssignment,
  createIbAssignmentSchema,
  ibAssignmentInclude,
  presentIbAssignment,
  resolveIbTarget,
} from '@/lib/ib-plans';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const sp = request.nextUrl.searchParams;
  const now = new Date();
  const ids = await visibleAffiliateIds(request);
  const affiliateId = sp.get('affiliateId');
  const rows = await prisma.ibAssignment.findMany({
    where: {
      brandId: brandNow(),
      ...(sp.get('planId') && { planId: sp.get('planId') as string }),
      AND: [
        ...(affiliateId ? [{ OR: [{ affiliateId }, { campaign: { affiliateId } }] }] : []),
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
      ...(sp.get('state') !== 'all' && { OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] }),
    },
    include: ibAssignmentInclude,
    orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    take: 500,
  });
  return NextResponse.json({ assignments: rows.map((a) => presentIbAssignment(a, now)) });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = createIbAssignmentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const a = parsed.data;
  const plan = await prisma.ibPlan.findFirst({ where: { id: a.planId, brandId: brandNow() } });
  if (!plan) return NextResponse.json({ error: 'IB plan not found' }, { status: 404 });
  if (plan.status !== 'ACTIVE')
    return NextResponse.json({ error: 'The IB plan is archived' }, { status: 409 });
  const target = await resolveIbTarget(a.target, a.targetId);
  if ('error' in target) return NextResponse.json({ error: target.error }, { status: 400 });
  const outside = await targetOutOfScope(request, a.target, target.id);
  if (outside) return outside;
  const result = await createIbAssignment({
    planId: plan.id,
    target: a.target,
    targetId: target.id,
    effectiveFrom: a.effectiveFrom,
    staffId: staff?.userId ?? null,
  });
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 409 });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'ib_assignment.create',
    objectType: 'ib_assignment',
    objectId: result.created.id,
    payload: {
      planId: plan.id,
      target: a.target,
      targetId: target.id,
      effectiveFrom: a.effectiveFrom,
      ended: result.ended,
    },
  });
  return NextResponse.json(
    { assignment: presentIbAssignment(result.created), ended: result.ended },
    { status: 201 },
  );
}
