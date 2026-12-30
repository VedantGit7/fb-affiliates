/**
 * The partner's invitation (staff added them): GET says whether they have chosen a password yet
 * and, if not, when the last link was sent and until when it works; POST sends the invitation
 * again (links sent before stop working). Once they have a password, they use "Forgot password".
 */
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { inviteLinkHours } from '@/lib/invite-link';
import { hasPassword, invitationLinks, sendPartnerInvitation } from '@/lib/partner-invitation';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('affiliates');

async function partner(id: string) {
  return prisma.affiliate.findUnique({
    where: { id },
    select: { id: true, user: { select: { id: true, email: true, status: true } } },
  });
}

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const a = await partner(id);
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const accepted = await hasPassword(a.user.id);
  const link = accepted ? null : ((await invitationLinks([a.user.id])).get(a.user.id) ?? null);
  return NextResponse.json({
    accepted,
    sentAt: link?.sentAt ?? null,
    expiresAt: link?.expiresAt ?? null,
    hours: await inviteLinkHours(),
  });
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const a = await partner(id);
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  if (await hasPassword(a.user.id))
    return NextResponse.json(
      { error: 'They have already chosen a password. If they forgot it, they can use “Forgot password”.' },
      { status: 409 },
    );
  if (a.user.status !== 'ACTIVE')
    return NextResponse.json(
      { error: 'Their sign-in is not active, so an invitation would not work' },
      { status: 409 },
    );
  try {
    await sendPartnerInvitation({ id: a.user.id, email: a.user.email });
  } catch (e) {
    log.error('Partner invite resend failed', e);
    return NextResponse.json(
      { error: 'The invitation email could not be sent. Try again later.' },
      { status: 502 },
    );
  }
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? null,
    action: 'partner.invitation_sent',
    objectType: 'affiliate',
    objectId: id,
    payload: { email: a.user.email },
  });
  const link = (await invitationLinks([a.user.id])).get(a.user.id) ?? null;
  return NextResponse.json({ ok: true, sentAt: link?.sentAt ?? null, expiresAt: link?.expiresAt ?? null });
}
