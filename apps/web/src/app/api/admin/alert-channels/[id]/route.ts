/** One alert channel (BEY-16). PATCH: change or pause it. POST: send a test message. DELETE. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { changeChannel, channelChange, testChannel } from '@/lib/alert-channels';
import { logAuditAction } from '@/lib/audit';
import { limitByKey } from '@/lib/limits';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: 'Channel not found' }, { status: 404 });
const audit = (request: NextRequest, action: string, id: string, payload: Record<string, unknown>) =>
  logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action,
    objectType: 'alert_channel',
    objectId: id,
    payload,
  });

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const { id } = await params;
  const parsed = channelChange.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const r = await changeChannel(id, parsed.data);
  if (!r) return notFound();
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
  const { url, ...after } = parsed.data;
  await audit(request, 'alert_channel.update', id, { before: r.before, after, addressChanged: !!url });
  return NextResponse.json({ ok: true });
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const { id } = await params;
  const userId = staffContext(request)?.userId ?? '';
  const limited = await limitByKey(userId, 'alertTest', 'Too many tests. Try again in a few minutes.');
  if (limited) return limited;
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  const r = await testChannel(id, me?.name ?? 'Someone');
  return r ? NextResponse.json(r) : notFound();
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const { id } = await params;
  const old = await prisma.alertChannel.findUnique({ where: { id }, select: { kind: true, name: true } });
  if (!old) return notFound();
  await prisma.alertChannel.deleteMany({ where: { id } });
  await audit(request, 'alert_channel.delete', id, { before: old });
  return NextResponse.json({ ok: true });
}
