/**
 * One advertiser login (NET-1): send its invite again (POST), or remove it (DELETE), which signs
 * it out everywhere. Audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { ADVERTISER_INVITE_REDIRECT, auth } from '@/lib/auth';
import { withoutBrand } from '@/lib/brand-context';
import { audit, bad } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function loginOf(id: string) {
  return prisma.advertiserUser.findUnique({
    where: { id },
    include: { user: { select: { id: true, email: true, name: true, role: true } } },
  });
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const login = await loginOf(id);
  if (!login) return bad('Login not found', 404);
  await auth.api.requestPasswordReset({
    body: { email: login.user.email, redirectTo: ADVERTISER_INVITE_REDIRECT },
  });
  await audit(request, 'network.advertiser_login_invited', 'ADVERTISER', login.advertiserId, null, {
    loginId: id,
    email: login.user.email,
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const login = await loginOf(id);
  if (!login || login.user.role !== 'ADVERTISER') return bad('Login not found', 404);
  // The person is only this login: removing it removes the account, its sessions and passkeys
  await withoutBrand(() => prisma.user.delete({ where: { id: login.user.id } }));
  await audit(
    request,
    'network.advertiser_login_removed',
    'ADVERTISER',
    login.advertiserId,
    { loginId: id, email: login.user.email, name: login.user.name },
    null,
  );
  return NextResponse.json({ ok: true });
}
