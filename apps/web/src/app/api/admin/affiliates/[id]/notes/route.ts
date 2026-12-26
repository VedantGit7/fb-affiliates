/**
 * A partner's notes and tasks for the Notes tab (SPEC ADM-8, ADM-3). Staff only.
 * GET (affiliates.view): pinned notes first, then newest; open tasks by due date, then done ones;
 * who tasks can be given to. POST (affiliates.notes): a new note.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { assignableStaff, noteInput, noteSelect, presentTask, taskSelect } from '@/lib/notes';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  if (!(await prisma.affiliate.findUnique({ where: { id }, select: { id: true } })))
    return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const [notes, open, done, staff] = await Promise.all([
    prisma.partnerNote.findMany({
      where: { affiliateId: id },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      select: noteSelect,
    }),
    prisma.partnerTask.findMany({
      where: { affiliateId: id, status: 'OPEN' },
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      take: 200,
      select: taskSelect,
    }),
    prisma.partnerTask.findMany({
      where: { affiliateId: id, status: 'DONE' },
      orderBy: { completedAt: 'desc' },
      take: 50,
      select: taskSelect,
    }),
    can(request, 'affiliates.notes') ? assignableStaff(id) : [],
  ]);
  const now = new Date();
  return NextResponse.json({
    notes,
    tasks: [...open, ...done].map((t) => presentTask(t, now)),
    staff,
    me: staffContext(request)?.userId ?? null,
    can: { write: can(request, 'affiliates.notes'), manage: can(request, 'affiliates.manage') },
  });
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.notes');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  if (!(await prisma.affiliate.findUnique({ where: { id }, select: { id: true } })))
    return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const parsed = noteInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const note = await prisma.partnerNote.create({
    data: {
      affiliateId: id,
      authorId: staffContext(request)?.userId ?? null,
      body: parsed.data.body,
      pinned: parsed.data.pinned ?? false,
    },
    select: noteSelect,
  });
  return NextResponse.json({ note }, { status: 201 });
}
