/** Change a payout provider account (name, environment, address, credentials, on or off), or remove it. */
import { liveAllowed } from '@fb/engine';
import { payoutProvider } from '@fb/payouts';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import {
  activationProblem,
  mergeCredentials,
  ProviderSetupError,
  presentProviderAccount,
  providerAccountInclude,
  providerAccountUpdate,
  readCredentials,
} from '@/lib/payout-providers';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const current = await prisma.payoutProviderAccount.findFirst({ where: { id, brandId: brandNow() } });
  const def = current && payoutProvider(current.provider);
  if (!current || !def) return NextResponse.json({ error: 'Provider account not found' }, { status: 404 });
  const parsed = providerAccountUpdate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const b = parsed.data;
  if (b.environment === 'LIVE' && !liveAllowed())
    return NextResponse.json(
      { error: 'Live payouts are switched off on this server (PAYOUTS_ALLOW_LIVE)' },
      { status: 400 },
    );
  try {
    const credentialsEncrypted =
      b.credentials === undefined
        ? current.credentialsEncrypted
        : mergeCredentials(def, id, readCredentials(current), b.credentials);
    const next = {
      environment: b.environment ?? current.environment,
      baseUrl: b.baseUrl === undefined ? current.baseUrl : b.baseUrl || null,
      provider: current.provider,
    };
    // A change to where it pays or how it signs in switches it off until tested again
    const moved =
      next.environment !== current.environment ||
      next.baseUrl !== current.baseUrl ||
      credentialsEncrypted !== current.credentialsEncrypted;
    const status = b.status ?? (moved ? 'PAUSED' : current.status);
    if (status === 'ACTIVE') {
      const problem = activationProblem(next, readCredentials({ id, credentialsEncrypted }));
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }
    const account = await prisma.payoutProviderAccount.update({
      where: { id },
      data: {
        ...(b.name && { name: b.name }),
        environment: next.environment,
        baseUrl: next.baseUrl,
        credentialsEncrypted,
        status,
        ...(moved && { lastCheckedAt: null, lastError: null }),
      },
      include: providerAccountInclude,
    });
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'payout_provider.updated',
      objectType: 'payout_provider',
      objectId: id,
      payload: {
        ...(b.name && { name: b.name }),
        ...(b.environment && { environment: b.environment }),
        ...(b.baseUrl !== undefined && { baseUrl: b.baseUrl }),
        ...(b.credentials && { credentials: Object.keys(b.credentials) }),
        status,
      },
    });
    return NextResponse.json({ account: presentProviderAccount(account) });
  } catch (e) {
    if (e instanceof ProviderSetupError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const current = await prisma.payoutProviderAccount.findFirst({
    where: { id, brandId: brandNow() },
    include: { _count: { select: { transfers: true } } },
  });
  if (!current) return NextResponse.json({ error: 'Provider account not found' }, { status: 404 });
  // Its transfers are the record of what it paid: keep the account, switched off
  if (current._count.transfers)
    return NextResponse.json(
      { error: 'This account has sent payouts, so it is kept for the record. Switch it off instead.' },
      { status: 409 },
    );
  await prisma.payoutProviderAccount.delete({ where: { id } });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'payout_provider.deleted',
    objectType: 'payout_provider',
    objectId: id,
    payload: { provider: current.provider, name: current.name },
  });
  return new NextResponse(null, { status: 204 });
}
