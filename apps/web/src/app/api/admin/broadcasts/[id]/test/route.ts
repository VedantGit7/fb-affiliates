/** Sends a piece of partner news to the signed-in staff member's own address, and nobody else. */
import { sendWithProviders } from '@fb/mail';
import { parseBroadcastContent } from '@fb/shared/broadcasts';
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from '@/lib/brand-context';
import { mineOnly, previewBroadcast } from '@/lib/broadcasts';
import { limitByKey } from '@/lib/limits';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'broadcasts.send');
  if (denied) return denied;
  const userId = staffContext(request)?.userId ?? '';
  const b = await prisma.broadcast.findFirst({
    where: { id: (await params).id, ...(await mineOnly(request)) },
    select: { content: true, actionUrl: true },
  });
  if (!b) return NextResponse.json({ error: 'News not found' }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { locale?: unknown } | null;
  const parsed = parseBroadcastContent(b.content, b.actionUrl);
  if ('error' in parsed) return NextResponse.json(parsed, { status: 400 });
  const limited = await limitByKey(userId, 'testEmail', 'Too many test emails. Try again in a few minutes.');
  if (limited) return limited;
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const r = previewBroadcast(parsed.content, b.actionUrl, String(body?.locale ?? 'en'));
  const sent = await sendWithProviders(
    prisma,
    { to: me.email, subject: `[Test] ${r.subject}`, html: r.html, text: r.text },
    { brandId: brandNow() },
  );
  if (!sent.ok)
    return NextResponse.json({ error: `Not sent: ${sent.error ?? 'no transport'}` }, { status: 502 });
  return NextResponse.json({ ok: true, to: me.email, logged: sent.transport === 'log' });
}
