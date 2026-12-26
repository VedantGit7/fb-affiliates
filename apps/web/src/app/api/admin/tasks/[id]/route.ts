/**
 * One partner task (SPEC ADM-8). PATCH (affiliates.notes): change it, complete it (status DONE)
 * or reopen it. A new reminder time sends the reminder again. DELETE: whoever made it, or someone
 * with affiliates.manage (audited).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { assigneeProblem, presentTask, reminderProblem, taskSelect, taskUpdate } from '@/lib/notes';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function load(request: NextRequest, context: Ctx) {
  const { id } = await context.params;
  const task = await prisma.partnerTask.findUnique({ where: { id } });
  if (!task) return { error: NextResponse.json({ error: 'Task not found' }, { status: 404 }) } as const;
  const outside = await denyOutOfScope(request, task.affiliateId);
  if (outside) return { error: outside } as const;
  return { task, me: staffContext(request)?.userId ?? null } as const;
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'affiliates.notes');
  if (denied) return denied;
  const found = await load(request, context);
  if ('error' in found) return found.error;
  const { task, me } = found;
  const parsed = taskUpdate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const t = parsed.data;
  const dueAt = t.dueAt !== undefined ? t.dueAt : task.dueAt;
  const remindAt = t.remindAt !== undefined ? t.remindAt : task.remindAt;
  const problem =
    reminderProblem(dueAt, remindAt) ??
    (t.assigneeId !== undefined && t.assigneeId !== task.assigneeId
      ? await assigneeProblem(task.affiliateId, t.assigneeId)
      : null);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const remindChanged =
    t.remindAt !== undefined && (t.remindAt?.getTime() ?? null) !== (task.remindAt?.getTime() ?? null);
  const updated = await prisma.partnerTask.update({
    where: { id: task.id },
    data: {
      ...(t.title !== undefined && { title: t.title }),
      ...(t.details !== undefined && { details: t.details || null }),
      ...(t.dueAt !== undefined && { dueAt: t.dueAt }),
      ...(t.remindAt !== undefined && { remindAt: t.remindAt }),
      ...(remindChanged && { remindedAt: null }),
      ...(t.assigneeId !== undefined && { assigneeId: t.assigneeId }),
      ...(t.status === 'DONE' &&
        task.status !== 'DONE' && { status: 'DONE', completedAt: new Date(), completedById: me }),
      ...(t.status === 'OPEN' &&
        task.status !== 'OPEN' && { status: 'OPEN', completedAt: null, completedById: null }),
    },
    select: taskSelect,
  });
  return NextResponse.json({ task: presentTask(updated) });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'affiliates.notes');
  if (denied) return denied;
  const found = await load(request, context);
  if ('error' in found) return found.error;
  const { task, me } = found;
  if (task.createdById !== me && !can(request, 'affiliates.manage'))
    return NextResponse.json(
      { error: 'Only the person who made a task, or a partner admin, can delete it' },
      { status: 403 },
    );
  await prisma.partnerTask.delete({ where: { id: task.id } });
  await logAuditAction({
    request,
    actorId: me ?? 'unknown',
    action: 'partner.task_deleted',
    objectType: 'AFFILIATE',
    objectId: task.affiliateId,
    payload: { taskId: task.id, title: task.title, status: task.status },
  });
  return NextResponse.json({ ok: true });
}
