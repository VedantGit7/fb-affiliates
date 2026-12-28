/**
 * Sends one system email, filled with sample data, to the signed-in staff member's own address,
 * to check delivery and how it looks in a real inbox. It cannot be sent to anyone else.
 */
import { emailWording, renderTemplate, sendWithProviders, template } from '@fb/mail';
import { isEmailLanguage } from '@fb/shared/notifications';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { limitByKey } from '@/lib/limits';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const Body = z.object({ kind: z.string().max(60), locale: z.string().max(8).optional() });

export async function POST(request: Request) {
  const denied = requirePermission(request, 'emails.manage');
  if (denied) return denied;
  const userId = request.headers.get(USER_ID_HEADER) ?? '';
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !template(parsed.data.kind))
    return NextResponse.json({ error: 'Choose an email to send' }, { status: 400 });
  const limited = await limitByKey(userId, 'testEmail', 'Too many test emails. Try again in a few minutes.');
  if (limited) return limited;

  const me = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const locale = parsed.data.locale && isEmailLanguage(parsed.data.locale) ? parsed.data.locale : 'en';
  const r = renderTemplate(parsed.data.kind, undefined, await emailWording(prisma, parsed.data.kind, locale));
  const result = await sendWithProviders(
    prisma,
    { to: me.email, subject: `[Test] ${r.subject}`, html: r.html, text: r.text },
    { brandId: brandNow() },
  );
  await logAuditAction({
    request,
    action: 'email.test_sent',
    objectType: 'email_template',
    objectId: parsed.data.kind,
    payload: { ok: result.ok, transport: result.transport, locale },
  });
  if (!result.ok)
    return NextResponse.json({ error: `Not sent: ${result.error ?? 'no transport'}` }, { status: 424 });
  return NextResponse.json({
    ok: true,
    to: me.email,
    transport: result.transport,
    // With no mail server set up, emails are only written to the server log
    logged: result.transport === 'log',
  });
}
