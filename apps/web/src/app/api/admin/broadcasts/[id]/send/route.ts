/**
 * Sends a draft to its segment, now or at a time (COMM-2). The worker works out who is in the
 * segment when it starts, within what the person who pressed Send may see then.
 */
import { parseSegment } from '@fb/shared/broadcasts';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { checkBroadcast, countAudience, mineOnly } from '@/lib/broadcasts';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const body = z.object({
  /** Left out: now */
  at: z.iso
    .datetime({ offset: true })
    .transform((v) => new Date(v))
    .nullable()
    .default(null),
});
const YEAR_MS = 365 * 86_400_000;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'broadcasts.send');
  if (denied) return denied;
  const { id } = await params;
  const parsed = body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Choose a date and time' }, { status: 400 });
  const now = Date.now();
  const { at } = parsed.data;
  if (at && at.getTime() < now - 60_000)
    return NextResponse.json({ error: 'This time is in the past' }, { status: 400 });
  if (at && at.getTime() > now + YEAR_MS)
    return NextResponse.json({ error: 'Choose a time within a year' }, { status: 400 });
  const where = { id, ...(await mineOnly(request)) };
  const b = await prisma.broadcast.findFirst({ where });
  if (!b) return NextResponse.json({ error: 'News not found' }, { status: 404 });
  if (b.status !== 'DRAFT')
    return NextResponse.json({ error: 'This was already sent or scheduled' }, { status: 409 });
  const checked = checkBroadcast(b, false);
  if ('error' in checked) return NextResponse.json(checked, { status: 400 });
  const segment = parseSegment(b.segment);
  if ('error' in segment) return NextResponse.json(segment, { status: 400 });
  const userId = staffContext(request)?.userId ?? '';
  const who = await countAudience(segment.segment, userId);
  if (!who.count && !at)
    return NextResponse.json({ error: 'No partner is in this segment now' }, { status: 400 });
  // As it was checked: someone may be saving another text at this moment
  const saved = await prisma.broadcast.updateMany({
    where: { ...where, status: 'DRAFT', updatedAt: b.updatedAt },
    data: { status: 'SCHEDULED', scheduledAt: at ?? new Date(now), sentById: userId, error: null },
  });
  if (!saved.count)
    return NextResponse.json({ error: 'It was changed just now. Check it and send again.' }, { status: 409 });
  await logAuditAction({
    request,
    actorId: userId,
    action: at ? 'broadcast.schedule' : 'broadcast.send',
    objectType: 'broadcast',
    objectId: id,
    payload: {
      name: b.name,
      at: (at ?? new Date(now)).toISOString(),
      partners: who.count,
      segment: who.text,
    },
  });
  return NextResponse.json({ ok: true, partners: who.count });
}
