/**
 * One team member (PRT-13): change what they may do and which campaigns, suspend them (signs
 * them out at once), send the invitation again, or remove them.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { limitByKey } from '@/lib/limits';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { campaignProblem, memberSelect, memberUpdate, presentMember, sendTeamInvite } from '@/lib/team';

type Ctx = { params: Promise<{ id: string }> };

async function findMember(affiliateId: string, id: string) {
  return prisma.affiliateMember.findFirst({ where: { id, affiliateId }, select: memberSelect });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.users.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const member = await findMember(me.affiliate.id, id);
  if (!member) return NextResponse.json({ error: 'Team member not found' }, { status: 404 });
  const parsed = memberUpdate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const d = parsed.data;
  const allCampaigns = d.allCampaigns ?? member.allCampaigns;
  const campaignIds = d.campaignIds ?? member.campaignIds;
  if (d.allCampaigns !== undefined || d.campaignIds) {
    const problem = await campaignProblem(me.affiliate.id, allCampaigns, campaignIds);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  }
  if (d.permissions || d.allCampaigns !== undefined || d.campaignIds)
    await prisma.affiliateMember.update({
      where: { id },
      data: {
        ...(d.permissions && { permissions: d.permissions }),
        allCampaigns,
        campaignIds: allCampaigns ? [] : campaignIds,
      },
    });
  if (d.status && d.status !== member.user.status) {
    await prisma.user.update({ where: { id: member.user.id }, data: { status: d.status } });
    if (d.status === 'SUSPENDED') await prisma.session.deleteMany({ where: { userId: member.user.id } });
  }
  if (d.resendInvite) {
    if (member.user.accounts.length > 0)
      return NextResponse.json({ error: 'This member has already chosen a password' }, { status: 400 });
    const limited = await limitByKey(
      me.affiliate.id,
      'teamInvite',
      'Too many invitations for now. Try again later.',
    );
    if (limited) return limited;
    await sendTeamInvite(member.user.email);
  }
  await logAuditAction({
    request,
    action: 'partner.team_member_updated',
    objectType: 'AFFILIATE',
    objectId: me.affiliate.id,
    payload: { memberUserId: member.user.id, change: d },
  });
  const after = await findMember(me.affiliate.id, id);
  return NextResponse.json({ member: after && presentMember(after) });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.users.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const member = await findMember(me.affiliate.id, id);
  if (!member) return NextResponse.json({ error: 'Team member not found' }, { status: 404 });
  // An invitation never accepted goes away with its sign-in. Someone who has signed in is closed
  // instead, so the audit log still names them; their email can be invited again later.
  const closed = member.user.accounts.length > 0;
  if (!closed) await prisma.user.delete({ where: { id: member.user.id } });
  else
    await prisma.$transaction([
      prisma.affiliateMember.delete({ where: { id } }),
      prisma.session.deleteMany({ where: { userId: member.user.id } }),
      prisma.user.update({ where: { id: member.user.id }, data: { status: 'SUSPENDED' } }),
    ]);
  await logAuditAction({
    request,
    action: 'partner.team_member_removed',
    objectType: 'AFFILIATE',
    objectId: me.affiliate.id,
    payload: { memberUserId: member.user.id, email: member.user.email, closed },
  });
  return NextResponse.json({ ok: true });
}
