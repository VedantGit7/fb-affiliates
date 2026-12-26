/**
 * Deciding a plan change (SPEC COM-13): approve (apply it) or reject, by someone with
 * plans.approve who did not ask for it; or cancel it, by the person who asked.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { notifyPlanChange } from '@/lib/notify';
import { requirePermission, staffContext } from '@/lib/permissions';
import { cancelChange, decideChange, PlanChangeError, presentRequest } from '@/lib/plan-changes';
import { presentPlan } from '@/lib/plans';

type Ctx = { params: Promise<{ id: string }> };

const schema = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT']),
    note: z.string().trim().max(1000).nullish(),
  })
  .strict()
  .refine((d) => d.decision === 'APPROVE' || !!d.note, { message: 'Say why it is rejected' });

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.approve');
  if (denied) return denied;
  const staff = staffContext(request);
  if (!staff) return NextResponse.json({ error: 'Staff only' }, { status: 403 });
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  try {
    const { request: r, plan } = await decideChange({ id, staffId: staff.userId, ...parsed.data });
    const out = presentRequest(r, staff.userId);
    await logAuditAction({
      request,
      actorId: staff.userId,
      action: parsed.data.decision === 'APPROVE' ? 'plan.change_approved' : 'plan.change_rejected',
      objectType: 'plan_change_request',
      objectId: id,
      payload: {
        action: r.action,
        planId: plan?.id ?? r.planId,
        requestedBy: r.requestedById,
        note: parsed.data.note ?? null,
        ...(plan && { version: plan.version }),
      },
    });
    // The plan's own trail: what changed, and who approved it
    if (plan)
      await logAuditAction({
        request,
        actorId: staff.userId,
        action: r.action === 'CREATE' ? 'plan.create' : 'plan.update',
        objectType: 'commission_plan',
        objectId: plan.id,
        payload: {
          changed: out.changes.map((c) => c.field),
          version: plan.version,
          approvedRequest: id,
          requestedBy: r.requestedById,
        },
      });
    await notifyPlanChange({ ...out, requestedById: r.requestedById }, staff.userId);
    return NextResponse.json({ request: out, plan: plan ? presentPlan(plan) : null });
  } catch (e) {
    if (e instanceof PlanChangeError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  if (!staff) return NextResponse.json({ error: 'Staff only' }, { status: 403 });
  const { id } = await params;
  try {
    const r = await cancelChange(id, staff.userId);
    await logAuditAction({
      request,
      actorId: staff.userId,
      action: 'plan.change_cancelled',
      objectType: 'plan_change_request',
      objectId: id,
      payload: { action: r.action, planId: r.planId },
    });
    return NextResponse.json({ request: presentRequest(r, staff.userId) });
  } catch (e) {
    if (e instanceof PlanChangeError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
