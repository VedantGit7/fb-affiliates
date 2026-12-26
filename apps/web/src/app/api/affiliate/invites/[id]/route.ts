/** Withdraw one of the partner's invite links; people who already joined stay. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const me = await requireAffiliate(request, { permission: 'portal.subs.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const r = await prisma.partnerInvite.updateMany({
    where: { id, masterId: me.affiliate.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (!r.count) return NextResponse.json({ error: 'Invite link not found' }, { status: 404 });
  await logAuditAction({
    request,
    action: 'partner_invite.withdrawn',
    objectType: 'PARTNER_INVITE',
    objectId: id,
  });
  return NextResponse.json({ ok: true });
}
