/**
 * Payment-cycle arithmetic (SPEC FIN-2, FIN-4): which cycle is due, when the next one is, and
 * the payout fee. Pure functions, no database; all dates are UTC.
 */
import { percentOf } from './calc';

export type FrequencyKey = 'MONTHLY' | 'WEEKLY' | 'ADHOC';

export interface CycleSettings {
  /** Monthly cycles close on this day of the month, 1–28 */
  day: number;
  /** Weekly cycles close on this ISO weekday, 1 = Monday … 7 = Sunday */
  weekday: number;
}

export interface DueCycle {
  label: string;
  /** Commissions whose hold ended by this moment are collected */
  cutoff: Date;
}

const DAY = 86_400_000;

function midnight(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/** ISO weekday, 1 = Monday … 7 = Sunday. */
export function isoWeekday(at: Date): number {
  return at.getUTCDay() === 0 ? 7 : at.getUTCDay();
}

/** ISO 8601 week label of a date, e.g. "2026-W49". */
export function isoWeekLabel(at: Date): string {
  const d = midnight(at);
  // The Thursday of this week decides the ISO year
  const thursday = new Date(d.getTime() + (4 - isoWeekday(d)) * DAY);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.floor((thursday.getTime() - yearStart) / DAY / 7) + 1;
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function monthLabel(at: Date): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * The latest cycle of a frequency that is due at `now`: its cutoff is the last cycle day (or
 * weekday) at 00:00 UTC on or before now. Ad hoc cycles are never due on their own.
 */
export function dueCycle(frequency: FrequencyKey, now: Date, s: CycleSettings): DueCycle | null {
  if (frequency === 'MONTHLY') {
    let cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), s.day));
    if (cutoff > now) cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, s.day));
    return { label: monthLabel(cutoff), cutoff };
  }
  if (frequency === 'WEEKLY') {
    const today = midnight(now);
    const back = (isoWeekday(today) - s.weekday + 7) % 7;
    const cutoff = new Date(today.getTime() - back * DAY);
    return { label: isoWeekLabel(cutoff), cutoff };
  }
  return null;
}

/** When the next cycle of a frequency closes, after `now` (null for ad hoc). */
export function nextCycleDate(frequency: FrequencyKey, now: Date, s: CycleSettings): Date | null {
  const due = dueCycle(frequency, now, s);
  if (!due) return null;
  if (frequency === 'MONTHLY')
    return new Date(Date.UTC(due.cutoff.getUTCFullYear(), due.cutoff.getUTCMonth() + 1, s.day));
  return new Date(due.cutoff.getTime() + 7 * DAY);
}

/** A label for an ad hoc cycle run by staff, unique to the minute. */
export function adhocLabel(now: Date): string {
  return `adhoc-${now.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}`;
}

export interface FeeRule {
  paidBy: 'company' | 'affiliate';
  fixedCents: number;
  percent: number;
}

/** The fee rule of a payout method, read leniently from its JSON column. */
export function readFeeRule(value: unknown): FeeRule {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
  return {
    paidBy: v.paidBy === 'affiliate' ? 'affiliate' : 'company',
    fixedCents: Math.round(num(v.fixedCents)),
    percent: Math.min(num(v.percent), 100),
  };
}

/**
 * The fee on a payout (FIN-4): fixed plus a percentage of the amount. When the affiliate pays it,
 * it comes off what they receive; when the company pays, they receive the full amount.
 */
export function payoutFee(amountCents: number, rule: FeeRule): { feeCents: number; receivedCents: number } {
  if (amountCents <= 0) return { feeCents: 0, receivedCents: 0 };
  const fee = Math.min(rule.fixedCents + percentOf(amountCents, rule.percent), amountCents);
  return { feeCents: fee, receivedCents: rule.paidBy === 'affiliate' ? amountCents - fee : amountCents };
}

/**
 * Why a payment cannot be sent and its balance carries to the next cycle, or null when it can
 * (FIN-2: minimum payout per method).
 */
export function carryReason(
  payableCents: number,
  method: { enabled: boolean; minAmountCents: number } | null,
): string | null {
  if (!method) return 'no payout account';
  if (!method.enabled) return 'the payout method is turned off';
  if (payableCents <= 0) return 'nothing to pay';
  if (payableCents < method.minAmountCents) return 'under the payout minimum';
  return null;
}

/**
 * Splits an amount across payout accounts by percentage (FIN-4b split). Each share is rounded
 * down to the cent; the cents left over go to the first (largest) share, so the parts always add
 * up to the amount.
 */
export function splitAmount(totalCents: number, percents: readonly number[]): number[] {
  if (!percents.length) return [];
  const sum = percents.reduce((s, p) => s + p, 0);
  if (sum <= 0) return percents.map((_, i) => (i === 0 ? totalCents : 0));
  const shares = percents.map((p) => Math.floor((totalCents * p) / sum));
  shares[0] += totalCents - shares.reduce((s, x) => s + x, 0);
  return shares;
}
