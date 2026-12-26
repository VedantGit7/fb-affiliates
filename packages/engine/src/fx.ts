/**
 * Exchange rates (EVT-6 for incoming sales, payout currency for payments, P2 step 2.7). Rates live
 * in fx_rates as "US dollars per unit"; any base currency works by crossing through USD. Rates are
 * fetched daily from the European Central Bank (about 30 currencies) or entered by finance for the
 * rest (Payouts → Exchange rates). A rate may be up to MAX_RATE_AGE_DAYS old (weekends and
 * holidays have none). The dollar stablecoins (USDT, USDC) are worth one dollar unless finance
 * enters a rate for them.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { PEGGED_TO_USD } from '@fb/shared/currencies';

type Db = PrismaClient | Prisma.TransactionClient;

/** How far back a rate may be used. */
export const MAX_RATE_AGE_DAYS = 7;

const DAY = 86_400_000;
export const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export interface UsdRate {
  usdPerUnit: number;
  /** The rate's date; null for the built-in one-dollar stablecoin rate */
  date: Date | null;
  source: string;
}

/** US dollars per unit of `currency` on `at`, or null when no rate is known for that day. */
export async function usdRate(db: Db, currency: string, at: Date): Promise<UsdRate | null> {
  if (currency === 'USD') return { usdPerUnit: 1, date: null, source: 'fixed' };
  const to = utcDay(at);
  const from = new Date(to.getTime() - MAX_RATE_AGE_DAYS * DAY);
  const row = await db.fxRate.findFirst({
    where: { currency, rateDate: { gte: from, lte: to } },
    orderBy: { rateDate: 'desc' },
  });
  if (row) return { usdPerUnit: Number(row.usdPerUnit), date: row.rateDate, source: row.source };
  if (PEGGED_TO_USD.has(currency)) return { usdPerUnit: 1, date: null, source: 'pegged' };
  return null;
}

/** Base-currency units per unit of `currency` on `at`, or null when no rate is known yet. */
export async function fxRate(db: Db, currency: string, base: string, at: Date): Promise<number | null> {
  if (currency === base) return 1;
  const [c, b] = await Promise.all([usdRate(db, currency, at), usdRate(db, base, at)]);
  return c == null || b == null ? null : c.usdPerUnit / b.usdPerUnit;
}
