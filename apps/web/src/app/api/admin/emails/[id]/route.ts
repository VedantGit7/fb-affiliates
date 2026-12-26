/** Sends a failed email again (staff "Send again"). Security emails are never stored, so never resent. */
import { deliverEmail, resendEmail } from '@fb/mail';
import { NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'emails.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const msg = await prisma.emailMessage.findUnique({ where: { id }, select: { affiliateId: true } });
  const visible = await visibleAffiliateIds(request);
  if (!msg || (visible && !inScope(visible, msg.affiliateId)))
    return NextResponse.json({ error: 'Email not found' }, { status: 404 });
  if (!(await resendEmail(prisma, id)))
    return NextResponse.json({ error: 'Only failed emails can be sent again' }, { status: 409 });
  const result = await deliverEmail(prisma, id);
  await logAuditAction({
    request,
    action: 'email.resent',
    objectType: 'email_message',
    objectId: id,
    payload: { status: result?.status ?? 'QUEUED' },
  });
  return NextResponse.json({ result: result ?? { id, status: 'QUEUED' } });
}
