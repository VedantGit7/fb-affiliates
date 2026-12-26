/** Checks a payout provider account's credentials against the provider (or its simulator). */
import { liveAllowed, providerContext } from '@fb/engine';
import { payoutProvider } from '@fb/payouts';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { presentProviderAccount, providerAccountInclude } from '@/lib/payout-providers';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const a = await prisma.payoutProviderAccount.findFirst({ where: { id, brandId: brandNow() } });
  const def = a && payoutProvider(a.provider);
  if (!a || !def) return NextResponse.json({ error: 'Provider account not found' }, { status: 404 });
  if (a.environment === 'LIVE' && !liveAllowed())
    return NextResponse.json(
      { error: 'Live payouts are switched off on this server (PAYOUTS_ALLOW_LIVE)' },
      { status: 400 },
    );
  let ok = true;
  let message: string;
  try {
    message = await def.test(providerContext(a));
  } catch (e) {
    ok = false;
    message = e instanceof Error ? e.message : String(e);
  }
  const account = await prisma.payoutProviderAccount.update({
    where: { id },
    data: { lastCheckedAt: new Date(), lastError: ok ? null : message.slice(0, 1000) },
    include: providerAccountInclude,
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'payout_provider.tested',
    objectType: 'payout_provider',
    objectId: id,
    payload: { ok },
  });
  return NextResponse.json({ ok, message, account: presentProviderAccount(account) });
}
