/**
 * A partner's Telegram (BEY-16). POST gives a link that connects the chat it is opened in; DELETE
 * disconnects. Both are refused while staff are signed in as the partner (lib/impersonation.ts).
 */
import { NextResponse } from 'next/server';
import { workInBrand } from '@/lib/current-brand';
import { limitByKey } from '@/lib/limits';
import { me } from '@/lib/notifications';
import { disconnectTelegram, telegramConnectLink } from '@/lib/telegram-bot';

export async function POST(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  if (m.audience !== 'partner')
    return NextResponse.json({ error: 'The Telegram bot is for partners' }, { status: 403 });
  const limited = await limitByKey(m.userId, 'telegramConnect');
  if (limited) return limited;
  const link = await telegramConnectLink(m.userId);
  if (!link) return NextResponse.json({ error: 'The Telegram bot is not switched on' }, { status: 409 });
  return NextResponse.json(link, { headers: { 'Cache-Control': 'no-store' } });
}

export async function DELETE(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  return NextResponse.json({ removed: await disconnectTelegram(m.userId) });
}
