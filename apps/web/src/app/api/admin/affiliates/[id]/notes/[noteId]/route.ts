/**
 * One note on a partner (SPEC ADM-8). PATCH (affiliates.notes): its author changes the text;
 * anyone who writes notes pins or unpins it. DELETE: its author, or someone with
 * affiliates.manage (audited, without the text).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { noteSelect, noteUpdate } from '@/lib/notes';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string; noteId: string }> };

async function load(request: NextRequest, context: Ctx) {
  const { id, noteId } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return { error: outside } as const;
  const note = await prisma.partnerNote.findFirst({
    where: { id: noteId, affiliateId: id },
    select: { id: true, authorId: true, affiliateId: true, body: true },
  });
  if (!note) return { error: NextResponse.json({ error: 'Note not found' }, { status: 404 }) } as const;
  return { note, me: staffContext(request)?.userId ?? null } as const;
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'affiliates.notes');
  if (denied) return denied;
  const found = await load(request, context);
  if ('error' in found) return found.error;
  const parsed = noteUpdate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { body, pinned } = parsed.data;
  if (body !== undefined && found.note.authorId !== found.me)
    return NextResponse.json({ error: 'Only the person who wrote a note can change it' }, { status: 403 });
  const note = await prisma.partnerNote.update({
    where: { id: found.note.id },
    data: {
      ...(pinned !== undefined && { pinned }),
      ...(body !== undefined && body !== found.note.body && { body, editedAt: new Date() }),
    },
    select: noteSelect,
  });
  return NextResponse.json({ note });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'affiliates.notes');
  if (denied) return denied;
  const found = await load(request, context);
  if ('error' in found) return found.error;
  if (found.note.authorId !== found.me && !can(request, 'affiliates.manage'))
    return NextResponse.json(
      { error: 'Only the person who wrote a note, or a partner admin, can delete it' },
      { status: 403 },
    );
  await prisma.partnerNote.delete({ where: { id: found.note.id } });
  await logAuditAction({
    request,
    actorId: found.me ?? 'unknown',
    action: 'partner.note_deleted',
    objectType: 'AFFILIATE',
    objectId: found.note.affiliateId,
    payload: { noteId: found.note.id, authorId: found.note.authorId, length: found.note.body.length },
  });
  return NextResponse.json({ ok: true });
}
