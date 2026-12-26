/**
 * The plan types and options added in P3 step 1, as pure functions (no database):
 *
 *   COM-14 CPL   a fixed amount per qualified sign-up, once per trader, within the plan's caps
 *          CPC   a fixed amount per unique, non-bot click, settled per day, within the caps
 *   COM-19 HWM   high-water mark for RevShare: a partner's net RevShare under a plan is paid only
 *                above its previous peak, so a loss in one month is not paid twice
 *   COM-20 FORMULA  commission written as a formula over the partner's KPIs for a month or quarter
 *
 * CPC, HWM and formula plans are settled per period like tiers (tiers.ts): each run works out what
 * the period should pay and writes only the difference from what it already paid.
 */
import { COMMISSION_KPIS, evaluateFormula, MAX_FORMULA_LENGTH, parseFormula } from '@fb/shared/kpi';
import { z } from 'zod';
import {
  type Calculation,
  type CommissionLine,
  conditionFailure,
  type KpiValues,
  type PlanInput,
  readQualification,
} from './calc';
import { TIER_PERIODS } from './tier-rules';

// ─── Caps (CPL and CPC) ───────────────────────────────────────────

const capCount = z.number().int().min(1).max(10_000_000);

export const capsSchema = z
  .object({
    /** Sign-ups (CPL) or clicks (CPC) paid per partner per day (UTC) */
    perDay: capCount.optional(),
    /** … per calendar month (UTC) */
    perMonth: capCount.optional(),
  })
  .strict()
  .refine((c) => c.perDay == null || c.perMonth == null || c.perDay <= c.perMonth, {
    message: 'the daily cap cannot be above the monthly cap',
  });
export type Caps = z.infer<typeof capsSchema>;

/** Stored caps; anything unreadable counts as no caps. */
export function readCaps(value: unknown): Caps | null {
  if (value == null) return null;
  const r = capsSchema.safeParse(value);
  return r.success && (r.data.perDay != null || r.data.perMonth != null) ? r.data : null;
}

/** How many more units may be paid today, given what was paid today and this month. */
export function capRoom(caps: Caps | null, paidToday: number, paidThisMonth: number): number {
  let room = Number.POSITIVE_INFINITY;
  if (caps?.perDay != null) room = Math.min(room, caps.perDay - paidToday);
  if (caps?.perMonth != null) room = Math.min(room, caps.perMonth - paidThisMonth);
  return Math.max(0, room);
}

function capsText(caps: Caps | null): string {
  if (!caps) return '';
  return [caps.perDay != null && `${caps.perDay} a day`, caps.perMonth != null && `${caps.perMonth} a month`]
    .filter(Boolean)
    .join(', ');
}

// ─── CPL (COM-14) ─────────────────────────────────────────────────

export interface LeadInput {
  occurredAt: Date;
  traderCountry: string | null;
  /** The trader already earned this partner a CPL */
  alreadyPaid: boolean;
  /** CPL commissions this partner already has under the plan today / this month (UTC) */
  paidToday: number;
  paidThisMonth: number;
  partnerKpis?: KpiValues;
}

/** null when a country passes the plan's country rules (COM-4), else why not. */
export function countryFailure(
  plan: Pick<PlanInput, 'qualification'>,
  country: string | null,
): string | null {
  const q = readQualification(plan.qualification).rules;
  const c = country?.toUpperCase() ?? null;
  if (q.allowCountries?.length && (!c || !q.allowCountries.includes(c)))
    return c ? `country ${c} is not allowed` : 'country unknown (the plan allows only some countries)';
  if (c && q.blockCountries?.includes(c)) return `country ${c} is blocked`;
  return null;
}

/** What a CPL plan pays for one sign-up. */
export function calculateLead(plan: PlanInput, i: LeadInput): Calculation {
  const skipped: Calculation['skipped'] = [];
  if (plan.type !== 'CPL') return { lines: [], skipped };
  const { rules: q, warning } = readQualification(plan.qualification);
  if (warning) skipped.push({ kind: 'ALL', reason: warning });
  const failure =
    countryFailure(plan, i.traderCountry) ??
    conditionFailure(q, null, i.partnerKpis) ??
    conditionFailure(q, 'CPL', i.partnerKpis);
  if (failure) return { lines: [], skipped: [...skipped, { kind: 'CPL', reason: failure }] };
  const cpl = plan.cplCents ?? 0;
  if (i.alreadyPaid)
    return { lines: [], skipped: [...skipped, { kind: 'CPL', reason: 'CPL already paid for this trader' }] };
  if (cpl <= 0) return { lines: [], skipped: [...skipped, { kind: 'CPL', reason: 'CPL amount is 0' }] };
  const caps = readCaps(plan.caps);
  if (capRoom(caps, i.paidToday, i.paidThisMonth) < 1)
    return {
      lines: [],
      skipped: [...skipped, { kind: 'CPL', reason: `the plan's cap is reached (${capsText(caps)})` }],
    };
  const line: CommissionLine = {
    kind: 'CPL',
    amountCents: cpl,
    baseCents: 0,
    rate: 0,
    calc: {
      plan: plan.name,
      planVersion: plan.version,
      cplCents: cpl,
      caps: capsText(caps) || null,
      paidToday: i.paidToday,
      paidThisMonth: i.paidThisMonth,
    },
  };
  return { lines: [line], skipped };
}

// ─── CPC (COM-14) ─────────────────────────────────────────────────

export interface ClickDayInput {
  cpcCents: number;
  caps: Caps | null;
  /** Unique, non-bot clicks of the day that pass the plan's country rules */
  clicks: number;
  /** Clicks already paid under the plan earlier this month (other days) */
  paidEarlierThisMonth: number;
}

/** What a CPC plan pays for one day's clicks. */
export function clickDay(i: ClickDayInput): { units: number; amountCents: number; capped: boolean } {
  const units = Math.min(i.clicks, capRoom(i.caps, 0, i.paidEarlierThisMonth));
  return { units, amountCents: units * Math.max(0, i.cpcCents), capped: units < i.clicks };
}

// ─── High-water mark (COM-19) ─────────────────────────────────────

export interface HwmMonth {
  /** "2026-11" */
  key: string;
  /** The month's RevShare under the plan (RevShare less payout deductions, less refunds in the month) */
  netCents: number;
}

export interface HwmStep extends HwmMonth {
  /** Net RevShare from the first month to this one */
  cumulativeCents: number;
  /** The highest cumulative value so far, never below 0: what the partner may have been paid */
  peakCents: number;
  /** The adjustments from the first month to this one: peak − cumulative (never negative) */
  adjustedTotalCents: number;
  /** This month's adjustment: the change in adjustedTotal */
  adjustmentCents: number;
}

/**
 * The high-water mark month by month. RevShare is credited as it is earned; at each month's end
 * an adjustment brings what the partner has kept to the peak of their cumulative RevShare:
 *
 *   paid so far = max(0, highest cumulative so far)
 *   adjustment  = paid so far − cumulative (held back while below the peak, released above it)
 *
 * So a month's loss is not charged to the partner, and later RevShare first makes the loss good.
 * Months must be in order; a missing month counts as 0.
 */
export function highWaterMark(months: readonly HwmMonth[]): HwmStep[] {
  let cumulative = 0;
  let peak = 0;
  let before = 0;
  return months.map((m) => {
    cumulative += m.netCents;
    peak = Math.max(peak, cumulative);
    const adjustedTotal = peak - cumulative;
    const step = {
      ...m,
      cumulativeCents: cumulative,
      peakCents: peak,
      adjustedTotalCents: adjustedTotal,
      adjustmentCents: adjustedTotal - before,
    };
    before = adjustedTotal;
    return step;
  });
}

// ─── Formula plans (COM-20) ───────────────────────────────────────

export const FORMULA_PERIODS = TIER_PERIODS;

export const formulaPlanSchema = z
  .object({
    /** Over the partner's KPIs for the period; the result is commission in cents */
    expression: z.string().trim().min(1).max(MAX_FORMULA_LENGTH),
    period: z.enum(FORMULA_PERIODS).default('MONTH'),
    /** A negative result is paid as negative (taken off the balance); otherwise it pays 0 */
    allowNegative: z.boolean().default(false),
  })
  .strict()
  .superRefine((f, ctx) => {
    const parsed = parseFormula(f.expression);
    if (!parsed.ok) {
      ctx.addIssue({ code: 'custom', path: ['expression'], message: `formula: ${parsed.error}` });
      return;
    }
    // The formula's own commission would move the KPI it is worked out from
    const own = parsed.refs.filter((r) => COMMISSION_KPIS.has(r));
    if (own.length)
      ctx.addIssue({
        code: 'custom',
        path: ['expression'],
        message: `formula: commission KPIs cannot be used (${own.join(', ')})`,
      });
  });
export type FormulaPlan = z.infer<typeof formulaPlanSchema>;

/** A stored formula; null when there is none or it is unreadable. */
export function readFormula(value: unknown): FormulaPlan | null {
  if (value == null) return null;
  const r = formulaPlanSchema.safeParse(value);
  return r.success ? r.data : null;
}

/** The KPIs a formula plan names. */
export function formulaKpis(value: unknown): string[] {
  const f = readFormula(value);
  if (!f) return [];
  const parsed = parseFormula(f.expression);
  return parsed.ok ? parsed.refs : [];
}

/**
 * What a formula plan pays for a period, given the partner's KPI values for it. Cents are
 * rounded half away from zero; a negative result pays 0 unless the plan allows it.
 */
export function formulaAmount(
  f: FormulaPlan,
  values: KpiValues,
): { amountCents: number; value: number; missing: string[] } | { error: string } {
  const parsed = parseFormula(f.expression);
  if (!parsed.ok) return { error: `formula: ${parsed.error}` };
  const missing = parsed.refs.filter((r) => values[r] == null);
  const value = evaluateFormula(parsed.ast, (k) => values[k]);
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  return { amountCents: !f.allowNegative && rounded < 0 ? 0 : rounded, value, missing };
}
