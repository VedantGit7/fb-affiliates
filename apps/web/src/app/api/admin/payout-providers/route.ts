/**
 * Payout providers (SPEC FIN-9): the provider accounts that pay partners straight from the system.
 * GET lists them with what each provider can pay; POST adds one (paused until tested and switched on).
 */
import { liveAllowed } from '@fb/engine';
import { payoutProvider } from '@fb/payouts';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import {
  MAX_PROVIDER_ACCOUNTS,
  mergeCredentials,
  ProviderSetupError,
  presentProviderAccount,
  providerAccountCreate,
  providerAccountInclude,
  providerDefinitions,
} from '@/lib/payout-providers';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'settings.view');
  if (denied) return denied;
  const accounts = await prisma.payoutProviderAccount.findMany({
    where: { brandId: brandNow() },
    orderBy: { createdAt: 'asc' },
    include: providerAccountInclude,
  });
  return NextResponse.json({
    providers: providerDefinitions(),
    accounts: accounts.map(presentProviderAccount),
    liveAllowed: liveAllowed(),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = providerAccountCreate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const b = parsed.data;
  const def = payoutProvider(b.provider);
  if (!def) return NextResponse.json({ error: 'Choose a provider' }, { status: 400 });
  if (b.environment === 'LIVE' && !liveAllowed())
    return NextResponse.json(
      { error: 'Live payouts are switched off on this server (PAYOUTS_ALLOW_LIVE)' },
      { status: 400 },
    );
  if ((await prisma.payoutProviderAccount.count({ where: { brandId: brandNow() } })) >= MAX_PROVIDER_ACCOUNTS)
    return NextResponse.json(
      { error: `At most ${MAX_PROVIDER_ACCOUNTS} provider accounts` },
      { status: 400 },
    );
  try {
    const account = await prisma.$transaction(async (tx) => {
      const created = await tx.payoutProviderAccount.create({
        data: {
          brandId: brandNow(),
          provider: b.provider,
          name: b.name,
          environment: b.environment,
          baseUrl: b.baseUrl || null,
          status: 'PAUSED',
        },
      });
      return tx.payoutProviderAccount.update({
        where: { id: created.id },
        data: { credentialsEncrypted: mergeCredentials(def, created.id, {}, b.credentials) },
        include: providerAccountInclude,
      });
    });
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'payout_provider.created',
      objectType: 'payout_provider',
      objectId: account.id,
      // Credential names only, never values
      payload: {
        provider: b.provider,
        name: b.name,
        environment: b.environment,
        credentials: Object.keys(b.credentials),
      },
    });
    return NextResponse.json({ account: presentProviderAccount(account) }, { status: 201 });
  } catch (e) {
    if (e instanceof ProviderSetupError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
