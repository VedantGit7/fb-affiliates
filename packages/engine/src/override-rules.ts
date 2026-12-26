/**
 * Master overrides (SPEC MT-2, MT-3) as pure functions. A partner's plan can pay them a share of
 * what their sub-affiliates earn, at any depth:
 *
 *   levels   the rate for each level below the partner: level 1 is their own subs, level 2 the
 *            subs' subs, and so on; an empty level pays nothing
 *   deeper   one rate for every level below the last one listed (no limit on depth); unset = none
 *   basis    COMMISSION   the rate of each commission the sub earns (any kind, either sign, so a
 *                         deduction or a correction down takes the override down too)
 *            NET_REVENUE  the rate of the sale's net revenue, once per sale: on the sub's RevShare
 *                         commission for it, or their CPA when there is no RevShare. Later
 *                         corrections of the sub's rate do not change the sale, so they get none
 *
 * The rate is the master's: the plan in force for the master when the sub's commission was made.
 */
import { z } from 'zod';
import { percentOf, percentUnits } from './calc';
import { percentSchema } from './tier-rules';

export const OVERRIDE_BASES = ['COMMISSION', 'NET_REVENUE'] as const;
export type OverrideBasis = (typeof OVERRIDE_BASES)[number];
/** Levels a plan can list one by one; deeper ones share the `deeper` rate */
export const MAX_OVERRIDE_LEVELS = 20;

const positive = (v: string | null | undefined): boolean => {
  try {
    return v != null && percentUnits(v) > 0;
  } catch {
    return false; // reported by the field's own check
  }
};

export const overridesSchema = z
  .object({
    basis: z.enum(OVERRIDE_BASES).default('COMMISSION'),
    levels: z.array(percentSchema.nullable()).max(MAX_OVERRIDE_LEVELS).default([]),
    deeper: percentSchema.nullish(),
  })
  .strict()
  .refine((o) => o.levels.some(positive) || positive(o.deeper), {
    message: 'set a rate for at least one level',
    path: ['levels'],
  });
export type Overrides = z.infer<typeof overridesSchema>;

/** A stored plan's overrides, or null when it has none (or they no longer read). */
export function readOverrides(raw: unknown): Overrides | null {
  if (raw == null) return null;
  const r = overridesSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** The master's rate for a sub `level` levels below them (1 = their own sub), or null. */
export function overrideRate(o: Overrides, level: number): string | null {
  if (!Number.isInteger(level) || level < 1) return null;
  const rate = level <= o.levels.length ? (o.levels[level - 1] ?? null) : (o.deeper ?? null);
  return positive(rate) ? rate : null;
}

/** The sub's commission an override is worked out from. */
export interface OverrideSource {
  kind: string;
  amountCents: number;
  /** What the sub's commission was worked out on (the sale's net revenue for CPA and RevShare) */
  baseCents: number | null;
  revision: number;
  /** NET_REVENUE: this commission carries the sale (see the header) */
  carriesSale: boolean;
}

export interface OverrideLine {
  amountCents: number;
  baseCents: number;
  /** As a fraction, like other commissions */
  rate: number;
  calc: Record<string, string | number | boolean | null>;
}

/** A percentage of a signed amount, rounded half away from zero. */
export function signedPercentOf(cents: number, percent: string): number {
  return cents < 0 ? -percentOf(-cents, percent) : percentOf(cents, percent);
}

/** What the master `level` levels up earns on the sub's commission, or null (nothing). */
export function overrideLine(o: Overrides, level: number, src: OverrideSource): OverrideLine | null {
  const rate = overrideRate(o, level);
  if (!rate) return null;
  let baseCents: number;
  if (o.basis === 'NET_REVENUE') {
    if (!src.carriesSale || src.revision > 0 || !src.baseCents || src.baseCents <= 0) return null;
    baseCents = src.baseCents;
  } else baseCents = src.amountCents;
  const amountCents = signedPercentOf(baseCents, rate);
  if (amountCents === 0) return null;
  return {
    amountCents,
    baseCents,
    rate: percentUnits(rate) / 1_000_000,
    calc: { override: true, basis: o.basis, level, percent: rate, sourceKind: src.kind, baseCents },
  };
}

/**
 * NET_REVENUE: which of a sale's commissions carries it, from the kinds the sub earned on the
 * sale (first version only): RevShare, else CPA.
 */
export function carriesSale(kind: string, kindsOnSale: readonly string[]): boolean {
  if (kind === 'REVSHARE') return true;
  return kind === 'CPA' && !kindsOnSale.includes('REVSHARE');
}

/** A short description of a plan's overrides, for lists. */
export function overridesText(o: Overrides | null): string {
  if (!o) return '';
  const parts = o.levels.map((r, i) => (positive(r) ? `L${i + 1} ${r}%` : null)).filter(Boolean);
  if (positive(o.deeper)) parts.push(`L${o.levels.length + 1}+ ${o.deeper}%`);
  return `${parts.join(', ')} of subs' ${o.basis === 'NET_REVENUE' ? 'net revenue' : 'commission'}`;
}
