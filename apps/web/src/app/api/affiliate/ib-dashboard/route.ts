/**
 * The partner's IB dashboard (SPEC IB-6): over the last 7, 30 or 90 days, their commission and
 * their clients' trading (lots, volume, profit and loss) day by day, their clients (by account ID
 * and country only), their sub-IBs with what they earned on each, their split and their binary
 * legs. Team members see clients with portal.traders.view and sub-IBs with portal.subs.manage.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { DASHBOARD_DAYS, ibDashboard } from '@/lib/network';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { hiddenFor, PARTNER_AUDIENCE } from '@/lib/report-columns';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  // Network figures span every campaign
  if (me.campaignIds !== null)
    return NextResponse.json({ error: 'Your access is limited to some campaigns' }, { status: 403 });
  const asked = Number(request.nextUrl.searchParams.get('days'));
  const days = (DASHBOARD_DAYS as readonly number[]).includes(asked) ? asked : 30;
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: me.affiliate.brandId },
    select: { baseCurrency: true },
  });
  const [data, hidden] = await Promise.all([
    ibDashboard(me.affiliate.id, days, {
      clients: me.permissions.has('portal.traders.view'),
      subs: me.permissions.has('portal.subs.manage'),
      currency: brand.baseCurrency,
    }),
    hiddenFor(prisma, PARTNER_AUDIENCE, me.affiliate.brandId),
  ]);
  // The numbers staff hide from partners (Reports → Columns) are left out here too
  const drop = <T extends object>(row: T, pairs: [string, string][]): T => {
    const out = { ...row } as Record<string, unknown>;
    for (const [field, kpi] of pairs) if (hidden.has(kpi) && field in out) out[field] = null;
    return out as T;
  };
  const money: [string, string][] = [
    ['commissionCents', 'commissionCents'],
    ['ibCents', 'ibCents'],
    ['overrideCents', 'overrideCents'],
    ['splitCents', 'splitCents'],
    ['binaryCents', 'binaryCents'],
    ['earnedCents', 'overrideCents'],
  ];
  const trading: [string, string][] = [
    ['volumeCents', 'volumeCents'],
    ['lots', 'lotsHundredths'],
    ['trades', 'trades'],
  ];
  return NextResponse.json({
    ...data,
    totals: drop(data.totals, [...money, ...trading]),
    series: data.series.map((d) => drop(d, [...money, ...trading])),
    clients: data.clients?.map((c) => drop(c, trading)) ?? null,
    subs: data.subs?.map((s) => drop(s, [...money, ...trading])) ?? null,
    hidden: [...hidden].filter((k) => [...money, ...trading].some(([, kpi]) => kpi === k)),
    currency: brand.baseCurrency,
  });
}
