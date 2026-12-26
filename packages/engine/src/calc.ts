/**
 * The commission rules as pure functions: no database, so every rule is tested on its own.
 * Money is whole cents in the brand's base currency; percentages are exact decimals (never floats).
 *
 *   COM-1  plan types: CPA (first purchase), RevShare (% of net revenue), Hybrid (both)
 *   COM-2  RevShare scope (first purchase or all purchases) and duration (N months or lifetime)
 *   COM-3  per-product rules: product, then product type + account size, then product type
 *   COM-4  qualification: minimum amount, countries, products, days from click/signup to purchase
 *   COM-5  dated plan assignments, with or without existing traders
 *   COM-9  proportional reversal on refunds and chargebacks
 *   COM-12 carry negative
 *   COM-16 partner KPI requirements (any KPI of the dictionary, over the days before the event)
 *   COM-17 milestone bonuses: a referred trader passes a stage or is funded
 *   COM-18 net revenue for RevShare: less payment fees, and less trader payouts (a deduction)
 *   COM-11 condition rules: groups of KPI rules, all or any in each group, every group must hold;
 *          for all kinds or only some (CPA, RevShare, milestones)
 *   BEY-13 boosts on top of the plan
 * Tiers (COM-10) are in tier-rules.ts: they are settled per period, not per event. CPL, CPC, the
 * high-water mark and formula plans (COM-14, COM-19, COM-20) are in plan-rules.ts.
 */
import { normaliseCountry } from '@fb/shared/countries';
import { KPI_KEY_PATTERN } from '@fb/shared/kpi';
import { z } from 'zod';

export type PlanTypeKey = 'CPA' | 'REVSHARE' | 'HYBRID' | 'CPL' | 'CPC' | 'FORMULA';
export type ScopeKey = 'FIRST_PURCHASE' | 'ALL_PURCHASES';
export type ProductTypeKey = 'CHALLENGE' | 'RESET' | 'ADDON' | 'OTHER';
export type KindKey =
  | 'CPA'
  | 'REVSHARE'
  | 'MILESTONE'
  | 'PAYOUT_DEDUCTION'
  | 'TIER_ADJUSTMENT'
  | 'BOOST'
  | 'BOUNTY'
  | 'CPL'
  | 'CPC'
  | 'FORMULA'
  | 'HWM_ADJUSTMENT'
  | 'LOYALTY'
  | 'LOYALTY_BONUS'
  | 'PRIZE';
/** The kinds a condition group can be limited to */
export const CONDITION_KINDS = ['CPA', 'REVSHARE', 'MILESTONE', 'CPL', 'CPC'] as const;
export type ConditionKind = (typeof CONDITION_KINDS)[number];

/** A known ISO country code ("UK" is read as GB) */
const COUNTRY = z.string().transform((c, ctx) => {
  const code = normaliseCountry(c);
  if (!code) {
    ctx.addIssue({ code: 'custom', message: `“${c}” is not a country code` });
    return z.NEVER;
  }
  return code;
});

/**
 * A partner KPI requirement (COM-16): the plan pays only while the partner's KPI, over the
 * `days` before the event, is at least `min` and at most `max`. Values are in the KPI's own units
 * (money in cents, rates 0–1).
 */
export const kpiRequirementSchema = z
  .object({
    kpi: z.string().regex(KPI_KEY_PATTERN, 'not a KPI key'),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    days: z.number().int().min(1).max(365),
  })
  .strict()
  .refine((r) => r.min != null || r.max != null, {
    message: 'a KPI requirement needs a minimum or a maximum',
  })
  .refine((r) => r.min == null || r.max == null || r.min <= r.max, {
    message: 'the minimum is above the maximum',
  });
export type KpiRequirement = z.infer<typeof kpiRequirementSchema>;

/** One KPI rule of a condition group (COM-11): the KPI over the `days` before the event, compared. */
export const CONDITION_OPS = ['gte', 'gt', 'lte', 'lt'] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];
export const conditionRuleSchema = z
  .object({
    kpi: z.string().regex(KPI_KEY_PATTERN, 'not a KPI key'),
    op: z.enum(CONDITION_OPS),
    value: z.number().finite(),
    days: z.number().int().min(1).max(365),
  })
  .strict();
export type ConditionRule = z.infer<typeof conditionRuleSchema>;

/**
 * A condition group: all (or any) of its rules must hold. A plan's groups must all hold, so any
 * AND/OR combination can be written (e.g. (A or C) and (B or C) for "(A and B) or C").
 */
export const conditionGroupSchema = z
  .object({
    /** Only for these kinds; empty = everything the plan pays */
    appliesTo: z.array(z.enum(CONDITION_KINDS)).max(3).default([]),
    match: z.enum(['ALL', 'ANY']).default('ALL'),
    rules: z.array(conditionRuleSchema).min(1).max(10),
  })
  .strict();
export type ConditionGroup = z.infer<typeof conditionGroupSchema>;

/** Qualification rules stored on a plan (COM-4). Every field is optional. */
export const qualificationSchema = z
  .object({
    /** Net purchase amount (base currency) below which nothing is paid */
    minPurchaseCents: z.number().int().min(0).optional(),
    /** Only traders from these countries (empty or missing = all) */
    allowCountries: z.array(COUNTRY).optional(),
    blockCountries: z.array(COUNTRY).optional(),
    /** Only these product types (empty or missing = all) */
    includeProductTypes: z.array(z.enum(['CHALLENGE', 'RESET', 'ADDON', 'OTHER'])).optional(),
    /** Only these products (empty or missing = all) */
    includeProductIds: z.array(z.string().min(1)).optional(),
    excludeProductIds: z.array(z.string().min(1)).optional(),
    /** The first purchase must come within this many days of the click (or the signup) */
    maxDaysClickToPurchase: z.number().int().min(1).max(3650).optional(),
    /** Every requirement must hold for the plan to pay (purchases and milestones) */
    partnerKpis: z.array(kpiRequirementSchema).max(10).optional(),
    /** Condition groups (COM-11); every group must hold for the kinds it applies to */
    conditions: z.array(conditionGroupSchema).max(5).optional(),
  })
  .strict();
export type Qualification = z.infer<typeof qualificationSchema>;

/**
 * Reading a stored plan: country codes saved before every country was checked against the ISO
 * list are kept as they are (upper-cased), as before, so an old plan never becomes unreadable.
 * New input goes through the strict `qualificationSchema`.
 */
const storedCountries = z.array(z.string().transform((c) => c.trim().toUpperCase())).optional();
const storedQualificationSchema = qualificationSchema.extend({
  allowCountries: storedCountries,
  blockCountries: storedCountries,
});

/** A stored qualification value; anything unreadable counts as "no rules" plus a warning. */
export function readQualification(value: unknown): { rules: Qualification; warning?: string } {
  const r = storedQualificationSchema.safeParse(value ?? {});
  return r.success ? { rules: r.data } : { rules: {}, warning: 'unreadable qualification rules ignored' };
}

/**
 * A percentage (string or number with up to 4 decimals, as stored in DECIMAL(7,4)) as an
 * integer in ten-thousandths of a percent: "15" → 150000, "12.5" → 125000.
 */
export function percentUnits(percent: string | number | { toString(): string }): number {
  const s = String(percent).trim();
  const m = /^(\d{1,3})(?:\.(\d{1,4})\d*)?$/.exec(s);
  if (!m) throw new Error(`not a percentage: ${s}`);
  const units = Number(m[1]) * 10_000 + Number((m[2] ?? '').padEnd(4, '0'));
  if (units > 1_000_000) throw new Error(`percentage over 100: ${s}`);
  return units;
}

/** percent of cents, rounded half up. Exact: integer arithmetic only. */
export function percentOf(cents: number, percent: string | number | { toString(): string }): number {
  if (cents <= 0) return 0;
  const p = BigInt(percentUnits(percent));
  return Number((BigInt(cents) * p + 500_000n) / 1_000_000n);
}

/** amount × part / whole, rounded half up, never above amount. */
export function proportion(amount: number, part: number, whole: number): number {
  if (amount <= 0 || part <= 0) return 0;
  if (whole <= 0 || part >= whole) return amount;
  return Number((BigInt(amount) * BigInt(part) * 2n + BigInt(whole)) / (2n * BigInt(whole)));
}

export function addDays(at: Date, days: number): Date {
  return new Date(at.getTime() + days * 86_400_000);
}

/** Calendar months, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(at: Date, months: number): Date {
  const d = new Date(at.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

// ─── Plans and product rules ──────────────────────────────────────

export interface PlanInput {
  id: string;
  version: number;
  name: string;
  type: PlanTypeKey;
  cpaCents: number | null;
  revSharePercent: string | null;
  revShareScope: ScopeKey | null;
  durationMonths: number | null;
  qualification: unknown;
  holdDays: number | null;
  carryNegative: boolean;
  /** COM-18: a trader payout takes RevShare back (a PAYOUT_DEDUCTION commission) */
  deductTraderPayouts?: boolean;
  /** COM-18: the RevShare base is the sale less its payment fee */
  deductPaymentFees?: boolean;
  /** The fee as a percentage of the sale, when the event does not say */
  paymentFeePercent?: string | null;
  /** COM-17: stored milestone rules (see milestoneSchema) */
  milestones?: unknown;
  /** MT-2, MT-3: what the plan pays its partner on their subs (see overridesSchema) */
  overrides?: unknown;
  /** COM-14: per qualified sign-up (CPL plans) and per unique click (CPC plans) */
  cplCents?: number | null;
  cpcCents?: number | null;
  /** COM-14: CPL and CPC caps (see capsSchema) */
  caps?: unknown;
  /** COM-20: a formula plan's formula (see formulaPlanSchema) */
  formula?: unknown;
  /** COM-19: RevShare paid only above its previous peak */
  highWaterMark?: boolean;
}

export interface ProductRuleInput {
  id: string;
  productId: string | null;
  productType: ProductTypeKey | null;
  accountSize: number | null;
  cpaCents: number | null;
  revSharePercent: string | null;
  excluded: boolean;
}

export interface ProductInput {
  id: string;
  type: ProductTypeKey;
  accountSize: number | null;
}

/**
 * The most specific rule for a product (COM-3): the product itself, then its type and account
 * size, then its type alone. A rule naming an account size never matches another size.
 */
export function matchProductRule(
  rules: readonly ProductRuleInput[],
  product: ProductInput | null,
): ProductRuleInput | null {
  if (!product) return null;
  const score = (r: ProductRuleInput): number => {
    if (r.productId) return r.productId === product.id ? 3 : -1;
    if (r.productType !== product.type) return -1;
    if (r.accountSize != null) return r.accountSize === product.accountSize ? 2 : -1;
    return 1;
  };
  let best: ProductRuleInput | null = null;
  let bestScore = 0;
  for (const r of rules) {
    const s = score(r);
    if (s > bestScore) {
      best = r;
      bestScore = s;
    }
  }
  return best;
}

// ─── Qualification ────────────────────────────────────────────────

export interface QualificationInput {
  traderCountry: string | null;
  product: ProductInput | null;
  netBaseCents: number;
  /** When the trader's evidence started: the click, else the signup */
  clickOrSignupAt: Date | null;
  /** The trader's first purchase (or this purchase if it is the first) */
  firstPurchaseAt: Date;
}

/** null when the purchase qualifies, else the reason it does not (COM-4). */
export function qualificationFailure(q: Qualification, i: QualificationInput): string | null {
  if (q.minPurchaseCents != null && i.netBaseCents < q.minPurchaseCents)
    return `net amount ${i.netBaseCents} is under the minimum ${q.minPurchaseCents}`;
  const c = i.traderCountry?.toUpperCase() ?? null;
  if (q.allowCountries?.length && (!c || !q.allowCountries.includes(c)))
    return c ? `country ${c} is not allowed` : 'trader country unknown (the plan allows only some countries)';
  if (c && q.blockCountries?.includes(c)) return `country ${c} is blocked`;
  if (q.includeProductTypes?.length && (!i.product || !q.includeProductTypes.includes(i.product.type)))
    return i.product ? `product type ${i.product.type} is not included` : 'product unknown';
  if (q.includeProductIds?.length && (!i.product || !q.includeProductIds.includes(i.product.id)))
    return 'product is not included';
  if (i.product && q.excludeProductIds?.includes(i.product.id)) return 'product is excluded';
  if (q.maxDaysClickToPurchase != null && i.clickOrSignupAt) {
    const days = (i.firstPurchaseAt.getTime() - i.clickOrSignupAt.getTime()) / 86_400_000;
    if (days > q.maxDaysClickToPurchase)
      return `first purchase came ${Math.floor(days)} days after the click or signup (limit ${q.maxDaysClickToPurchase})`;
  }
  return null;
}

/**
 * Partner KPI values, keyed "kpi@days" (the KPI over the days before the event) or just "kpi";
 * null: the KPI has a problem, e.g. a broken formula.
 */
export type KpiValues = Readonly<Record<string, number | null | undefined>>;

/** null when every requirement holds, else the first that does not (COM-16). */
export function kpiRequirementFailure(
  reqs: readonly KpiRequirement[] | undefined,
  values: KpiValues | undefined,
): string | null {
  for (const r of reqs ?? []) {
    const v = values?.[`${r.kpi}@${r.days}`] ?? values?.[r.kpi];
    const window = `over the ${r.days} days before`;
    if (v == null) return `partner KPI ${r.kpi} could not be worked out`;
    if (r.min != null && v < r.min)
      return `partner KPI ${r.kpi} is ${round4(v)} ${window}, under the minimum ${r.min}`;
    if (r.max != null && v > r.max)
      return `partner KPI ${r.kpi} is ${round4(v)} ${window}, over the maximum ${r.max}`;
  }
  return null;
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

const OP_TEXT: Record<ConditionOp, string> = { gte: '≥', gt: '>', lte: '≤', lt: '<' };

function holds(op: ConditionOp, v: number, x: number): boolean {
  switch (op) {
    case 'gte':
      return v >= x;
    case 'gt':
      return v > x;
    case 'lte':
      return v <= x;
    case 'lt':
      return v < x;
  }
}

/** A rule as staff wrote it, with the partner's value: "refundRate 0.12 (needs < 0.05, 30 days)". */
function ruleText(r: ConditionRule, v: number | null | undefined): string {
  const value = v == null ? 'unknown' : String(round4(v));
  return `${r.kpi} ${value} (needs ${OP_TEXT[r.op]} ${r.value}, ${r.days} days)`;
}

/** The plan's condition groups, with the older "partner KPI rules" as one all-of group. */
export function conditionGroups(q: Qualification): ConditionGroup[] {
  const legacy: ConditionRule[] = (q.partnerKpis ?? []).flatMap((r) => [
    ...(r.min != null ? [{ kpi: r.kpi, op: 'gte' as const, value: r.min, days: r.days }] : []),
    ...(r.max != null ? [{ kpi: r.kpi, op: 'lte' as const, value: r.max, days: r.days }] : []),
  ]);
  return [
    ...(legacy.length ? [{ appliesTo: [], match: 'ALL' as const, rules: legacy }] : []),
    ...(q.conditions ?? []),
  ];
}

/**
 * null when every condition group for this kind holds (COM-11), else why not. `kind` null = only
 * the groups for everything.
 */
export function conditionFailure(
  q: Qualification,
  kind: ConditionKind | null,
  values: KpiValues | undefined,
): string | null {
  for (const g of conditionGroups(q)) {
    if (g.appliesTo.length && (!kind || !g.appliesTo.includes(kind))) continue;
    const results = g.rules.map((r) => {
      const v = values?.[`${r.kpi}@${r.days}`] ?? values?.[r.kpi];
      return { r, v, ok: v != null && holds(r.op, v, r.value) };
    });
    if (g.match === 'ALL') {
      const bad = results.find((x) => !x.ok);
      if (bad)
        return bad.v == null
          ? `partner KPI ${bad.r.kpi} could not be worked out`
          : `condition not met: ${ruleText(bad.r, bad.v)}`;
    } else if (!results.some((x) => x.ok)) {
      return `no condition met: ${results.map((x) => ruleText(x.r, x.v)).join('; or ')}`;
    }
  }
  return null;
}

/** The KPI windows a plan's requirements and conditions need (distinct day counts). */
export function kpiWindows(plan: Pick<PlanInput, 'qualification'>): { days: number; keys: string[] }[] {
  const q = readQualification(plan.qualification).rules;
  const byDays = new Map<number, Set<string>>();
  for (const r of conditionGroups(q).flatMap((g) => g.rules))
    byDays.set(r.days, (byDays.get(r.days) ?? new Set()).add(r.kpi));
  return [...byDays].map(([days, keys]) => ({ days, keys: [...keys] }));
}

/** Every KPI key a plan's rules use (conditions and the older partner KPI rules). */
export function planConditionKpis(qualification: unknown): string[] {
  const q = readQualification(qualification).rules;
  return [...new Set(conditionGroups(q).flatMap((g) => g.rules.map((r) => r.kpi)))];
}

// ─── Net revenue for RevShare (COM-18) ────────────────────────────

/**
 * The amount RevShare is worked out on: the sale (after tax, in the base currency), less its
 * payment fee if the plan says so. The fee is the one the event reports, else the plan's
 * percentage of the sale. Never below 0.
 */
export function revShareBase(
  plan: Pick<PlanInput, 'deductPaymentFees' | 'paymentFeePercent'>,
  netBaseCents: number,
  feeBaseCents: number | null,
): { baseCents: number; feeCents: number; feeFrom: 'event' | 'plan' | null } {
  if (!plan.deductPaymentFees) return { baseCents: netBaseCents, feeCents: 0, feeFrom: null };
  const fromEvent = feeBaseCents != null;
  const fee = fromEvent ? feeBaseCents : percentOf(netBaseCents, plan.paymentFeePercent ?? 0);
  const feeCents = Math.max(0, Math.min(fee, Math.max(netBaseCents, 0)));
  return {
    baseCents: Math.max(0, netBaseCents - feeCents),
    feeCents,
    feeFrom: fromEvent ? 'event' : plan.paymentFeePercent != null ? 'plan' : null,
  };
}

// ─── The calculation ──────────────────────────────────────────────

export interface PurchaseInput {
  /** PURCHASE or RESET (a reset is a repeat purchase) */
  type: 'PURCHASE' | 'RESET';
  occurredAt: Date;
  isFirstPurchase: boolean;
  netBaseCents: number;
  product: ProductInput | null;
  traderCountry: string | null;
  /** Start of the RevShare duration (COM-2): the signup, else when the trader was bound */
  traderSince: Date;
  clickOrSignupAt: Date | null;
  firstPurchaseAt: Date;
  /** The trader already earned this affiliate a CPA / a first-purchase RevShare */
  alreadyPaid: { cpa: boolean; firstRevShare: boolean };
  /** The purchase's payment fee in the base currency, if the platform reported one (COM-18) */
  feeBaseCents?: number | null;
  /** The partner's KPI values for the plan's requirements (COM-16) */
  partnerKpis?: KpiValues;
}

export interface CommissionLine {
  kind: KindKey;
  amountCents: number;
  baseCents: number;
  /** For RevShare: the percentage used; for CPA: 0 */
  rate: number;
  calc: Record<string, string | number | boolean | null>;
}

export interface Calculation {
  lines: CommissionLine[];
  /** Why each kind was not paid (for staff and the commission simulator later) */
  skipped: { kind: KindKey | 'ALL'; reason: string }[];
}

/** What a plan pays for one purchase. */
export function calculate(
  plan: PlanInput,
  rules: readonly ProductRuleInput[],
  p: PurchaseInput,
): Calculation {
  const skipped: Calculation['skipped'] = [];
  const { rules: q, warning } = readQualification(plan.qualification);
  if (warning) skipped.push({ kind: 'ALL', reason: warning });

  const rule = matchProductRule(rules, p.product);
  if (rule?.excluded)
    return { lines: [], skipped: [...skipped, { kind: 'ALL', reason: 'product excluded by the plan' }] };
  // Conditions for everything stop the whole purchase; those for one kind stop only that kind
  const failure = qualificationFailure(q, p) ?? conditionFailure(q, null, p.partnerKpis);
  if (failure) return { lines: [], skipped: [...skipped, { kind: 'ALL', reason: failure }] };

  const base = {
    plan: plan.name,
    planVersion: plan.version,
    rule: rule?.id ?? null,
    netBaseCents: p.netBaseCents,
    firstPurchase: p.isFirstPurchase,
  };
  const lines: CommissionLine[] = [];

  if (plan.type === 'CPA' || plan.type === 'HYBRID') {
    const cpa = rule?.cpaCents ?? plan.cpaCents ?? 0;
    if (p.type !== 'PURCHASE' || !p.isFirstPurchase)
      skipped.push({ kind: 'CPA', reason: 'not the first purchase' });
    else if (p.alreadyPaid.cpa) skipped.push({ kind: 'CPA', reason: 'CPA already paid for this trader' });
    else if (cpa <= 0) skipped.push({ kind: 'CPA', reason: 'CPA amount is 0' });
    else if (conditionFailure(q, 'CPA', p.partnerKpis))
      skipped.push({ kind: 'CPA', reason: conditionFailure(q, 'CPA', p.partnerKpis) as string });
    else
      lines.push({
        kind: 'CPA',
        amountCents: cpa,
        baseCents: p.netBaseCents,
        rate: 0,
        calc: { ...base, cpaCents: cpa, rateFrom: rule?.cpaCents != null ? 'rule' : 'plan' },
      });
  }

  if (plan.type === 'REVSHARE' || plan.type === 'HYBRID') {
    const percent = rule?.revSharePercent ?? plan.revSharePercent ?? '0';
    const scope = plan.revShareScope ?? 'FIRST_PURCHASE';
    const until = plan.durationMonths ? addMonths(p.traderSince, plan.durationMonths) : null;
    if (scope === 'FIRST_PURCHASE' && !(p.type === 'PURCHASE' && p.isFirstPurchase))
      skipped.push({ kind: 'REVSHARE', reason: 'plan pays RevShare on the first purchase only' });
    else if (scope === 'FIRST_PURCHASE' && p.alreadyPaid.firstRevShare)
      skipped.push({ kind: 'REVSHARE', reason: 'first-purchase RevShare already paid for this trader' });
    else if (until && p.occurredAt >= until)
      skipped.push({ kind: 'REVSHARE', reason: `RevShare ended ${until.toISOString().slice(0, 10)}` });
    else if (conditionFailure(q, 'REVSHARE', p.partnerKpis))
      skipped.push({ kind: 'REVSHARE', reason: conditionFailure(q, 'REVSHARE', p.partnerKpis) as string });
    else {
      const net = revShareBase(plan, p.netBaseCents, p.feeBaseCents ?? null);
      const amount = percentOf(net.baseCents, percent);
      if (amount <= 0) skipped.push({ kind: 'REVSHARE', reason: 'RevShare amount is 0' });
      else
        lines.push({
          kind: 'REVSHARE',
          amountCents: amount,
          baseCents: net.baseCents,
          rate: percentUnits(percent) / 10_000,
          calc: {
            ...base,
            percent: String(percent),
            rateFrom: rule?.revSharePercent != null ? 'rule' : 'plan',
            scope,
            until: until?.toISOString() ?? null,
            ...(plan.deductPaymentFees && { feeCents: net.feeCents, feeFrom: net.feeFrom }),
          },
        });
    }
  }
  return { lines, skipped };
}

// ─── Milestone bonuses (COM-17) ───────────────────────────────────

export const MILESTONE_EVENTS = ['CHALLENGE_PASSED', 'FUNDED'] as const;
export type MilestoneEvent = (typeof MILESTONE_EVENTS)[number];

export const milestoneSchema = z
  .object({
    event: z.enum(MILESTONE_EVENTS),
    /** For CHALLENGE_PASSED: only this stage (missing = any stage) */
    stage: z.enum(['PHASE_1', 'PHASE_2']).nullish(),
    amountCents: z.number().int().min(1).max(100_000_000),
    /** Pay it only the first time this trader reaches the milestone */
    oncePerTrader: z.boolean().default(true),
  })
  .strict()
  .refine((m) => m.event === 'CHALLENGE_PASSED' || !m.stage, {
    message: 'only a challenge-passed milestone has a stage',
  });
export type Milestone = z.infer<typeof milestoneSchema>;
export const milestonesSchema = z
  .array(milestoneSchema)
  .max(20)
  .superRefine((list, ctx) => {
    const keys = list.map(milestoneKey);
    const dup = keys.find((k, i) => keys.indexOf(k) !== i);
    if (dup) ctx.addIssue({ code: 'custom', message: `the milestone ${dup} is listed twice` });
  });

/** A milestone's identity, also stored in the commission (to pay it once per trader). */
export function milestoneKey(m: Pick<Milestone, 'event' | 'stage'>): string {
  return `${m.event}:${m.stage ?? 'ANY'}`;
}

export function readMilestones(value: unknown): { rules: Milestone[]; warning?: string } {
  const r = milestonesSchema.safeParse(value ?? []);
  return r.success ? { rules: r.data } : { rules: [], warning: 'unreadable milestone rules ignored' };
}

export interface MilestoneInput {
  event: MilestoneEvent;
  /** The stage of the trading account that passed (null if unknown) */
  stage: 'PHASE_1' | 'PHASE_2' | 'FUNDED' | null;
  traderCountry: string | null;
  /** Milestone keys this trader already earned the affiliate */
  alreadyPaid: ReadonlySet<string>;
  partnerKpis?: KpiValues;
}

/**
 * The bonus for a stage passed or a funded account: the most specific rule (a stage over any
 * stage). Country rules and partner KPI requirements of the plan apply; product rules do not.
 */
export function calculateMilestone(plan: PlanInput, m: MilestoneInput): Calculation {
  const skipped: Calculation['skipped'] = [];
  const { rules, warning } = readMilestones(plan.milestones);
  if (warning) skipped.push({ kind: 'MILESTONE', reason: warning });
  const forEvent = rules.filter((r) => r.event === m.event);
  const rule = forEvent.find((r) => r.stage && r.stage === m.stage) ?? forEvent.find((r) => !r.stage) ?? null;
  if (!rule)
    return {
      lines: [],
      skipped: [...skipped, { kind: 'MILESTONE', reason: 'the plan has no bonus for this' }],
    };

  const { rules: q } = readQualification(plan.qualification);
  const c = m.traderCountry?.toUpperCase() ?? null;
  const countryFailure =
    q.allowCountries?.length && (!c || !q.allowCountries.includes(c))
      ? c
        ? `country ${c} is not allowed`
        : 'trader country unknown (the plan allows only some countries)'
      : c && q.blockCountries?.includes(c)
        ? `country ${c} is blocked`
        : null;
  const failure = countryFailure ?? conditionFailure(q, 'MILESTONE', m.partnerKpis);
  if (failure) return { lines: [], skipped: [...skipped, { kind: 'MILESTONE', reason: failure }] };

  const key = milestoneKey(rule);
  if (rule.oncePerTrader && m.alreadyPaid.has(key))
    return {
      lines: [],
      skipped: [...skipped, { kind: 'MILESTONE', reason: `${key} already paid for this trader` }],
    };
  return {
    lines: [
      {
        kind: 'MILESTONE',
        amountCents: rule.amountCents,
        baseCents: 0,
        rate: 0,
        calc: {
          plan: plan.name,
          planVersion: plan.version,
          milestone: key,
          stage: m.stage,
          oncePerTrader: rule.oncePerTrader,
          bonusCents: rule.amountCents,
        },
      },
    ],
    skipped,
  };
}

// ─── Trader payouts (COM-18) ──────────────────────────────────────

export interface TraderPayoutInput {
  occurredAt: Date;
  /** The profit paid to the funded trader, in the base currency */
  payoutBaseCents: number;
  traderSince: Date;
}

/**
 * A trader payout takes back the plan's RevShare percentage of it, as a negative commission,
 * while the plan pays RevShare on this trader (its duration). Only if the plan says so.
 */
export function calculatePayoutDeduction(plan: PlanInput, t: TraderPayoutInput): Calculation {
  const skip = (reason: string): Calculation => ({
    lines: [],
    skipped: [{ kind: 'PAYOUT_DEDUCTION', reason }],
  });
  if (!plan.deductTraderPayouts) return skip('the plan does not take trader payouts off');
  if (plan.type === 'CPA' || plan.revSharePercent == null) return skip('the plan pays no RevShare');
  const until = plan.durationMonths ? addMonths(t.traderSince, plan.durationMonths) : null;
  if (until && t.occurredAt >= until) return skip(`RevShare ended ${until.toISOString().slice(0, 10)}`);
  const amount = percentOf(t.payoutBaseCents, plan.revSharePercent);
  if (amount <= 0) return skip('the deduction is 0');
  return {
    lines: [
      {
        kind: 'PAYOUT_DEDUCTION',
        amountCents: -amount,
        baseCents: t.payoutBaseCents,
        rate: percentUnits(plan.revSharePercent) / 10_000,
        calc: {
          plan: plan.name,
          planVersion: plan.version,
          percent: String(plan.revSharePercent),
          traderPayoutCents: t.payoutBaseCents,
          until: until?.toISOString() ?? null,
        },
      },
    ],
    skipped: [],
  };
}

// ─── Boosts (BEY-13) ──────────────────────────────────────────────

export interface BoostInput {
  id: string;
  name: string;
  /** Extra percentage points of the RevShare base */
  revSharePercent: string | null;
  /** Extra amount per CPA */
  cpaCents: number | null;
}

/**
 * Boosts running when the purchase happened, on top of what the plan paid: the extra RevShare
 * points on the RevShare line's base, the extra CPA where the plan paid a CPA. Nothing when the
 * plan paid nothing. One BOOST line for all of them.
 */
export function calculateBoost(boosts: readonly BoostInput[], lines: readonly CommissionLine[]): Calculation {
  if (!boosts.length) return { lines: [], skipped: [] };
  const revshare = lines.find((l) => l.kind === 'REVSHARE');
  const cpa = lines.find((l) => l.kind === 'CPA');
  const parts: { id: string; name: string; cents: number }[] = [];
  for (const b of boosts) {
    let cents = 0;
    if (b.revSharePercent != null && revshare) cents += percentOf(revshare.baseCents, b.revSharePercent);
    if (b.cpaCents != null && cpa) cents += b.cpaCents;
    if (cents > 0) parts.push({ id: b.id, name: b.name, cents });
  }
  const total = parts.reduce((s, x) => s + x.cents, 0);
  if (total <= 0)
    return { lines: [], skipped: [{ kind: 'BOOST', reason: 'the plan paid nothing a boost applies to' }] };
  return {
    lines: [
      {
        kind: 'BOOST',
        amountCents: total,
        baseCents: revshare?.baseCents ?? cpa?.baseCents ?? 0,
        rate: 0,
        calc: {
          boosts: parts.map((x) => `${x.name}: ${x.cents}`).join('; '),
          promotionIds: parts.map((x) => x.id).join(','),
        },
      },
    ],
    skipped: [],
  };
}

// ─── Plan assignment (COM-5, COM-6) ───────────────────────────────

export interface AssignmentInput {
  id: string;
  planId: string;
  campaignId: string | null;
  affiliateId: string | null;
  partnerGroupId: string | null;
  country: string | null;
  /** Region group (SET-3); optional so older callers and tests need not set it */
  regionId?: string | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  appliesToExisting: boolean;
  createdAt: Date;
  /** The plan comes with the partner's loyalty level: before or after a plan of their own */
  loyalty?: 'OVER_OWN' | 'AFTER_OWN';
}

export interface AssignmentTarget {
  campaignId: string | null;
  affiliateId: string;
  partnerGroupId: string | null;
  country: string | null;
  /** The region the partner's country is in (SET-3) */
  regionId?: string | null;
}

export type AssignmentLevel =
  | 'campaign'
  | 'loyalty'
  | 'affiliate'
  | 'group'
  | 'country'
  | 'region'
  | 'default';

function levelOf(a: AssignmentInput): AssignmentLevel {
  if (a.loyalty) return 'loyalty';
  if (a.campaignId) return 'campaign';
  if (a.affiliateId) return 'affiliate';
  if (a.partnerGroupId) return 'group';
  if (a.country) return 'country';
  if (a.regionId) return 'region';
  return 'default';
}

function inForce(a: AssignmentInput, at: Date): boolean {
  return a.effectiveFrom <= at && (!a.effectiveTo || at < a.effectiveTo);
}

function latest(list: AssignmentInput[], at: Date): AssignmentInput | null {
  let best: AssignmentInput | null = null;
  for (const a of list) {
    if (!inForce(a, at)) continue;
    if (
      !best ||
      a.effectiveFrom > best.effectiveFrom ||
      (a.effectiveFrom.getTime() === best.effectiveFrom.getTime() && a.createdAt > best.createdAt)
    )
      best = a;
  }
  return best;
}

/**
 * The plan in force for an event. Most specific first: campaign, affiliate, loyalty level (before
 * the affiliate's own if the loyalty plan says so), partner group, country, region, brand default. At each level, the assignment in force when the event happened;
 * if it was made "for new traders only" after this trader was acquired, the one in force at
 * the trader's acquisition is used instead (the trader keeps the deal they came in on).
 */
export function pickAssignment(
  all: readonly AssignmentInput[],
  target: AssignmentTarget,
  at: Date,
  acquiredAt: Date,
): { assignment: AssignmentInput; level: AssignmentLevel } | null {
  const order: [AssignmentLevel, AssignmentInput['loyalty']?][] = [
    ['campaign'],
    ['loyalty', 'OVER_OWN'],
    ['affiliate'],
    ['loyalty', 'AFTER_OWN'],
    ['group'],
    ['country'],
    ['region'],
    ['default'],
  ];
  const matches = (a: AssignmentInput, level: AssignmentLevel): boolean => {
    if (levelOf(a) !== level) return false;
    switch (level) {
      case 'campaign':
        return !!target.campaignId && a.campaignId === target.campaignId;
      case 'affiliate':
      case 'loyalty':
        return a.affiliateId === target.affiliateId;
      case 'group':
        return !!target.partnerGroupId && a.partnerGroupId === target.partnerGroupId;
      case 'country':
        return !!target.country && a.country === target.country.toUpperCase();
      case 'region':
        return !!target.regionId && a.regionId === target.regionId;
      default:
        return true;
    }
  };
  for (const [level, loyalty] of order) {
    const list = all.filter((a) => matches(a, level) && a.loyalty === loyalty);
    if (!list.length) continue;
    let a = latest(list, at);
    if (a && !a.appliesToExisting && acquiredAt < a.effectiveFrom) a = latest(list, acquiredAt);
    if (a) return { assignment: a, level };
  }
  return null;
}

// ─── Reversals and carry negative ─────────────────────────────────

/**
 * How much of a commission should be reversed once `refundedNet` of a purchase's `purchaseNet`
 * has been refunded or charged back (COM-9). Worked out on the running total, so a series of
 * partial refunds ends exactly at the full amount.
 */
export function reversalTarget(
  amountCents: number,
  refundedNet: number,
  purchaseNet: number,
  anyRefund: boolean,
): number {
  if (!anyRefund) return 0;
  if (purchaseNet <= 0) return amountCents; // nothing was paid for it: a refund takes it all back
  return proportion(amountCents, refundedNet, purchaseNet);
}

/**
 * At the end of a period (COM-12): a negative balance either carries into the next period
 * (the plan carries negative) or is written off. Returns the write-off to credit, or 0.
 */
export function negativeWriteOff(balanceCents: number, carryNegative: boolean): number {
  return balanceCents < 0 && !carryNegative ? -balanceCents : 0;
}
