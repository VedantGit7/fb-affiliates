/** Checks an identity provider account's keys against the provider (or its simulator). */
import { identityContext, identityLiveAllowed } from '@fb/engine';
import { identityProvider } from '@fb/identity';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import {
  identityAccountInclude,
  LIVE_OFF,
  PLACEHOLDER_ACCOUNT,
  presentIdentityAccount,
} from '@/lib/identity-providers';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const a = await prisma.identityProviderAccount.findFirst({
    where: { id, brandId: brandNow(), name: { not: PLACEHOLDER_ACCOUNT } },
  });
  const def = a && identityProvider(a.provider);
  if (!a || !def) return NextResponse.json({ error: 'Provider account not found' }, { status: 404 });
  if (a.environment === 'LIVE' && !identityLiveAllowed())
    return NextResponse.json({ error: LIVE_OFF }, { status: 400 });
  let ok = true;
  let message: string;
  try {
    message = await def.test(identityContext(a));
  } catch (e) {
    ok = false;
    message = e instanceof Error ? e.message : String(e);
  }
  const account = await prisma.identityProviderAccount.update({
    where: { id },
    data: { lastCheckedAt: new Date(), lastError: ok ? null : message.slice(0, 1000) },
    include: identityAccountInclude,
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'identity_provider.tested',
    objectType: 'identity_provider',
    objectId: id,
    payload: { ok },
  });
  return NextResponse.json({ ok, message, account: presentIdentityAccount(account) });
}
