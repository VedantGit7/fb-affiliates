/**
 * The partners' Telegram bot (BEY-16). GET: its name and how many partners connected it, never the
 * token. PUT: save the token, switch it on or off. POST: check it. DELETE: remove it and every
 * partner's connection.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { checkTelegram, removeTelegram, saveTelegram, telegramInput, telegramView } from '@/lib/telegram-bot';

const audit = (request: NextRequest, action: string, payload: object) =>
  logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action,
    objectType: 'brand',
    objectId: 'telegram_bot',
    payload: payload as Record<string, unknown>,
  });

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  return NextResponse.json(await telegramView());
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const parsed = telegramInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const r = await saveTelegram(parsed.data);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
  await audit(request, 'telegram_bot.update', {
    before: r.before,
    after: r.after,
    enabled: parsed.data.enabled,
    tokenChanged: !!parsed.data.token,
  });
  return NextResponse.json({ ...(await telegramView()), changedBot: r.changedBot });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  return NextResponse.json(await checkTelegram());
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const username = await removeTelegram();
  if (!username) return NextResponse.json({ error: 'There is no bot to remove' }, { status: 404 });
  await audit(request, 'telegram_bot.remove', { before: username });
  return NextResponse.json(await telegramView());
}
