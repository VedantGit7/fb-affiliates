/** Takes scheduled news back to a draft, or stops news that is being sent (COMM-2). */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { mineOnly, stopBroadcast } from '@/lib/broadcasts';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'broadcasts.send');
  if (denied) return denied;
  const { id } = await params;
  const b = await prisma.broadcast.findFirst({
    where: { id, ...(await mineOnly(request)) },
    select: { name: true },
  });
  if (!b) return NextResponse.json({ error: 'News not found' }, { status: 404 });
  const r = await stopBroadcast(id);
  if (!r) return NextResponse.json({ error: 'There is nothing left to stop' }, { status: 409 });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'broadcast.cancel',
    objectType: 'broadcast',
    objectId: id,
    payload: { name: b.name, ...r },
  });
  return NextResponse.json(r);
}
