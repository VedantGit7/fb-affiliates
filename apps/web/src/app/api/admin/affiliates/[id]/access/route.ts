/**
 * A partner's sign-in access, for staff (ADM-6, ADM-11, PRT-13): the account owner and team
 * members with their sessions and API tokens, and what the caller may do (sign in as the
 * partner, sign them out). DELETE signs the owner and every team member out everywhere and
 * turns off their API tokens and disconnects their Telegram.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { can, requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function accountUsers(id: string) {
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: { id: true, userId: true, members: { select: { userId: true } } },
  });
  return a ? { affiliate: a, userIds: [a.userId, ...a.members.map((m) => m.userId)] } : null;
}

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const found = await accountUsers(id);
  if (!found) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const now = new Date();
  const users = await prisma.user.findMany({
    where: { id: { in: found.userIds } },
    select: {
      id: true,
      name: true,
      email: true,
      status: true,
      lastLogin: true,
      twoFactorEnabled: true,
      membership: { select: { permissions: true, allCampaigns: true, campaignIds: true, createdAt: true } },
      _count: { select: { passkeys: true } },
      sessions: {
        where: { expiresAt: { gt: now } },
        select: { createdAt: true, impersonatedBy: true },
      },
    },
  });
  const keys = await prisma.apiKey.groupBy({
    by: ['userId'],
    where: { userId: { in: found.userIds }, revokedAt: null },
    _count: { _all: true },
  });
  const people = found.userIds
    .map((uid) => users.find((u) => u.id === uid))
    .filter((u): u is (typeof users)[number] => !!u)
    .map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      owner: u.id === found.affiliate.userId,
      status: u.status,
      lastLogin: u.lastLogin,
      twoStep: u.twoFactorEnabled || u._count.passkeys > 0,
      sessions: u.sessions.filter((s) => !s.impersonatedBy).length,
      staffSessions: u.sessions.filter((s) => s.impersonatedBy).length,
      apiKeys: keys.find((k) => k.userId === u.id)?._count._all ?? 0,
      member: u.membership,
    }));
  return NextResponse.json({
    people,
    can: {
      loginAs: can(request, 'affiliates.login_as'),
      loginAsFull: can(request, 'affiliates.login_as_full'),
      signOut: can(request, 'affiliates.sign_out'),
    },
  });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.sign_out');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const found = await accountUsers(id);
  if (!found) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const [sessions, keys, telegram] = await prisma.$transaction([
    prisma.session.deleteMany({ where: { userId: { in: found.userIds } } }),
    prisma.apiKey.updateMany({
      where: { userId: { in: found.userIds }, revokedAt: null },
      // Revoked for good: the partner makes new keys, rather than turning these on again
      data: { isActive: false, revokedAt: new Date() },
    }),
    prisma.telegramLink.deleteMany({ where: { userId: { in: found.userIds } } }),
    prisma.telegramLinkCode.deleteMany({ where: { userId: { in: found.userIds } } }),
  ]);
  await logAuditAction({
    request,
    action: 'partner.signed_out',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: {
      users: found.userIds.length,
      sessions: sessions.count,
      apiKeys: keys.count,
      telegram: telegram.count,
    },
  });
  return NextResponse.json({ ok: true, sessions: sessions.count, apiKeys: keys.count });
}
