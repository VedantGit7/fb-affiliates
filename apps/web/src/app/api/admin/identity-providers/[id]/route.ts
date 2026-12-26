/** Change an identity provider account (name, environment, address, keys, levels, on or off), or remove it. */
import { identityLiveAllowed } from '@fb/engine';
import { identityProvider } from '@fb/identity';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import {
  cleanLevels,
  IdentitySetupError,
  identityAccountInclude,
  identityAccountUpdate,
  identityActivationProblem,
  LIVE_OFF,
  mergeIdentityCredentials,
  PLACEHOLDER_ACCOUNT,
  presentIdentityAccount,
  readIdentityCredentials,
} from '@/lib/identity-providers';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function find(id: string) {
  return prisma.identityProviderAccount.findFirst({
    where: { id, brandId: brandNow(), name: { not: PLACEHOLDER_ACCOUNT } },
  });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const current = await find(id);
  const def = current && identityProvider(current.provider);
  if (!current || !def) return NextResponse.json({ error: 'Provider account not found' }, { status: 404 });
  const parsed = identityAccountUpdate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const b = parsed.data;
  if (b.environment === 'LIVE' && !identityLiveAllowed())
    return NextResponse.json({ error: LIVE_OFF }, { status: 400 });
  if (b.name === PLACEHOLDER_ACCOUNT)
    return NextResponse.json({ error: 'Choose another name' }, { status: 400 });
  try {
    const credentialsEncrypted =
      b.credentials === undefined
        ? current.credentialsEncrypted
        : mergeIdentityCredentials(def, id, readIdentityCredentials(current), b.credentials);
    const next = {
      environment: b.environment ?? current.environment,
      baseUrl: b.baseUrl === undefined ? current.baseUrl : b.baseUrl || null,
      provider: current.provider,
    };
    // A change to where it checks or how it signs in switches it off until tested again
    const moved =
      next.environment !== current.environment ||
      next.baseUrl !== current.baseUrl ||
      credentialsEncrypted !== current.credentialsEncrypted;
    const status = b.status ?? (moved ? 'PAUSED' : current.status);
    if (status === 'ACTIVE') {
      const problem = identityActivationProblem(next, readIdentityCredentials({ id, credentialsEncrypted }));
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }
    const account = await prisma.identityProviderAccount.update({
      where: { id },
      data: {
        ...(b.name && { name: b.name }),
        environment: next.environment,
        baseUrl: next.baseUrl,
        credentialsEncrypted,
        ...(b.settings && { settings: cleanLevels(def, b.settings) }),
        status,
        ...(moved && { lastCheckedAt: null, lastError: null }),
      },
      include: identityAccountInclude,
    });
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'identity_provider.updated',
      objectType: 'identity_provider',
      objectId: id,
      payload: {
        ...(b.name && { name: b.name }),
        ...(b.environment && { environment: b.environment }),
        ...(b.baseUrl !== undefined && { baseUrl: b.baseUrl }),
        ...(b.credentials && { credentials: Object.keys(b.credentials) }),
        ...(b.settings && { levels: cleanLevels(def, b.settings) }),
        status,
      },
    });
    return NextResponse.json({ account: presentIdentityAccount(account) });
  } catch (e) {
    if (e instanceof IdentitySetupError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const current = await find(id);
  if (!current) return NextResponse.json({ error: 'Provider account not found' }, { status: 404 });
  // Its checks are the record of who was verified: keep the account, switched off
  if (await prisma.identityCheck.count({ where: { providerId: id } }))
    return NextResponse.json(
      {
        error:
          'Partners have been checked with this account, so it is kept for the record. Switch it off instead.',
      },
      { status: 409 },
    );
  await prisma.identityProviderAccount.delete({ where: { id } });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'identity_provider.deleted',
    objectType: 'identity_provider',
    objectId: id,
    payload: { provider: current.provider, name: current.name },
  });
  return new NextResponse(null, { status: 204 });
}
