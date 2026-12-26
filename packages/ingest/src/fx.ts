/**
 * Rates from the European Central Bank (free, public), fetched daily by the worker. The lookup
 * (fxRate, used to convert sales to the base currency at the event's date, EVT-6) lives in
 * @fb/engine with the payout-currency conversion.
 */
import type { Prisma, PrismaClient } from '@fb/db';

export { fxRate, MAX_RATE_AGE_DAYS } from '@fb/engine';

type Db = PrismaClient | Prisma.TransactionClient;

export interface Rate {
  currency: string;
  date: Date;
  usdPerUnit: number;
}

/**
 * The ECB daily reference rates XML (https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml)
 * gives "1 EUR = x CUR". Converted to US dollars per unit, EUR included.
 */
export function parseEcbDaily(xml: string): Rate[] {
  const date = xml.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];
  if (!date) throw new Error('ECB rates: no date found');
  const perEur = new Map<string, number>();
  for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g))
    perEur.set(m[1], Number(m[2]));
  const usd = perEur.get('USD');
  if (!usd) throw new Error('ECB rates: no USD rate');
  const d = new Date(`${date}T00:00:00Z`);
  const out: Rate[] = [{ currency: 'EUR', date: d, usdPerUnit: usd }];
  for (const [cur, r] of perEur)
    if (cur !== 'USD' && r > 0) out.push({ currency: cur, date: d, usdPerUnit: usd / r });
  return out;
}

export async function storeRates(db: Db, rates: Rate[], source: string): Promise<number> {
  for (const r of rates) {
    await db.fxRate.upsert({
      where: { currency_rateDate: { currency: r.currency, rateDate: r.date } },
      create: { currency: r.currency, rateDate: r.date, usdPerUnit: r.usdPerUnit.toFixed(10), source },
      update: { usdPerUnit: r.usdPerUnit.toFixed(10), source },
    });
  }
  return rates.length;
}
