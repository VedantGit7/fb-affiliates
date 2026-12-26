/**
 * Network transactions (NET-4, NET-6): each result with what the advertiser pays, what the
 * partner and the masters get, the margin and the advertiser invoice that billed it; totals for
 * the period. Filters by date, offer, advertiser, partner, status and whether it was billed;
 * `format=csv` downloads every matching row. Staff only, never shown to partners.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { toCsv } from '@/lib/csv';
import { conversionTotals } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ['APPROVED', 'OVER_CAP', 'REFUSED', 'REVERSED'] as const;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'network.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const q = request.nextUrl.searchParams;
  const from = DAY.test(q.get('from') ?? '')
    ? new Date(`${q.get('from')}T00:00:00Z`)
    : new Date(Date.now() - 30 * 86_400_000);
  const to = DAY.test(q.get('to') ?? '')
    ? new Date(new Date(`${q.get('to')}T00:00:00Z`).getTime() + 86_400_000)
    : new Date(Date.now() + 86_400_000);
  const status = STATUSES.find((s) => s === q.get('status'));
  const billed = q.get('billed');
  const partner = q.get('partner')?.trim();
  const where = {
    occurredAt: { gte: from, lt: to },
    ...(q.get('offerId') && { offerId: q.get('offerId') as string }),
    ...(q.get('advertiserId') && { advertiserId: q.get('advertiserId') as string }),
    ...(status && { status }),
    ...(billed === 'yes' && { invoiceId: { not: null } }),
    ...(billed === 'no' && { invoiceId: null, status: { in: ['APPROVED' as const, 'REVERSED' as const] } }),
    ...(partner && { affiliate: { referralCode: { equals: partner, mode: 'insensitive' as const } } }),
  };
  const csv = q.get('format') === 'csv';
  const [rows, all, brand] = await Promise.all([
    prisma.networkConversion.findMany({
      where,
      orderBy: { occurredAt: 'desc' },
      take: csv ? 50_000 : 500,
      include: {
        offer: { select: { id: true, name: true } },
        goal: { select: { key: true, name: true } },
        advertiser: { select: { id: true, name: true } },
        affiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
        event: { select: { type: true, traderExternalId: true } },
        invoice: { select: { id: true, number: true, status: true } },
      },
    }),
    prisma.networkConversion.findMany({ where }),
    prisma.brand.findUniqueOrThrow({ where: { id: brandNow() }, select: { baseCurrency: true } }),
  ]);
  const shown = rows.map((r) => ({
    id: r.id,
    occurredAt: r.occurredAt,
    status: r.status,
    note: r.note,
    offer: r.offer,
    goal: r.goal,
    advertiser: r.advertiser,
    partner: { id: r.affiliate.id, referralCode: r.affiliate.referralCode, name: r.affiliate.user.name },
    eventType: r.event.type,
    trader: r.event.traderExternalId,
    advertiserCents: r.advertiserCents - r.advertiserReversedCents,
    partnerCents: r.partnerCents - r.partnerReversedCents,
    overrideCents: r.overrideCents - r.overrideReversedCents,
    marginCents: r.marginCents,
    reversed: r.advertiserReversedCents > 0 || r.partnerReversedCents > 0,
    invoice: r.invoice && r.invoice.status !== 'VOID' ? { id: r.invoice.id, number: r.invoice.number } : null,
    billedCents: r.invoicedCents,
  }));
  if (csv) {
    const c = (v: number) => (v / 100).toFixed(2);
    const body = toCsv(
      [
        'Date',
        'Status',
        'Advertiser',
        'Offer',
        'Goal',
        'Partner code',
        'Partner',
        'Trader',
        `Advertiser pays (${brand.baseCurrency})`,
        `Partner gets (${brand.baseCurrency})`,
        `Overrides (${brand.baseCurrency})`,
        `Margin (${brand.baseCurrency})`,
        'Invoice',
        `Billed (${brand.baseCurrency})`,
        'Note',
      ],
      shown.map((r) => [
        r.occurredAt.toISOString(),
        r.status,
        r.advertiser.name,
        r.offer.name,
        r.goal.name,
        r.partner.referralCode,
        r.partner.name,
        r.trader ?? '',
        c(r.advertiserCents),
        c(r.partnerCents),
        c(r.overrideCents),
        c(r.marginCents),
        r.invoice?.number ?? '',
        c(r.billedCents),
        r.note ?? '',
      ]),
    );
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="network-transactions-${from.toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'private, no-store',
      },
    });
  }
  return NextResponse.json({ currency: brand.baseCurrency, totals: conversionTotals(all), rows: shown });
}
