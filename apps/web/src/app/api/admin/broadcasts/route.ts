/** Partner news (COMM-2). GET: what was written and how it went. POST: a new draft. */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { broadcastInput, checkBroadcast, listBroadcasts } from '@/lib/broadcasts';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'broadcasts.view');
  if (denied) return denied;
  return NextResponse.json({
    broadcasts: await listBroadcasts(request),
    // Whether the list is only one's own
    limited: (await visibleAffiliateIds(request)) !== null,
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'broadcasts.send');
  if (denied) return denied;
  const parsed = broadcastInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const r = checkBroadcast(parsed.data);
  if ('error' in r) return NextResponse.json(r, { status: 400 });
  const actorId = staffContext(request)?.userId ?? null;
  const b = await prisma.broadcast.create({
    data: { ...r.data, createdById: actorId },
    select: { id: true },
  });
  await logAuditAction({
    request,
    actorId: actorId ?? 'unknown',
    action: 'broadcast.create',
    objectType: 'broadcast',
    objectId: b.id,
    payload: { name: r.data.name },
  });
  return NextResponse.json(b, { status: 201 });
}
