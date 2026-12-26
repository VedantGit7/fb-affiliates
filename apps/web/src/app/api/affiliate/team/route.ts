/**
 * The partner's team (PRT-13): members with their permissions and campaign access, and new
 * members by invitation. Only the account owner manages the team.
 */
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { limitByKey } from '@/lib/limits';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import {
  campaignProblem,
  GRANTABLE_LIST,
  MAX_TEAM_MEMBERS,
  memberInvite,
  memberSelect,
  presentMember,
  sendTeamInvite,
} from '@/lib/team';

const log = logger('team');

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.users.manage' });
  if ('response' in me) return me.response;
  const [members, campaigns] = await Promise.all([
    prisma.affiliateMember.findMany({
      where: { affiliateId: me.affiliate.id },
      select: memberSelect,
      orderBy: { createdAt: 'asc' },
    }),
    prisma.campaign.findMany({
      where: { affiliateId: me.affiliate.id, status: { not: 'ARCHIVED' } },
      select: { id: true, key: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  return NextResponse.json({
    members: members.map(presentMember),
    campaigns,
    permissions: GRANTABLE_LIST,
    max: MAX_TEAM_MEMBERS,
  });
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.users.manage' });
  if ('response' in me) return me.response;
  const limited = await limitByKey(
    me.affiliate.id,
    'teamInvite',
    'Too many invitations for now. Try again later.',
  );
  if (limited) return limited;
  const parsed = memberInvite.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const d = parsed.data;
  if ((await prisma.affiliateMember.count({ where: { affiliateId: me.affiliate.id } })) >= MAX_TEAM_MEMBERS)
    return NextResponse.json({ error: `A team can have up to ${MAX_TEAM_MEMBERS} members` }, { status: 409 });
  const problem = await campaignProblem(me.affiliate.id, d.allCampaigns, d.campaignIds);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  // One person, one account: an email that already signs in cannot be added, except a team
  // member removed earlier (closed, on no account), who is invited again with a new password
  const existing = await prisma.user.findUnique({
    where: { email: d.email },
    select: {
      id: true,
      role: true,
      affiliates: { select: { id: true }, take: 1 },
      membership: { select: { id: true } },
    },
  });
  const formerMember =
    !!existing && existing.role === 'AFFILIATE' && !existing.affiliates.length && !existing.membership;
  if (existing && !formerMember)
    return NextResponse.json(
      { error: 'This email already has an account. Team members need an email of their own.' },
      { status: 409 },
    );
  const member = await prisma.$transaction(async (tx) => {
    const user = existing
      ? await tx.user.update({
          where: { id: existing.id },
          data: { name: d.name, status: 'ACTIVE' },
          select: { id: true },
        })
      : await tx.user.create({
          data: {
            email: d.email,
            name: d.name,
            brandId: me.affiliate.brandId,
            role: 'AFFILIATE',
            status: 'ACTIVE',
          },
          select: { id: true },
        });
    if (existing) {
      // The old password and two-step sign-in go: the invitation sets them again
      await tx.account.deleteMany({ where: { userId: user.id } });
      await tx.twoFactor.deleteMany({ where: { userId: user.id } });
      await tx.passkey.deleteMany({ where: { userId: user.id } });
      await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: false } });
    }
    return tx.affiliateMember.create({
      data: {
        affiliateId: me.affiliate.id,
        userId: user.id,
        permissions: d.permissions,
        allCampaigns: d.allCampaigns,
        campaignIds: d.allCampaigns ? [] : d.campaignIds,
        invitedById: request.headers.get('x-user-id'),
      },
      select: memberSelect,
    });
  });
  await logAuditAction({
    request,
    action: 'partner.team_member_invited',
    objectType: 'AFFILIATE',
    objectId: me.affiliate.id,
    payload: {
      email: d.email,
      permissions: d.permissions,
      allCampaigns: d.allCampaigns,
      campaignIds: d.campaignIds,
    },
  });
  let warning: string | undefined;
  try {
    await sendTeamInvite(d.email);
  } catch (e) {
    log.error('Team invite email failed', e);
    warning = 'The member was added, but the invitation email could not be sent. Send it again later.';
  }
  return NextResponse.json({ member: presentMember(member), warning }, { status: 201 });
}

export const dynamic = 'force-dynamic';
