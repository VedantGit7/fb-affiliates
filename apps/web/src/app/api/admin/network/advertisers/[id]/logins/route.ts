/**
 * An advertiser's logins to its own portal (NET-1). A login is a person with the ADVERTISER role:
 * it sees only this advertiser's offers, results and invoices, and every staff and partner route
 * refuses it. A new login gets an email to choose its password. Audited.
 */
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { ADVERTISER_INVITE_REDIRECT, auth } from '@/lib/auth';
import { withoutBrand } from '@/lib/brand-context';
import { advertiserLoginInput, audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('advertiser-logins');

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const advertiser = await prisma.advertiser.findUnique({ where: { id }, select: { id: true } });
  if (!advertiser) return bad('Advertiser not found', 404);
  const logins = await prisma.advertiserUser.findMany({
    where: { advertiserId: id },
    orderBy: { createdAt: 'asc' },
    include: {
      user: {
        select: {
          name: true,
          email: true,
          status: true,
          lastLogin: true,
          _count: { select: { accounts: true } },
        },
      },
    },
  });
  return NextResponse.json({
    logins: logins.map((l) => ({
      id: l.id,
      name: l.user.name,
      email: l.user.email,
      status: l.user.status,
      lastLogin: l.user.lastLogin,
      invitePending: l.user._count.accounts === 0,
      createdAt: l.createdAt,
    })),
  });
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const advertiser = await prisma.advertiser.findUnique({
    where: { id },
    select: { id: true, brandId: true },
  });
  if (!advertiser) return bad('Advertiser not found', 404);
  const parsed = advertiserLoginInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const { name, email } = parsed.data;
  // Emails are one per installation: a partner, staff member or other advertiser cannot be reused
  if (await withoutBrand(() => prisma.user.findUnique({ where: { email }, select: { id: true } })))
    return bad('An account with this email already exists', 409);
  const login = await withoutBrand(() =>
    prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email, name, role: 'ADVERTISER', status: 'ACTIVE', brandId: advertiser.brandId },
        select: { id: true },
      });
      return tx.advertiserUser.create({
        data: {
          userId: user.id,
          advertiserId: advertiser.id,
          createdById: staffContext(request)?.userId ?? null,
        },
      });
    }),
  );
  await audit(request, 'network.advertiser_login_added', 'ADVERTISER', advertiser.id, null, {
    loginId: login.id,
    email,
    name,
  });
  try {
    await auth.api.requestPasswordReset({ body: { email, redirectTo: ADVERTISER_INVITE_REDIRECT } });
  } catch (e) {
    log.error('Advertiser invite email failed', e);
    return NextResponse.json(
      { ok: true, id: login.id, warning: 'The login was made, but the invite email could not be sent' },
      { status: 201 },
    );
  }
  return NextResponse.json({ ok: true, id: login.id }, { status: 201 });
}
