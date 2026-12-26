/**
 * The affiliate statement (SPEC FIN-10): every ledger entry with the running balance, for one
 * affiliate (id or referral code) and an optional period. ?format=csv downloads it.
 */
import { balanceSummary } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { toCsv } from '@/lib/csv';
import { decimal, statement } from '@/lib/payments';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const sp = request.nextUrl.searchParams;
  const key = sp.get('affiliate')?.trim();
  if (!key) return NextResponse.json({ error: 'Choose an affiliate' }, { status: 400 });
  const affiliate = await prisma.affiliate.findFirst({
    where: { OR: [{ id: key }, { referralCode: key.toUpperCase() }] },
    select: { id: true, referralCode: true, user: { select: { name: true, email: true } } },
  });
  if (!affiliate || !inScope(await visibleAffiliateIds(request), affiliate.id))
    return NextResponse.json({ error: 'Affiliate not found' }, { status: 404 });
  const from = sp.get('from') ? new Date(sp.get('from') as string) : undefined;
  const to = sp.get('to') ? new Date(sp.get('to') as string) : undefined;
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime())))
    return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const s = await statement(affiliate.id, { from, to });
  if (sp.get('format') === 'csv') {
    await logAuditAction({
      request,
      action: 'export.statement',
      objectType: 'AFFILIATE',
      objectId: affiliate.id,
      payload: { from: from ?? null, to: to ?? null, rows: s.entries.length },
    });
    const csv = toCsv(
      ['date', 'type', 'amount', 'balance', 'order', 'cycle', 'reference', 'note'],
      s.entries.map((e) => [
        e.at,
        e.type,
        decimal(e.amountCents),
        decimal(e.balanceCents),
        e.commission?.order ?? '',
        e.payment?.cycle ?? '',
        e.payment?.reference ?? '',
        e.note ?? '',
      ]),
    );
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="statement-${affiliate.referralCode}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }
  return NextResponse.json({
    affiliate: {
      id: affiliate.id,
      referralCode: affiliate.referralCode,
      name: affiliate.user.name,
      email: affiliate.user.email,
    },
    summary: await balanceSummary(prisma, affiliate.id),
    ...s,
  });
}
