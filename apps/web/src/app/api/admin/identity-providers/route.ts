/**
 * Identity check providers (SPEC ONB-5): the accounts partners verify their identity with.
 * GET lists them; POST adds one (paused until tested and switched on).
 */
import { identityLiveAllowed } from '@fb/engine';
import { identityProvider } from '@fb/identity';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import {
  cleanLevels,
  IdentitySetupError,
  identityAccountCreate,
  identityAccountInclude,
  identityDefinitions,
  LIVE_OFF,
  MAX_IDENTITY_ACCOUNTS,
  mergeIdentityCredentials,
  PLACEHOLDER_ACCOUNT,
  presentIdentityAccount,
} from '@/lib/identity-providers';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const accounts = await prisma.identityProviderAccount.findMany({
    where: { brandId: brandNow(), name: { not: PLACEHOLDER_ACCOUNT } },
    orderBy: { createdAt: 'asc' },
    include: identityAccountInclude,
  });
  return NextResponse.json({
    providers: identityDefinitions(),
    accounts: accounts.map(presentIdentityAccount),
    liveAllowed: identityLiveAllowed(),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = identityAccountCreate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const b = parsed.data;
  const def = identityProvider(b.provider);
  if (!def) return NextResponse.json({ error: 'Choose a provider' }, { status: 400 });
  if (b.environment === 'LIVE' && !identityLiveAllowed())
    return NextResponse.json({ error: LIVE_OFF }, { status: 400 });
  if (
    (await prisma.identityProviderAccount.count({
      where: { brandId: brandNow(), name: { not: PLACEHOLDER_ACCOUNT } },
    })) >= MAX_IDENTITY_ACCOUNTS
  )
    return NextResponse.json(
      { error: `At most ${MAX_IDENTITY_ACCOUNTS} provider accounts` },
      { status: 400 },
    );
  if (b.name === PLACEHOLDER_ACCOUNT)
    return NextResponse.json({ error: 'Choose another name' }, { status: 400 });
  try {
    const account = await prisma.$transaction(async (tx) => {
      const created = await tx.identityProviderAccount.create({
        data: {
          brandId: brandNow(),
          provider: b.provider,
          name: b.name,
          environment: b.environment,
          baseUrl: b.baseUrl || null,
          settings: cleanLevels(def, b.settings),
          status: 'PAUSED',
        },
      });
      return tx.identityProviderAccount.update({
        where: { id: created.id },
        data: { credentialsEncrypted: mergeIdentityCredentials(def, created.id, {}, b.credentials) },
        include: identityAccountInclude,
      });
    });
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'identity_provider.created',
      objectType: 'identity_provider',
      objectId: account.id,
      // Credential names only, never values
      payload: {
        provider: b.provider,
        name: b.name,
        environment: b.environment,
        credentials: Object.keys(b.credentials),
        levels: cleanLevels(def, b.settings),
      },
    });
    return NextResponse.json({ account: presentIdentityAccount(account) }, { status: 201 });
  } catch (e) {
    if (e instanceof IdentitySetupError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
