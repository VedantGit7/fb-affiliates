/**
 * One commission plan: details with its assignment history, and changes (SPEC COM-1..5).
 * Every change bumps the plan version; commissions record the version they were made under.
 * Product rules sent with a change replace the plan's rules. With plan change approval on
 * (COM-13), a change is a request that a second person approves (202).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { notifyPlanChange } from '@/lib/notify';
import { requirePermission, staffContext } from '@/lib/permissions';
import {
  approvalRequired,
  checkUpdate,
  PlanChangeError,
  presentRequest,
  requestChange,
  requestInclude,
  updatePlan,
} from '@/lib/plan-changes';
import {
  assignmentInclude,
  planInclude,
  presentAssignment,
  presentPlan,
  updatePlanSchema,
} from '@/lib/plans';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const { id } = await params;
  const plan = await prisma.commissionPlan.findUnique({ where: { id }, include: planInclude });
  if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
  const [assignments, changes] = await Promise.all([
    prisma.planAssignment.findMany({
      where: { planId: id },
      include: assignmentInclude,
      orderBy: { effectiveFrom: 'desc' },
    }),
    prisma.planChangeRequest.findMany({
      where: { planId: id },
      include: requestInclude,
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
  ]);
  const now = new Date();
  const list = assignments.map((a) => presentAssignment(a, now));
  return NextResponse.json({
    plan: presentPlan(plan, list.filter((a) => a.state !== 'ENDED').length),
    assignments: list,
    changes: changes.map((r) => presentRequest(r, staffContext(request)?.userId)),
  });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const parsed = updatePlanSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const patch = parsed.data;
  try {
    await checkUpdate(id, patch);
    if (await approvalRequired()) {
      if (!staff) return NextResponse.json({ error: 'Staff only' }, { status: 403 });
      const r = await requestChange({
        action: 'UPDATE',
        planId: id,
        payload: patch,
        requestedById: staff.userId,
      });
      await logAuditAction({
        request,
        actorId: staff.userId,
        action: 'plan.change_requested',
        objectType: 'plan_change_request',
        objectId: r.id,
        payload: { action: 'UPDATE', planId: id, changed: Object.keys(patch) },
      });
      const out = presentRequest(r, staff.userId);
      await notifyPlanChange({ ...out, requestedById: staff.userId }, staff.userId);
      return NextResponse.json({ request: out }, { status: 202 });
    }
    const plan = await updatePlan(id, patch);
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'plan.update',
      objectType: 'commission_plan',
      objectId: id,
      payload: { changed: Object.keys(patch), version: plan.version },
    });
    return NextResponse.json({ plan: presentPlan(plan) });
  } catch (e) {
    if (e instanceof PlanChangeError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
