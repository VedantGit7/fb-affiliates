/**
 * Slack and Discord channels for staff alerts (BEY-16). GET: the channels, never their addresses.
 * POST: add one. Alerts name partners, whoever they belong to, so this needs every partner.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { addChannel, listChannels, newChannel } from '@/lib/alert-channels';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  const limited = await requireFullScope(request);
  if (limited) return limited;
  return NextResponse.json(await listChannels());
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const limited = await requireFullScope(request);
  if (limited) return limited;
  const parsed = newChannel.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const actorId = staffContext(request)?.userId ?? null;
  const r = await addChannel(parsed.data, actorId);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
  const { url: _, ...shown } = parsed.data;
  await logAuditAction({
    request,
    actorId: actorId ?? 'unknown',
    action: 'alert_channel.create',
    objectType: 'alert_channel',
    objectId: r.id,
    payload: shown,
  });
  return NextResponse.json(r, { status: 201 });
}
