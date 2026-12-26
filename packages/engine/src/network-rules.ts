/**
 * Network depth (SPEC MT-4, BEY-12) as pure functions.
 *
 * Split commission (MT-4)
 *   A sub can give a set share of every commission they earn to their master. The programme pays
 *   the same in all: the sub keeps the rest. Each commission of the sub (any kind, either sign,
 *   corrections included) gets two rows: the sub's share given up (the opposite sign) and the
 *   master's (same sign), rounded once, so the two always add up to zero.
 *
 * Binary bonus (BEY-12)
 *   A partner placed in the binary tree has a left and a right leg (everyone placed below them on
 *   that side). Per week or month, each leg's volume (net revenue or trading volume of the
 *   partners in it) is added to what the leg carried in; the smaller of the two is "paired" and
 *   pays a percentage, up to a cap. With carry-forward, what is left of each leg goes to the next
 *   period (a leg can go below zero after refunds, which then takes from later pairing: refunds
 *   are clawed back through the tree), optionally capped.
 */
import { z } from 'zod';
import { percentOf, percentUnits } from './calc';
import { signedPercentOf } from './override-rules';
import { type Period, percentSchema, periodByKey, periodOf } from './tier-rules';

// ─── Split commission ─────────────────────────────────────────────

/** The master's part of a sub's commission at `percent`; the sub gives up the same, negated. */
export function splitShare(amountCents: number, percent: string): number {
  return signedPercentOf(amountCents, percent);
}

/** A percentage's units, or -1 when it does not read (the field's own check reports it). */
const unitsOf = (v: string): number => {
  try {
    return percentUnits(v);
  } catch {
    return -1;
  }
};

/** A split percentage: above 0 and below 100, at most 4 decimals. */
export const splitPercentSchema = percentSchema.refine((v) => {
  const u = unitsOf(v);
  return u > 0 && u < 1_000_000;
}, 'a share above 0% and below 100%');

// ─── Binary bonus ─────────────────────────────────────────────────

export const BINARY_BASES = ['NET_REVENUE', 'TRADING_VOLUME'] as const;
export type BinaryBasis = (typeof BINARY_BASES)[number];
export const BINARY_PERIODS = ['WEEK', 'MONTH'] as const;
export type BinaryPeriod = (typeof BINARY_PERIODS)[number];
const MAX_CENTS = 100_000_000_000; // $1bn

const cents = z.number().int().min(1).max(MAX_CENTS);

export const binarySchema = z
  .object({
    /** What a leg's volume is: its partners' net revenue (sales less refunds) or traders' volume */
    basis: z.enum(BINARY_BASES).default('NET_REVENUE'),
    /** Paid on the paired volume */
    percent: percentSchema.refine((v) => unitsOf(v) > 0, 'a percentage above 0'),
    period: z.enum(BINARY_PERIODS).default('MONTH'),
    /** The most one period pays (unset = no cap) */
    capCents: cents.nullish(),
    /** Carry what did not pair to the next period */
    carry: z.boolean().default(true),
    /** The most a leg carries forward (unset = no cap) */
    carryCapCents: cents.nullish(),
  })
  .strict();
export type BinaryRules = z.infer<typeof binarySchema>;

/** A stored plan's binary bonus, or null when it has none (or it no longer reads). */
export function readBinary(raw: unknown): BinaryRules | null {
  if (raw == null) return null;
  const r = binarySchema.safeParse(raw);
  return r.success ? r.data : null;
}

export interface BinaryInput {
  leftCents: number;
  rightCents: number;
  carryInLeft: number;
  carryInRight: number;
}

export interface BinaryResult extends BinaryInput {
  pairedCents: number;
  /** What the period pays, after the cap */
  bonusCents: number;
  capped: boolean;
  carryOutLeft: number;
  carryOutRight: number;
}

/** One period's pairing. */
export function binaryPair(rules: BinaryRules, input: BinaryInput): BinaryResult {
  const left = input.carryInLeft + input.leftCents;
  const right = input.carryInRight + input.rightCents;
  const pairedCents = Math.max(0, Math.min(left, right));
  const raw = percentOf(pairedCents, rules.percent);
  const capped = rules.capCents != null && raw > rules.capCents;
  const bonusCents = capped ? (rules.capCents as number) : raw;
  const carryOut = (rest: number) => {
    if (!rules.carry) return 0;
    return rules.carryCapCents != null ? Math.min(rest, rules.carryCapCents) : rest;
  };
  return {
    ...input,
    pairedCents,
    bonusCents,
    capped,
    carryOutLeft: carryOut(left - pairedCents),
    carryOutRight: carryOut(right - pairedCents),
  };
}

// ─── Weeks (ISO, Monday first, UTC) ───────────────────────────────

const DAY_MS = 86_400_000;

/** The ISO week an instant falls in: key "2026-W49". */
export function weekOf(at: Date): Period {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const weekday = (day.getUTCDay() + 6) % 7; // Monday 0
  const start = new Date(day.getTime() - weekday * DAY_MS);
  // The ISO year is the year of the week's Thursday
  const thursday = new Date(start.getTime() + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / DAY_MS / 7) + 1;
  return {
    key: `${year}-W${String(week).padStart(2, '0')}`,
    start,
    end: new Date(start.getTime() + 7 * DAY_MS),
  };
}

/** A binary period by key: "2026-W49" or "2026-11". */
export function binaryPeriodByKey(key: string): Period | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(key);
  if (!m) return /^\d{4}-\d{2}$/.test(key) ? periodByKey(key) : null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > 53) return null;
  // Week 1 holds 4 January
  const w1 = weekOf(new Date(Date.UTC(year, 0, 4)));
  const p = weekOf(new Date(w1.start.getTime() + (week - 1) * 7 * DAY_MS));
  return p.key === key ? p : null;
}

/** The binary period an instant falls in. */
export function binaryPeriodOf(at: Date, period: BinaryPeriod): Period {
  return period === 'WEEK' ? weekOf(at) : periodOf(at, 'MONTH');
}

/** The period before this one. */
export function previousBinaryPeriod(p: Period, period: BinaryPeriod): Period {
  return binaryPeriodOf(new Date(p.start.getTime() - 1), period);
}

/** The last `n` ended periods, oldest first (the order carry-forward is worked out in). */
export function endedBinaryPeriods(now: Date, period: BinaryPeriod, n: number): Period[] {
  const out: Period[] = [];
  let p = binaryPeriodOf(now, period);
  for (let i = 0; i < n; i++) {
    p = previousBinaryPeriod(p, period);
    out.unshift(p);
  }
  return out;
}

// ─── Words ────────────────────────────────────────────────────────

const money = (c: number, currency: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).format(c / 100);

/** A plan's binary bonus in words, for partners and lists. */
export function binaryText(rules: BinaryRules | null, currency = 'USD'): string {
  if (!rules) return '';
  const what = rules.basis === 'TRADING_VOLUME' ? 'trading volume' : 'net revenue';
  const every = rules.period === 'WEEK' ? 'week' : 'month';
  const parts = [`${rules.percent}% of your weaker binary leg's ${what} each ${every}`];
  if (rules.capCents != null) parts.push(`up to ${money(rules.capCents, currency)}`);
  if (rules.carry)
    parts.push(
      rules.carryCapCents != null
        ? `the rest carried forward (up to ${money(rules.carryCapCents, currency)} a leg)`
        : 'the rest carried forward',
    );
  return parts.join(', ');
}
