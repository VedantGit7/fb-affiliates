/** Sends a test email to the staff member's own address through this one service (on or off). */
import { sendWithProviders } from '@fb/mail';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { limitByKey } from '@/lib/limits';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const { id } = await params;
  const userId = request.headers.get(USER_ID_HEADER) ?? '';
  const service = await prisma.mailProvider.findFirst({ where: { id, brandId: brandNow() } });
  if (!service) return NextResponse.json({ error: 'Email service not found' }, { status: 404 });
  const limited = await limitByKey(userId, 'testEmail', 'Too many test emails. Try again in a few minutes.');
  if (limited) return limited;
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const result = await sendWithProviders(
    prisma,
    {
      to: me.email,
      subject: `[Test] ${service.name} sends your email`,
      html: `<p>This test email came through <strong>${service.name.replace(/[<>&"]/g, '')}</strong> (${service.host}).</p><p>If it arrived, the service works.</p>`,
    },
    { brandId: brandNow(), onlyId: id },
  );
  await logAuditAction({
    request,
    action: 'email_service.test_sent',
    objectType: 'email_service',
    objectId: id,
    payload: { ok: result.ok },
  });
  if (!result.ok)
    return NextResponse.json({ error: `Not sent: ${result.error ?? 'no answer'}` }, { status: 502 });
  return NextResponse.json({ ok: true, to: me.email });
}
