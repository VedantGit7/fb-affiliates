/**
 * The trading report for staff (SPEC IB-6): the traders' closed trades by symbol, trading
 * account, trader or partner, with lots, volume, trader profit, fees and spread in the base
 * currency. Within the caller's data scope; ?format=csv downloads it. reports.view.
 */
import { Prisma } from '@fb/db';
import { addDays, dayBounds, localDay } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { toCsv } from '@/lib/csv';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const GROUPS = ['symbol', 'account', 'trader', 'partner'] as const;
type By = (typeof GROUPS)[number];
const STAGES = ['PHASE_1', 'PHASE_2', 'FUNDED'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

interface Row {
  key: string;
  label: string;
  detail: string | null;
  trades: number;
  accounts: number;
  traders: number;
  lots: number;
  volumeCents: number;
  profitCents: number;
  feeCents: number | null;
  spreadCents: number | null;
  /** Trades not yet in the base currency (no rate for the day yet) */
  waitingForRate: number;
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  const sp = request.nextUrl.searchParams;
  const by = (GROUPS as readonly string[]).includes(sp.get('by') ?? '') ? (sp.get('by') as By) : 'symbol';
  const zone = await reportTimeZone(prisma);
  const today = localDay(new Date(), zone);
  const toKey = DAY.test(sp.get('to') ?? '') ? (sp.get('to') as string) : today;
  const fromKey = DAY.test(sp.get('from') ?? '') ? (sp.get('from') as string) : addDays(toKey, -29);
  const { from, to } = dayBounds(fromKey, addDays(toKey, 1), zone);
  if (!(from < to) || Date.parse(toKey) - Date.parse(fromKey) >= 366 * 86_400_000)
    return NextResponse.json({ error: 'Choose up to a year, from before to' }, { status: 400 });

  // One partner (when in scope), or every partner in the caller's scope (null = all)
  const scope = await visibleAffiliateIds(request);
  const code = sp.get('partner')?.trim();
  const byCode = code
    ? await prisma.affiliate.findFirst({
        where: { brandId: brandNow(), referralCode: { equals: code, mode: 'insensitive' } },
        select: { id: true },
      })
    : null;
  const one = code ? (byCode?.id ?? '-') : sp.get('affiliateId');
  const ids = one ? (inScope(scope, one) ? [one] : []) : scope;
  const stage = (STAGES as readonly string[]).includes(sp.get('stage') ?? '') ? sp.get('stage') : null;
  const symbol = sp.get('symbol')?.trim().toUpperCase().slice(0, 32) || null;
  const where = Prisma.sql`t.brand_id = ${brandNow()} AND t.closed_at >= ${from} AND t.closed_at < ${to}
    ${ids === null ? Prisma.empty : ids.length ? Prisma.sql`AND r.affiliate_id IN (${Prisma.join(ids)})` : Prisma.sql`AND false`}
    ${stage ? Prisma.sql`AND a.stage::text = ${stage}` : Prisma.empty}
    ${symbol ? Prisma.sql`AND t.symbol = ${symbol}` : Prisma.empty}`;
  const key = {
    symbol: Prisma.sql`t.symbol`,
    account: Prisma.sql`t.trading_account_id`,
    trader: Prisma.sql`t.trader_id`,
    partner: Prisma.sql`COALESCE(r.affiliate_id, '')`,
  }[by];
  const label = {
    symbol: Prisma.sql`MIN(t.symbol)`,
    account: Prisma.sql`MIN(a.external_id)`,
    trader: Prisma.sql`MIN(r.external_id)`,
    partner: Prisma.sql`COALESCE(MIN(f.referral_code), '')`,
  }[by];
  const detail = {
    symbol: Prisma.sql`NULL::text`,
    account: Prisma.sql`MIN(a.stage::text) || ' · trader ' || MIN(r.external_id)`,
    trader: Prisma.sql`NULLIF(MIN(r.country), '')`,
    partner: Prisma.sql`MIN(u.name)`,
  }[by];
  const raw = await prisma.$queryRaw<
    {
      key: string;
      label: string | null;
      detail: string | null;
      trades: bigint;
      accounts: bigint;
      traders: bigint;
      lots: bigint | null;
      volume: bigint | null;
      profit: bigint | null;
      fee: bigint | null;
      spread: bigint | null;
      waiting: bigint;
    }[]
  >`
    SELECT ${key} AS key, ${label} AS label, ${detail} AS detail,
      COUNT(*) AS trades, COUNT(DISTINCT t.trading_account_id) AS accounts, COUNT(DISTINCT t.trader_id) AS traders,
      SUM(t.lots_hundredths) AS lots, SUM(t.notional_base_cents) AS volume, SUM(t.profit_base_cents) AS profit,
      SUM(t.fee_base_cents) AS fee, SUM(t.spread_base_cents) AS spread,
      COUNT(*) FILTER (WHERE t.notional_base_cents IS NULL) AS waiting
    FROM trades t
    JOIN traders r ON r.id = t.trader_id
    JOIN trading_accounts a ON a.id = t.trading_account_id
    LEFT JOIN affiliates f ON f.id = r.affiliate_id
    LEFT JOIN users u ON u.id = f.user_id
    WHERE ${where}
    GROUP BY ${key}
    ORDER BY SUM(t.notional_base_cents) DESC NULLS LAST, ${key}
    LIMIT 500`;
  const n = (v: bigint | null) => (v == null ? null : Number(v));
  const rows: Row[] = raw.map((r) => ({
    key: r.key,
    label: by === 'partner' && !r.key ? 'No partner' : (r.label ?? r.key),
    detail: r.detail,
    trades: Number(r.trades),
    accounts: Number(r.accounts),
    traders: Number(r.traders),
    lots: Number(r.lots ?? 0) / 100,
    volumeCents: n(r.volume) ?? 0,
    profitCents: n(r.profit) ?? 0,
    feeCents: n(r.fee),
    spreadCents: n(r.spread),
    waitingForRate: Number(r.waiting),
  }));
  const sum = (f: (r: Row) => number | null) => rows.reduce((s, r) => s + (f(r) ?? 0), 0);
  const totals = {
    trades: sum((r) => r.trades),
    lots: Math.round(sum((r) => r.lots) * 100) / 100,
    volumeCents: sum((r) => r.volumeCents),
    profitCents: sum((r) => r.profitCents),
    feeCents: sum((r) => r.feeCents),
    spreadCents: sum((r) => r.spreadCents),
    waitingForRate: sum((r) => r.waitingForRate),
  };
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { baseCurrency: true },
  });
  if (sp.get('format') === 'csv') {
    const money = (c: number | null) => (c == null ? '' : (c / 100).toFixed(2));
    const csv = toCsv(
      [
        by,
        'detail',
        'trades',
        'accounts',
        'traders',
        'lots',
        `volume_${brand.baseCurrency}`,
        `trader_profit_${brand.baseCurrency}`,
        `fees_${brand.baseCurrency}`,
        `spread_${brand.baseCurrency}`,
        'waiting_for_rate',
      ],
      rows.map((r) => [
        r.label,
        r.detail ?? '',
        r.trades,
        r.accounts,
        r.traders,
        r.lots,
        money(r.volumeCents),
        money(r.profitCents),
        money(r.feeCents),
        money(r.spreadCents),
        r.waitingForRate,
      ]),
    );
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="trading-by-${by}-${fromKey}-to-${toKey}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }
  return NextResponse.json({
    by,
    from: fromKey,
    to: toKey,
    currency: brand.baseCurrency,
    rows,
    totals,
    truncated: rows.length === 500,
  });
}
