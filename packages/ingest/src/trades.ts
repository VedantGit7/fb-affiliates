/**
 * Trading data (SPEC MTR-4): the closed trades the platform reports, stored once each, and every
 * trading account's daily totals (trading_days) summed from them. The report totals (@fb/stats)
 * read trading_days, so lots and volume become KPIs like any other measure.
 *
 * - A trade is keyed by (brand, platform, external ID): seeing it again (sync overlap, a full
 *   sync) updates it and changes no total.
 * - Volume and profit are converted to the base currency at the rate of the day the trade
 *   closed. A trade whose rate is not known yet is stored without them; convertPendingTrades
 *   fills them in when the rate arrives.
 * - A day of an account is always summed again whole, so it matches its trades.
 */
import { Prisma, type PrismaClient } from '@fb/db';
import type { CanonicalTrade } from '@fb/platforms';
import { fxRate } from './fx';

export interface TradeCounts {
  fetched: number;
  created: number;
  updated: number;
  /** Stored, but not yet in the base currency (no rate for the day yet) */
  waitingForRate: number;
}

const LOTS_PRECISION = 100; // lots are kept in hundredths
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Stores a batch of trades and sums the days they touched again. */
export async function storeTrades(
  prisma: PrismaClient,
  trades: CanonicalTrade[],
  ctx: { brandId: string; platform: string },
): Promise<TradeCounts> {
  const counts: TradeCounts = { fetched: trades.length, created: 0, updated: 0, waitingForRate: 0 };
  if (!trades.length) return counts;
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: ctx.brandId },
    select: { baseCurrency: true },
  });
  const touched = new Map<string, { accountId: string; day: string }>();
  const touch = (accountId: string, at: Date) =>
    touched.set(`${accountId}|${dayOf(at)}`, { accountId, day: dayOf(at) });

  for (const t of trades) {
    // The trader and account normally exist already (the sync reads accounts first)
    const trader = await prisma.trader.upsert({
      where: {
        brandId_platform_externalId: {
          brandId: ctx.brandId,
          platform: ctx.platform,
          externalId: t.trader.externalId,
        },
      },
      create: { brandId: ctx.brandId, platform: ctx.platform, externalId: t.trader.externalId },
      update: {},
      select: { id: true },
    });
    const account = await prisma.tradingAccount.upsert({
      where: {
        brandId_platform_externalId: {
          brandId: ctx.brandId,
          platform: ctx.platform,
          externalId: t.tradingAccount.externalId,
        },
      },
      create: {
        brandId: ctx.brandId,
        platform: ctx.platform,
        externalId: t.tradingAccount.externalId,
        traderId: trader.id,
        openedAt: t.openedAt,
      },
      update: {},
      select: { id: true, traderId: true },
    });
    const rate = await fxRate(prisma, t.currency, brand.baseCurrency, t.closedAt);
    if (rate == null) counts.waitingForRate++;
    const data = {
      tradingAccountId: account.id,
      traderId: account.traderId,
      symbol: t.symbol.slice(0, 32),
      side: t.side,
      lotsHundredths: Math.round(t.lots * LOTS_PRECISION),
      currency: t.currency,
      notionalCents: BigInt(Math.round(t.notionalCents)),
      profitCents: BigInt(Math.round(t.profitCents)),
      notionalBaseCents: rate == null ? null : BigInt(Math.round(t.notionalCents * rate)),
      profitBaseCents: rate == null ? null : BigInt(Math.round(t.profitCents * rate)),
      feeCents: t.feeCents == null ? null : BigInt(Math.round(t.feeCents)),
      spreadCents: t.spreadCents == null ? null : BigInt(Math.round(t.spreadCents)),
      feeBaseCents: rate == null || t.feeCents == null ? null : BigInt(Math.round(t.feeCents * rate)),
      spreadBaseCents:
        rate == null || t.spreadCents == null ? null : BigInt(Math.round(t.spreadCents * rate)),
      openedAt: t.openedAt,
      closedAt: t.closedAt,
    };
    const key = {
      brandId_platform_externalId: { brandId: ctx.brandId, platform: ctx.platform, externalId: t.externalId },
    };
    const existing = await prisma.trade.findUnique({
      where: key,
      select: { tradingAccountId: true, closedAt: true },
    });
    if (existing) {
      await prisma.trade.update({ where: key, data });
      touch(existing.tradingAccountId, existing.closedAt); // its old day loses it
      counts.updated++;
    } else {
      await prisma.trade.create({
        data: { ...data, brandId: ctx.brandId, platform: ctx.platform, externalId: t.externalId },
      });
      counts.created++;
    }
    touch(account.id, t.closedAt);
  }
  await sumTradingDays(prisma, [...touched.values()]);
  return counts;
}

/** Sums the given account-days again from their trades (a day without trades is removed). */
export async function sumTradingDays(
  prisma: PrismaClient | Prisma.TransactionClient,
  days: { accountId: string; day: string }[],
): Promise<void> {
  if (!days.length) return;
  const accounts = days.map((d) => d.accountId);
  const dates = days.map((d) => d.day);
  const pairs = Prisma.sql`unnest(${accounts}::text[], ${dates}::date[]) AS u(account_id, day)`;
  const run = async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`
      DELETE FROM trading_days d USING ${pairs}
      WHERE d.trading_account_id = u.account_id AND d.day = u.day`;
    await tx.$executeRaw`
      INSERT INTO trading_days (day, trading_account_id, brand_id, trader_id, trades, lots_hundredths,
        volume_cents, profit_cents, updated_at)
      SELECT u.day, t.trading_account_id, MIN(t.brand_id), MIN(t.trader_id), COUNT(*)::int,
        SUM(t.lots_hundredths), SUM(COALESCE(t.notional_base_cents, 0)), SUM(COALESCE(t.profit_base_cents, 0)),
        now()
      FROM ${pairs}
      JOIN trades t ON t.trading_account_id = u.account_id
        AND t.closed_at >= u.day AND t.closed_at < u.day + 1
      GROUP BY u.day, t.trading_account_id`;
  };
  if ('$transaction' in prisma) await prisma.$transaction(run);
  else await run(prisma);
}

/** Trades stored before their day's rate was known: converts them once it is. */
export async function convertPendingTrades(
  prisma: PrismaClient,
  opts: { limit?: number } = {},
): Promise<number> {
  const pending = await prisma.trade.findMany({
    where: { notionalBaseCents: null },
    orderBy: { closedAt: 'asc' },
    take: opts.limit ?? 500,
    select: {
      id: true,
      tradingAccountId: true,
      currency: true,
      closedAt: true,
      notionalCents: true,
      profitCents: true,
      feeCents: true,
      spreadCents: true,
      brand: { select: { baseCurrency: true } },
    },
  });
  const touched = new Map<string, { accountId: string; day: string }>();
  for (const t of pending) {
    const rate = await fxRate(prisma, t.currency, t.brand.baseCurrency, t.closedAt);
    if (rate == null) continue;
    await prisma.trade.update({
      where: { id: t.id },
      data: {
        notionalBaseCents: BigInt(Math.round(Number(t.notionalCents) * rate)),
        profitBaseCents: BigInt(Math.round(Number(t.profitCents) * rate)),
        feeBaseCents: t.feeCents == null ? null : BigInt(Math.round(Number(t.feeCents) * rate)),
        spreadBaseCents: t.spreadCents == null ? null : BigInt(Math.round(Number(t.spreadCents) * rate)),
      },
    });
    touched.set(`${t.tradingAccountId}|${dayOf(t.closedAt)}`, {
      accountId: t.tradingAccountId,
      day: dayOf(t.closedAt),
    });
  }
  await sumTradingDays(prisma, [...touched.values()]);
  return touched.size;
}
