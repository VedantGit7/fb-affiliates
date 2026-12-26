/**
 * Commission plans (SPEC COM-1..20): list and create. With plan change approval on (COM-13), a new
 * plan is a request that a second person approves (202).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { notifyPlanChange } from '@/lib/notify';
import { requirePermission, staffContext } from '@/lib/permissions';
import {
  approvalRequired,
  checkCreate,
  createAuditPayload,
  createPlan,
  PlanChangeError,
  presentRequest,
  requestChange,
} from '@/lib/plan-changes';
import { createPlanSchema, planInclude, presentPlan } from '@/lib/plans';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const now = new Date();
  const [plans, active, products, groups, brand] = await Promise.all([
    prisma.commissionPlan.findMany({
      where: { brandId: brandNow() },
      include: planInclude,
      orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.planAssignment.groupBy({
      by: ['planId'],
      where: { OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
      _count: { _all: true },
    }),
    prisma.product.findMany({
      where: { brandId: brandNow() },
      select: { id: true, name: true, externalId: true, type: true, accountSize: true, active: true },
      orderBy: [{ type: 'asc' }, { accountSize: 'asc' }, { name: 'asc' }],
    }),
    prisma.partnerGroup.findMany({ where: { brandId: brandNow() }, select: { id: true, name: true } }),
    prisma.brand.findUniqueOrThrow({
      where: { id: brandNow() },
      select: { baseCurrency: true, commissionHoldDays: true, planChangeApproval: true },
    }),
  ]);
  const counts = new Map(active.map((a) => [a.planId, a._count._all]));
  return NextResponse.json({
    plans: plans.map((p) => presentPlan(p, counts.get(p.id) ?? 0)),
    products,
    groups,
    baseCurrency: brand.baseCurrency,
    defaultHoldDays: brand.commissionHoldDays,
    approvalRequired: brand.planChangeApproval,
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = createPlanSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const p = parsed.data;
  try {
    await checkCreate(p);
    if (await approvalRequired()) {
      if (!staff) return NextResponse.json({ error: 'Staff only' }, { status: 403 });
      const r = await requestChange({ action: 'CREATE', payload: p, requestedById: staff.userId });
      await logAuditAction({
        request,
        actorId: staff.userId,
        action: 'plan.change_requested',
        objectType: 'plan_change_request',
        objectId: r.id,
        payload: { action: 'CREATE', ...createAuditPayload(p) },
      });
      const out = presentRequest(r, staff.userId);
      await notifyPlanChange({ ...out, requestedById: staff.userId }, staff.userId);
      return NextResponse.json({ request: out }, { status: 202 });
    }
    const plan = await createPlan(p);
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'plan.create',
      objectType: 'commission_plan',
      objectId: plan.id,
      payload: createAuditPayload(p),
    });
    return NextResponse.json({ plan: presentPlan(plan) }, { status: 201 });
  } catch (e) {
    if (e instanceof PlanChangeError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
