/** A trader's personal data held here (SPEC SEC-7): GET downloads it as JSON, DELETE erases it. */
import { NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { limitByKey } from '@/lib/limits';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { eraseTrader, exportTraderData } from '@/lib/privacy';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Ctx) {
  const denied = requirePermission(request, 'privacy.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const owner = await prisma.trader.findUnique({ where: { id }, select: { affiliateId: true } });
  if (owner && !inScope(await visibleAffiliateIds(request), owner.affiliateId))
    return NextResponse.json({ error: 'Trader not found' }, { status: 404 });
  const limited = await limitByKey(request.headers.get(USER_ID_HEADER) ?? '', 'dataExport');
  if (limited) return limited;
  const data = await exportTraderData(id);
  if (!data) return NextResponse.json({ error: 'Trader not found' }, { status: 404 });
  await logAuditAction({ request, action: 'privacy.trader_exported', objectType: 'TRADER', objectId: id });
  return new NextResponse(JSON.stringify({ exportedAt: new Date().toISOString(), ...data }, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="trader-${id}.json"`,
      'Cache-Control': 'no-store',
    },
  });
}

export async function DELETE(request: Request, context: Ctx) {
  const denied = requirePermission(request, 'privacy.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const owner = await prisma.trader.findUnique({ where: { id }, select: { affiliateId: true } });
  if (owner && !inScope(await visibleAffiliateIds(request), owner.affiliateId))
    return NextResponse.json({ error: 'Trader not found' }, { status: 404 });
  const r = await eraseTrader(id);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 404 });
  await logAuditAction({ request, action: 'privacy.trader_erased', objectType: 'TRADER', objectId: id });
  return NextResponse.json({ ok: true });
}
