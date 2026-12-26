/**
 * One piece of partner news (COMM-2). GET: its text, segment and results. PUT and DELETE: only
 * while it is a draft; what was sent stays as it was.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { broadcastInput, checkBroadcast, getBroadcast, mineOnly } from '@/lib/broadcasts';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: 'News not found' }, { status: 404 });
const notDraft = () =>
  NextResponse.json({ error: 'Only a draft can be changed or deleted' }, { status: 409 });

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'broadcasts.view');
  if (denied) return denied;
  const b = await getBroadcast(request, (await params).id);
  return b ? NextResponse.json(b) : notFound();
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'broadcasts.send');
  if (denied) return denied;
  const { id } = await params;
  const parsed = broadcastInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const r = checkBroadcast(parsed.data);
  if ('error' in r) return NextResponse.json(r, { status: 400 });
  const mine = { id, ...(await mineOnly(request)) };
  if (!(await prisma.broadcast.count({ where: mine }))) return notFound();
  const saved = await prisma.broadcast.updateMany({ where: { ...mine, status: 'DRAFT' }, data: r.data });
  return saved.count ? NextResponse.json({ id }) : notDraft();
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'broadcasts.send');
  if (denied) return denied;
  const { id } = await params;
  const mine = { id, ...(await mineOnly(request)) };
  const old = await prisma.broadcast.findFirst({ where: mine, select: { name: true } });
  if (!old) return notFound();
  const gone = await prisma.broadcast.deleteMany({ where: { ...mine, status: 'DRAFT' } });
  if (!gone.count) return notDraft();
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'broadcast.delete',
    objectType: 'broadcast',
    objectId: id,
    payload: { name: old.name },
  });
  return NextResponse.json({ ok: true });
}
