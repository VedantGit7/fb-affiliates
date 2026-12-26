/**
 * IB plans on trading data (SPEC IB-1..5): the records of a plan version, which trades they pay
 * for, and how much, for the trader's partner and each master above them. Pure functions; the
 * settlement that reads trades and writes commissions is in ib-settle.ts.
 *
 * A record pays on one KPI of a closed trade:
 *
 *   PER_UNIT     rate (cents) for every `divisor` units: lots, volume in the base currency's
 *                units (e.g. $20 per 1,000,000), trades, or spread / fee in currency units
 *   PERCENT      rate % of the volume, spread or fee (money KPIs only)
 *   PER_ACCOUNT  rate (cents) once per trading account, on its first trade that meets the
 *                record's conditions
 *
 * `masterRates[n − 1]` is what the partner's master n levels up earns, worked out the same way.
 * Amounts are kept in fractions of a cent and rounded once per partner, level and day.
 */
import { z } from 'zod';

export const IB_KPIS = ['LOTS', 'VOLUME', 'TRADES', 'SPREAD', 'FEE'] as const;
export type IbKpi = (typeof IB_KPIS)[number];
export const IB_MODES = ['PER_UNIT', 'PERCENT', 'PER_ACCOUNT'] as const;
export type IbMode = (typeof IB_MODES)[number];
export const TRADING_STAGES = ['PHASE_1', 'PHASE_2', 'FUNDED'] as const;
export const IB_MAX_LEVELS = 10;
export const IB_MAX_RECORDS = 20;

/** KPIs that are money (base-currency cents on the trade) */
const MONEY_KPIS: readonly IbKpi[] = ['VOLUME', 'SPREAD', 'FEE'];

const country = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'a country is two letters');
/** A rate: cents (per unit, per account) or a percentage; up to 4 decimals */
const rate = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,9}(\.\d{1,4})?$/.test(v), 'a rate is a number ≥ 0 with up to 4 decimals');

export const ibConditionsSchema = z
  .object({
    /** The trade's symbol is in one of these instrument groups */
    instrumentGroupIds: z.array(z.string().min(1).max(64)).max(50).optional(),
    /** The account is in one of these stages (challenge phases or funded) */
    stages: z.array(z.enum(TRADING_STAGES)).min(1).max(3).optional(),
    /** The position was open at least this long (stops scalping abuse) */
    minDurationSeconds: z
      .number()
      .int()
      .min(1)
      .max(30 * 86_400)
      .optional(),
    allowCountries: z.array(country).max(250).optional(),
    blockCountries: z.array(country).max(250).optional(),
  })
  .strict();
export type IbConditions = z.infer<typeof ibConditionsSchema>;

export const ibRecordSchema = z
  .object({
    kpi: z.enum(IB_KPIS),
    mode: z.enum(IB_MODES),
    rate,
    /** PER_UNIT: the rate is for this many units (1 lot, 1,000,000 of volume) */
    divisor: z.number().positive().max(1e12).default(1),
    masterRates: z.array(rate).max(IB_MAX_LEVELS).default([]),
    conditions: ibConditionsSchema.default({}),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.mode === 'PERCENT' && !MONEY_KPIS.includes(r.kpi))
      ctx.addIssue({ code: 'custom', path: ['mode'], message: 'a percentage needs volume, spread or fee' });
    if (r.mode === 'PERCENT' && [r.rate, ...r.masterRates].some((x) => Number(x) > 100))
      ctx.addIssue({ code: 'custom', path: ['rate'], message: 'a percentage is at most 100' });
    if (r.mode === 'PER_ACCOUNT' && r.kpi !== 'TRADES')
      ctx.addIssue({ code: 'custom', path: ['kpi'], message: 'a fixed amount per account counts trades' });
    const c = r.conditions;
    if (c.allowCountries?.length && c.blockCountries?.some((x) => c.allowCountries?.includes(x)))
      ctx.addIssue({
        code: 'custom',
        path: ['conditions'],
        message: 'a country is both allowed and blocked',
      });
  });
export type IbRecord = z.infer<typeof ibRecordSchema>;

export const ibRecordsSchema = z.array(ibRecordSchema).min(1, 'a version needs a record').max(IB_MAX_RECORDS);

/** A stored version's records; [] when unreadable (pays nothing, and says so). */
export function readIbRecords(value: unknown): { records: IbRecord[]; error: string | null } {
  const r = ibRecordsSchema.safeParse(value);
  return r.success
    ? { records: r.data, error: null }
    : { records: [], error: `the version's records cannot be read: ${r.error.issues[0]?.message}` };
}

/** The instrument groups a version's records name. */
export function ibGroupIds(records: readonly IbRecord[]): string[] {
  return [...new Set(records.flatMap((r) => r.conditions.instrumentGroupIds ?? []))];
}

/** A closed trade as the rules see it. Money in base-currency cents; null = not known (yet). */
export interface IbTrade {
  tradingAccountId: string;
  symbol: string;
  stage: (typeof TRADING_STAGES)[number];
  lotsHundredths: number;
  volumeCents: number | null;
  spreadCents: number | null;
  feeCents: number | null;
  openedAt: Date;
  closedAt: Date;
  traderCountry: string | null;
}

/** Instrument group ID → its symbols (upper case) */
export type IbGroups = ReadonlyMap<string, ReadonlySet<string>>;

/** null when the trade meets the record's conditions, else why not. */
export function ibConditionFailure(c: IbConditions, t: IbTrade, groups: IbGroups): string | null {
  if (c.instrumentGroupIds?.length) {
    const symbol = t.symbol.toUpperCase();
    if (!c.instrumentGroupIds.some((g) => groups.get(g)?.has(symbol)))
      return `${symbol} is not in the instrument groups`;
  }
  if (c.stages?.length && !c.stages.includes(t.stage)) return `the account is in ${t.stage}`;
  if (c.minDurationSeconds != null) {
    const held = (t.closedAt.getTime() - t.openedAt.getTime()) / 1000;
    if (held < c.minDurationSeconds)
      return `open ${Math.max(0, Math.round(held))}s, under ${c.minDurationSeconds}s`;
  }
  const where = t.traderCountry?.toUpperCase() ?? null;
  if (c.allowCountries?.length && (!where || !c.allowCountries.includes(where)))
    return `the trader is not from ${c.allowCountries.join(', ')}`;
  if (where && c.blockCountries?.includes(where)) return `traders from ${where} are excluded`;
  return null;
}

/** The trade's value of a KPI, in the record's units; null when it is not known. */
export function ibUnits(kpi: IbKpi, mode: IbMode, t: IbTrade): number | null {
  switch (kpi) {
    case 'LOTS':
      return t.lotsHundredths / 100;
    case 'TRADES':
      return 1;
    default: {
      const cents = kpi === 'VOLUME' ? t.volumeCents : kpi === 'SPREAD' ? t.spreadCents : t.feeCents;
      if (cents == null) return null;
      // A percentage is of the cents; per unit counts whole currency units
      return mode === 'PERCENT' ? cents : cents / 100;
    }
  }
}

/** What one rate pays on a value, in (fractional) cents. */
function pay(mode: IbMode, rateText: string | undefined, units: number, divisor: number): number {
  const r = Number(rateText ?? 0);
  if (!r) return 0;
  if (mode === 'PERCENT') return (units * r) / 100;
  if (mode === 'PER_ACCOUNT') return r;
  return (r * units) / divisor;
}

export interface IbRecordTotal {
  record: number;
  kpi: IbKpi;
  mode: IbMode;
  /** Trades that met the conditions (and, per account, the accounts paid) */
  trades: number;
  units: number;
  /** Fractional cents: [0] the partner, [n] the master n levels up */
  cents: number[];
}

export interface IbTotals {
  /** Fractional cents by level: [0] the partner, [n] their master n levels up */
  cents: number[];
  records: IbRecordTotal[];
  trades: number;
  /** Trades whose money KPI is not in the base currency yet (no rate for the day) */
  waitingForRate: number;
  skipped: { reason: string; trades: number }[];
}

/**
 * What a set of closed trades pays under a version's records. `paidAccounts` holds
 * "record|account" for accounts that already had their once-per-account amount; the accounts
 * paid here are added to it.
 */
export function ibTotals(
  records: readonly IbRecord[],
  trades: readonly IbTrade[],
  ctx: { groups: IbGroups; paidAccounts?: Set<string> },
): IbTotals {
  const levels = 1 + Math.max(0, ...records.map((r) => r.masterRates.length));
  const out: IbTotals = {
    cents: Array(levels).fill(0),
    records: records.map((r, i) => ({
      record: i,
      kpi: r.kpi,
      mode: r.mode,
      trades: 0,
      units: 0,
      cents: Array(1 + r.masterRates.length).fill(0),
    })),
    trades: trades.length,
    waitingForRate: 0,
    skipped: [],
  };
  const skip = new Map<string, number>();
  const paid = ctx.paidAccounts ?? new Set<string>();
  const ordered = [...trades].sort((a, b) => a.closedAt.getTime() - b.closedAt.getTime());
  for (const t of ordered) {
    let waiting = false;
    records.forEach((r, i) => {
      const failure = ibConditionFailure(r.conditions, t, ctx.groups);
      if (failure) {
        const reason = `record ${i + 1}: ${failure}`;
        skip.set(reason, (skip.get(reason) ?? 0) + 1);
        return;
      }
      const units = ibUnits(r.kpi, r.mode, t);
      if (units == null) {
        waiting = true;
        return;
      }
      const total = out.records[i];
      if (r.mode === 'PER_ACCOUNT') {
        const key = `${i}|${t.tradingAccountId}`;
        if (paid.has(key)) return;
        paid.add(key);
      }
      total.trades++;
      total.units += r.mode === 'PER_ACCOUNT' ? 1 : units;
      const rates = [r.rate, ...r.masterRates];
      rates.forEach((rt, level) => {
        const c = pay(r.mode, rt, units, r.divisor);
        total.cents[level] += c;
        out.cents[level] += c;
      });
    });
    if (waiting) out.waitingForRate++;
  }
  out.skipped = [...skip].map(([reason, n]) => ({ reason, trades: n }));
  return out;
}

/** Cents rounded half away from zero. */
export function roundCents(c: number): number {
  return Math.sign(c) * Math.round(Math.abs(c));
}

/** One sentence for what a version pays, for the partner portal and lists. */
export function ibHeadline(records: readonly IbRecord[], currencySymbol = '$'): string {
  const money = (cents: string) =>
    `${currencySymbol}${(Number(cents) / 100).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
  const per = (r: IbRecord) => {
    const unit: Record<IbKpi, string> = {
      LOTS: 'lot',
      VOLUME: `${currencySymbol}1 of volume`,
      TRADES: 'trade',
      SPREAD: `${currencySymbol}1 of spread`,
      FEE: `${currencySymbol}1 of trading fees`,
    };
    if (r.mode === 'PER_ACCOUNT') return `${money(r.rate)} per trading account`;
    if (r.mode === 'PERCENT')
      return `${Number(r.rate)}% of ${r.kpi === 'VOLUME' ? 'volume' : r.kpi === 'SPREAD' ? 'spread' : 'trading fees'}`;
    const d = r.divisor;
    if (d === 1) return `${money(r.rate)} per ${unit[r.kpi]}`;
    const count = d.toLocaleString('en');
    const label: Record<IbKpi, string> = {
      LOTS: `${count} lots`,
      VOLUME: `${currencySymbol}${count} of volume`,
      TRADES: `${count} trades`,
      SPREAD: `${currencySymbol}${count} of spread`,
      FEE: `${currencySymbol}${count} of trading fees`,
    };
    return `${money(r.rate)} per ${label[r.kpi]}`;
  };
  return `Earn ${records.map(per).join(' + ')} on your traders' closed trades`;
}
