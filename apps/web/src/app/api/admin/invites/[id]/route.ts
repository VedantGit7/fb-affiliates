/** Withdraw an invite link (staff's or a partner's); people who already joined stay. */
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const { id } = await params;
  const visible = await visibleAffiliateIds(request);
  const invite = await prisma.partnerInvite.findUnique({
    where: { id },
    select: { masterId: true, createdById: true },
  });
  if (
    !invite ||
    (visible && !inScope(visible, invite.masterId) && invite.createdById !== request.headers.get('x-user-id'))
  )
    return NextResponse.json({ error: 'Invite link not found' }, { status: 404 });
  const r = await prisma.partnerInvite.updateMany({
    where: { id, revokedAt: null },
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
