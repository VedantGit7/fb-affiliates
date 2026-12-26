/**
 * A new task on a partner (SPEC ADM-8; affiliates.notes). Given to a staff member who can see the
 * partner (or to nobody, then the reminder goes to whoever made it).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { assigneeProblem, presentTask, reminderProblem, taskInput, taskSelect } from '@/lib/notes';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.notes');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  if (!(await prisma.affiliate.findUnique({ where: { id }, select: { id: true } })))
    return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const parsed = taskInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const t = parsed.data;
  const problem = reminderProblem(t.dueAt, t.remindAt) ?? (await assigneeProblem(id, t.assigneeId));
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const task = await prisma.partnerTask.create({
    data: {
      affiliateId: id,
      title: t.title,
      details: t.details || null,
      dueAt: t.dueAt ?? null,
      remindAt: t.remindAt ?? null,
      assigneeId: t.assigneeId ?? null,
      createdById: staffContext(request)?.userId ?? null,
    },
    select: taskSelect,
  });
  return NextResponse.json({ task: presentTask(task) }, { status: 201 });
}
