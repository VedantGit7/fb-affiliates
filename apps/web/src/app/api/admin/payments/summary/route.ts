/**
 * Finance report (SPEC FIN-10): what is owed to partners and where it stands (in the hold period,
 * ready, in approval, on hold, approved and not sent), and payments by month and by method.
 */
import { isPayoutMethodKey, PAYOUT_METHODS } from '@fb/shared/payout-methods';
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const sp = request.nextUrl.searchParams;
  const to = sp.get('to') ? new Date(sp.get('to') as string) : new Date();
  const from = sp.get('from')
    ? new Date(sp.get('from') as string)
    : new Date(Date.UTC(to.getUTCFullYear() - 1, to.getUTCMonth() + 1, 1));
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to)
    return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const brandId = brandNow();
  const zone = await reportTimeZone(prisma, brandId);

  const [[balances], commissions, payments, byMonth, byMethod] = await Promise.all([
    prisma.$queryRaw<{ owed: bigint | null; negative: bigint | null; partners: bigint }[]>`
      SELECT SUM(GREATEST(b, 0)) AS owed, SUM(LEAST(b, 0)) AS negative, COUNT(*) FILTER (WHERE b > 0) AS partners
      FROM (SELECT affiliate_id, SUM(amount_base_cents) AS b FROM ledger_entries
            WHERE brand_id = ${brandId} GROUP BY affiliate_id) t`,
    prisma.commission.groupBy({
      by: ['status'],
      where: { brandId, eventId: { not: null }, status: { in: ['PENDING', 'READY', 'IN_APPROVAL'] } },
      _sum: { amountCents: true, reversedCents: true },
      _count: { _all: true },
    }),
    prisma.payment.groupBy({
      by: ['status'],
      where: { brandId, status: { in: ['IN_APPROVAL', 'ON_HOLD', 'APPROVED'] } },
      _sum: { amountBaseCents: true, commissionCents: true },
      _count: { _all: true },
    }),
    prisma.$queryRaw<{ month: string; paid: bigint; count: bigint }[]>`
      SELECT to_char(created_at AT TIME ZONE 'UTC' AT TIME ZONE ${zone}::text, 'YYYY-MM') AS month,
             -SUM(amount_base_cents) AS paid, COUNT(*) FILTER (WHERE type = 'PAYMENT') AS count
      FROM ledger_entries
      WHERE brand_id = ${brandId} AND type IN ('PAYMENT', 'PAYMENT_CANCELLED')
        AND created_at >= ${from} AND created_at < ${to}
      GROUP BY 1 ORDER BY 1`,
    prisma.payment.groupBy({
      by: ['methodKey'],
      where: { brandId, status: 'PAID', paidAt: { gte: from, lt: to } },
      _sum: { amountBaseCents: true, feeCents: true },
      _count: { _all: true },
    }),
  ]);
  const net = (s: string) => {
    const r = commissions.find((c) => c.status === s);
    return { count: r?._count._all ?? 0, cents: (r?._sum.amountCents ?? 0) - (r?._sum.reversedCents ?? 0) };
  };
  const pay = (s: string) => {
    const r = payments.find((p) => p.status === s);
    return {
      count: r?._count._all ?? 0,
      // Approved payments know their amount; those in review or on hold show the commissions they
      // collected, which reach the ledger on approval. Adjustments are left out: they are written to
      // the ledger straight away and already count in owedCents.
      cents: s === 'APPROVED' ? (r?._sum.amountBaseCents ?? 0) : (r?._sum.commissionCents ?? 0),
    };
  };
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { baseCurrency: true },
  });
  return NextResponse.json({
    currency: brand.baseCurrency,
    period: { from, to },
    liabilities: {
      // The ledger: approved and not paid yet
      owedCents: Number(balances?.owed ?? 0),
      partnersOwed: Number(balances?.partners ?? 0),
      negativeCents: Number(balances?.negative ?? 0),
      pending: net('PENDING'),
      ready: net('READY'),
      inApproval: pay('IN_APPROVAL'),
      onHold: pay('ON_HOLD'),
      approved: pay('APPROVED'),
    },
    paidByMonth: byMonth.map((m) => ({ month: m.month, paidCents: Number(m.paid), count: Number(m.count) })),
    paidByMethod: byMethod
      .map((m) => ({
        methodKey: m.methodKey,
        label:
          m.methodKey && isPayoutMethodKey(m.methodKey) ? PAYOUT_METHODS[m.methodKey].label : m.methodKey,
        paidCents: m._sum.amountBaseCents ?? 0,
        feeCents: m._sum.feeCents ?? 0,
        count: m._count._all,
      }))
      .sort((a, b) => b.paidCents - a.paidCents),
  });
}
