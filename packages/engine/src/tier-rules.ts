/**
 * Tiered plans (SPEC COM-10) as pure functions. A tier is a rate the plan pays once the partner's
 * KPI for a period (a calendar month or quarter, UTC) reaches a threshold.
 *
 * Commissions are always made at the plan's own rate when an event is processed. When the period
 * is over, the settlement works out what the period's CPA and RevShare commissions come to at the
 * tier reached, and pays (or takes back) the difference as one TIER_ADJUSTMENT commission:
 *
 *   RETROACTIVE  the level reached by the KPI for the whole period applies to all of it
 *                (value ≥ threshold). Any KPI of the dictionary.
 *   MARGINAL     a level applies only above its threshold, like tax brackets: the 11th first
 *                purchase and later ones when the threshold is 10; for money, the part of a sale
 *                above it. Only KPIs that grow sale by sale: firstPurchases, purchases,
 *                revenueCents.
 *
 * Refunds are respected: a commission's target is scaled by what is left of it after reversals.
 * Commissions whose rate came from a product rule keep that rate. A level without a rate for a
 * kind keeps the rate of the level below it (or the plan's).
 */
import { KPI_KEY_PATTERN } from '@fb/shared/kpi';
import { z } from 'zod';
import { percentOf, percentUnits, proportion } from './calc';

export const TIER_PERIODS = ['MONTH', 'QUARTER'] as const;
export type TierPeriod = (typeof TIER_PERIODS)[number];
export const TIER_MODES = ['RETROACTIVE', 'MARGINAL'] as const;
export type TierMode = (typeof TIER_MODES)[number];
/** KPIs a marginal tier can use: each sale moves them up, so a sale has a place in the brackets */
export const MARGINAL_KPIS = ['firstPurchases', 'purchases', 'revenueCents'] as const;

/** A percentage 0–100 with at most 4 decimals, kept as text (exact) */
export const percentSchema = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => {
    try {
      percentUnits(v);
      return true;
    } catch {
      return false;
    }
  }, 'a percentage from 0 to 100, at most 4 decimals');

export const tierLevelSchema = z
  .object({
    /** The threshold, in the KPI's own units (money in cents, rates 0–1) */
    from: z.number().finite().min(0),
    revSharePercent: percentSchema.nullish(),
    cpaCents: z.number().int().min(0).max(100_000_000).nullish(),
  })
  .strict()
  .refine((l) => l.revSharePercent != null || l.cpaCents != null, {
    message: 'a tier needs a RevShare % or a CPA amount',
  });
export type TierLevel = z.infer<typeof tierLevelSchema>;

export const tiersSchema = z
  .object({
    kpi: z.string().regex(KPI_KEY_PATTERN, 'not a KPI key'),
    period: z.enum(TIER_PERIODS).default('MONTH'),
    mode: z.enum(TIER_MODES).default('RETROACTIVE'),
    levels: z.array(tierLevelSchema).min(1).max(10),
  })
  .strict()
  .superRefine((t, ctx) => {
    for (let i = 1; i < t.levels.length; i++)
      if ((t.levels[i] as TierLevel).from <= (t.levels[i - 1] as TierLevel).from)
        ctx.addIssue({
          code: 'custom',
          path: ['levels', i, 'from'],
          message: 'each tier starts above the one before',
        });
    if (t.mode === 'MARGINAL' && !(MARGINAL_KPIS as readonly string[]).includes(t.kpi))
      ctx.addIssue({
        code: 'custom',
        path: ['kpi'],
        message: `marginal tiers work on ${MARGINAL_KPIS.join(', ')} only`,
      });
  });
export type Tiers = z.infer<typeof tiersSchema>;

export function readTiers(value: unknown): { tiers: Tiers | null; warning?: string } {
  if (value == null) return { tiers: null };
  const r = tiersSchema.safeParse(value);
  return r.success ? { tiers: r.data } : { tiers: null, warning: 'unreadable tiers ignored' };
}

// ─── Periods ──────────────────────────────────────────────────────

export interface Period {
  /** "2026-11" or "2026-Q4" */
  key: string;
  start: Date;
  /** Exclusive */
  end: Date;
}

/** The period an instant falls in (UTC; start inclusive, end exclusive). */
export function periodOf(at: Date, period: TierPeriod): Period {
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth();
  if (period === 'MONTH')
    return {
      key: `${y}-${String(m + 1).padStart(2, '0')}`,
      start: new Date(Date.UTC(y, m, 1)),
      end: new Date(Date.UTC(y, m + 1, 1)),
    };
  const q = Math.floor(m / 3);
  return {
    key: `${y}-Q${q + 1}`,
    start: new Date(Date.UTC(y, q * 3, 1)),
    end: new Date(Date.UTC(y, q * 3 + 3, 1)),
  };
}

/** The period with this key, or null. */
export function periodByKey(key: string): Period | null {
  const m = /^(\d{4})-(?:(\d{2})|Q([1-4]))$/.exec(key);
  if (!m) return null;
  const y = Number(m[1]);
  if (m[2]) {
    const month = Number(m[2]);
    if (month < 1 || month > 12) return null;
    return periodOf(new Date(Date.UTC(y, month - 1, 1)), 'MONTH');
  }
  return periodOf(new Date(Date.UTC(y, (Number(m[3]) - 1) * 3, 1)), 'QUARTER');
}

/** The last `n` periods that have ended by `now`, newest first. */
export function endedPeriods(now: Date, period: TierPeriod, n: number): Period[] {
  const out: Period[] = [];
  let p = periodOf(now, period);
  for (let i = 0; i < n; i++) {
    p = periodOf(new Date(p.start.getTime() - 1), period);
    out.push(p);
  }
  return out;
}

// ─── Levels and rates ─────────────────────────────────────────────

/** Index of the level a retroactive tier reaches (value ≥ from), or -1 for the plan's own rate. */
export function levelReached(levels: readonly TierLevel[], value: number | null | undefined): number {
  if (value == null) return -1;
  let found = -1;
  levels.forEach((l, i) => {
    if (value >= l.from) found = i;
  });
  return found;
}

/** Index of the level a marginal position is in (position > from), or -1. */
function levelAbove(levels: readonly TierLevel[], position: number): number {
  let found = -1;
  levels.forEach((l, i) => {
    if (position > l.from) found = i;
  });
  return found;
}

export interface TierPlanRates {
  cpaCents: number | null;
  revSharePercent: string | null;
}

/** The rate a level pays for a kind: its own, else the level below's, else the plan's. */
export function rateAt(
  levels: readonly TierLevel[],
  level: number,
  kind: 'CPA' | 'REVSHARE',
  plan: TierPlanRates,
): string | number | null {
  for (let i = level; i >= 0; i--) {
    const l = levels[i] as TierLevel;
    const r = kind === 'CPA' ? l.cpaCents : l.revSharePercent;
    if (r != null) return r;
  }
  return kind === 'CPA' ? plan.cpaCents : plan.revSharePercent;
}

// ─── Settlement ───────────────────────────────────────────────────

/** A sale of the partner's in the period, in time order (every plan; it moves the KPI). */
export interface TierSale {
  eventId: string;
  isFirstPurchase: boolean;
  /** PURCHASE or RESET */
  netBaseCents: number;
}

/** One kind of the plan's commission on one event in the period (summed over revisions). */
export interface TierCommission {
  eventId: string;
  kind: 'CPA' | 'REVSHARE';
  /** Sum of the amounts, and of the amounts less reversals */
  grossCents: number;
  netCents: number;
  /** The RevShare base of the latest calculation */
  baseCents: number;
  /** false: the rate came from a product rule, so the tier leaves it alone */
  tierable: boolean;
}

export interface TierSettlement {
  /** Retroactive: the level reached (-1 = the plan's rate); marginal: the highest level used */
  level: number;
  value: number | null;
  /** What the commissions come to at the tier, and what they come to now */
  targetCents: number;
  currentCents: number;
  /** targetCents − currentCents */
  adjustmentCents: number;
  /** Commissions per level used (level → count) */
  byLevel: Record<string, number>;
}

/**
 * What a period's commissions should come to under the tiers. `value` is the KPI for the whole
 * period (retroactive); `sales` are the partner's sales in time order (marginal).
 */
export function settleTiers(
  tiers: Tiers,
  plan: TierPlanRates,
  input: { value: number | null; sales: readonly TierSale[]; commissions: readonly TierCommission[] },
): TierSettlement {
  const byEvent = new Map<string, TierCommission[]>();
  for (const c of input.commissions) byEvent.set(c.eventId, [...(byEvent.get(c.eventId) ?? []), c]);

  // Each event's level (and, for money brackets, the base split across levels)
  type Place = { level: number; split?: { level: number; part: number; of: number }[] };
  const places = new Map<string, Place>();
  if (tiers.mode === 'RETROACTIVE') {
    const level = levelReached(tiers.levels, input.value);
    for (const id of byEvent.keys()) places.set(id, { level });
  } else {
    let running = 0;
    for (const s of input.sales) {
      if (tiers.kpi === 'revenueCents') {
        const from = running;
        running += Math.max(0, s.netBaseCents);
        const split: { level: number; part: number; of: number }[] = [];
        const bounds = [0, ...tiers.levels.map((l) => l.from), Number.POSITIVE_INFINITY];
        for (let i = 0; i < bounds.length - 1; i++) {
          const lo = Math.max(from, bounds[i] as number);
          const hi = Math.min(running, bounds[i + 1] as number);
          if (hi > lo) split.push({ level: i - 1, part: hi - lo, of: running - from });
        }
        places.set(s.eventId, { level: levelAbove(tiers.levels, running), split });
      } else {
        if (tiers.kpi === 'purchases' || s.isFirstPurchase) running += 1;
        places.set(s.eventId, { level: levelAbove(tiers.levels, running) });
      }
    }
  }

  let targetCents = 0;
  let currentCents = 0;
  let top = -1;
  const byLevel: Record<string, number> = {};
  for (const [eventId, list] of byEvent) {
    const place = places.get(eventId) ?? { level: -1 };
    for (const c of list) {
      currentCents += c.netCents;
      if (!c.tierable || c.grossCents <= 0) {
        targetCents += c.netCents;
        continue;
      }
      let full: number;
      if (c.kind === 'CPA') {
        full = Number(rateAt(tiers.levels, place.level, 'CPA', plan) ?? 0);
      } else if (place.split?.length) {
        // The base split across the brackets the sale spans; the last part takes the rounding
        let left = c.baseCents;
        full = 0;
        place.split.forEach((p, i) => {
          const part =
            i === (place.split as unknown[]).length - 1 ? left : proportion(c.baseCents, p.part, p.of);
          left -= part;
          full += percentOf(part, rateAt(tiers.levels, p.level, 'REVSHARE', plan) ?? 0);
        });
      } else {
        full = percentOf(c.baseCents, rateAt(tiers.levels, place.level, 'REVSHARE', plan) ?? 0);
      }
      // What is left after refunds, at the tier's rate
      const target =
        c.netCents >= c.grossCents ? full : proportion(full, Math.max(0, c.netCents), c.grossCents);
      targetCents += target;
      top = Math.max(top, place.level);
      byLevel[String(place.level)] = (byLevel[String(place.level)] ?? 0) + 1;
    }
  }
  return {
    level: tiers.mode === 'RETROACTIVE' ? levelReached(tiers.levels, input.value) : top,
    value: input.value,
    targetCents,
    currentCents,
    adjustmentCents: targetCents - currentCents,
    byLevel,
  };
}

/** Where a partner stands in the current period: the level reached and the next threshold. */
export function tierProgress(
  tiers: Tiers,
  value: number | null,
): { level: number; next: { level: number; from: number; missing: number } | null } {
  // Marginal tiers start above the threshold; for showing progress, reaching it is enough
  const level = levelReached(tiers.levels, value);
  const nextLevel = tiers.levels[level + 1];
  return {
    level,
    next: nextLevel
      ? { level: level + 1, from: nextLevel.from, missing: Math.max(0, nextLevel.from - (value ?? 0)) }
      : null,
  };
}
