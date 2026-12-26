/**
 * Customer quality rules (SPEC DRM-1), the pure part: which sales a rule holds, what its check
 * finds once the window has run, and how it reads to staff and partners. The database side is in
 * quality.ts.
 *
 * A rule names an event (a first purchase, any purchase, a reset), conditions (countries, product
 * types, a minimum sale, the partner's trust level), a check with its percentage or count, and a
 * duration in hours. A matching sale waits that long, earning nothing; then it earns if the check
 * passes, or goes to review (or is rejected, if the rule says so) when it fails:
 *
 *   REFUND      refunds and chargebacks on the sale within the window reach `percent` of it
 *   NO_TRADING  the customer opened fewer than `minTrades` trades within the window
 */
import { z } from 'zod';

export const QUALITY_EVENTS = ['FIRST_PURCHASE', 'PURCHASE', 'RESET'] as const;
export const QUALITY_CHECKS = ['REFUND', 'NO_TRADING'] as const;
export const QUALITY_ACTIONS = ['REVIEW', 'REJECT'] as const;
export const QUALITY_PRODUCT_TYPES = ['CHALLENGE', 'RESET', 'ADDON', 'OTHER'] as const;
export const QUALITY_TRUST_LEVELS = ['NEW', 'STANDARD', 'TRUSTED'] as const;
export const MAX_QUALITY_HOURS = 720;

export type QualityEventKind = (typeof QUALITY_EVENTS)[number];
export type QualityCheckKind = (typeof QUALITY_CHECKS)[number];

/** A rule as stored, and as snapshotted on a held sale */
export interface QualityRuleShape {
  id: string;
  name: string;
  event: QualityEventKind;
  check: QualityCheckKind;
  /** REFUND: the share of the sale refunded that fails it (more than 0, at most 100) */
  percent: string | null;
  /** NO_TRADING: the trades needed to pass */
  minTrades: number | null;
  durationHours: number;
  action: (typeof QUALITY_ACTIONS)[number];
  countries: string[];
  productTypes: string[];
  minAmountCents: number | null;
  trustLevels: string[];
  partnerMessage: string | null;
}

const percentText = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && Number(v) > 0 && Number(v) <= 100, {
    message: 'a percentage above 0 and at most 100',
  });

/** What staff send to make or change a rule */
export const qualityRuleInput = z
  .object({
    name: z.string().trim().min(2).max(100),
    enabled: z.boolean().default(true),
    event: z.enum(QUALITY_EVENTS),
    check: z.enum(QUALITY_CHECKS),
    percent: percentText.nullable().optional(),
    minTrades: z.number().int().min(1).max(1000).nullable().optional(),
    durationHours: z.number().int().min(1).max(MAX_QUALITY_HOURS),
    action: z.enum(QUALITY_ACTIONS).default('REVIEW'),
    countries: z
      .array(
        z
          .string()
          .trim()
          .regex(/^[A-Za-z]{2}$/)
          .transform((c) => c.toUpperCase()),
      )
      .max(250)
      .default([]),
    productTypes: z.array(z.enum(QUALITY_PRODUCT_TYPES)).max(4).default([]),
    minAmountCents: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
    trustLevels: z.array(z.enum(QUALITY_TRUST_LEVELS)).max(3).default([]),
    partnerMessage: z.string().trim().max(300).nullable().optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.check === 'REFUND' && r.percent == null)
      ctx.addIssue({
        code: 'custom',
        path: ['percent'],
        message: 'a refund check needs the percentage refunded',
      });
    if (r.check === 'NO_TRADING' && r.minTrades == null)
      ctx.addIssue({
        code: 'custom',
        path: ['minTrades'],
        message: 'a trading check needs the trades needed',
      });
  })
  .transform((r) => ({
    ...r,
    // Only the field the check uses is kept
    percent: r.check === 'REFUND' ? (r.percent ?? null) : null,
    minTrades: r.check === 'NO_TRADING' ? (r.minTrades ?? null) : null,
    countries: [...new Set(r.countries)],
    productTypes: [...new Set(r.productTypes)],
    trustLevels: [...new Set(r.trustLevels)],
    minAmountCents: r.minAmountCents ?? null,
    partnerMessage: r.partnerMessage || null,
  }));
export type QualityRuleInput = z.output<typeof qualityRuleInput>;

/** What a rule looks at on the sale */
export interface QualitySale {
  type: string;
  isFirstPurchase: boolean | null;
  /** The trader's country */
  country: string | null;
  productType: string | null;
  /** Net sale in the base currency */
  netBaseCents: number | null;
  trustLevel: string;
}

/** Whether a rule holds this sale. */
export function ruleMatches(rule: QualityRuleShape, sale: QualitySale): boolean {
  if (rule.event === 'FIRST_PURCHASE' && !(sale.type === 'PURCHASE' && sale.isFirstPurchase)) return false;
  if (rule.event === 'PURCHASE' && sale.type !== 'PURCHASE') return false;
  if (rule.event === 'RESET' && sale.type !== 'RESET') return false;
  if (rule.countries.length && !(sale.country && rule.countries.includes(sale.country.toUpperCase())))
    return false;
  if (rule.productTypes.length && !(sale.productType && rule.productTypes.includes(sale.productType)))
    return false;
  if (rule.minAmountCents != null && (sale.netBaseCents ?? 0) < rule.minAmountCents) return false;
  if (rule.trustLevels.length && !rule.trustLevels.includes(sale.trustLevel)) return false;
  return true;
}

/** What happened in the window */
export interface QualityFacts {
  /** The sale, in its own currency */
  saleCents: number;
  /** Refunds and chargebacks on it within the window, in the same currency */
  refundedCents: number;
  trades: number;
}

export interface QualityOutcome {
  failed: boolean;
  /** What was found, for staff */
  detail: string;
}

const hours = (n: number) => (n % 24 === 0 ? plural(n / 24, 'day') : plural(n, 'hour'));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const pct = (v: number) => `${Number(v.toFixed(2))}%`;

/** The rule's check against what happened in its window. */
export function ruleCheck(rule: QualityRuleShape, facts: QualityFacts): QualityOutcome {
  const within = `within ${hours(rule.durationHours)}`;
  if (rule.check === 'REFUND') {
    const limit = Number(rule.percent ?? 100);
    const share = facts.saleCents > 0 ? (facts.refundedCents / facts.saleCents) * 100 : 0;
    const failed = facts.refundedCents > 0 && share >= limit;
    return {
      failed,
      detail: facts.refundedCents
        ? `${pct(share)} of the sale refunded or charged back ${within} (fails from ${pct(limit)})`
        : `nothing refunded ${within}`,
    };
  }
  const need = rule.minTrades ?? 1;
  return {
    failed: facts.trades < need,
    detail: `${plural(facts.trades, 'trade')} opened ${within} (needs ${need})`,
  };
}

const EVENT_TEXT: Record<QualityEventKind, string> = {
  FIRST_PURCHASE: 'first purchases',
  PURCHASE: 'purchases',
  RESET: 'resets',
};

const PRODUCT_TEXT: Record<string, string> = {
  CHALLENGE: 'challenges',
  RESET: 'resets',
  ADDON: 'add-ons',
  OTHER: 'other products',
};

/** The rule in a line, for staff. */
export function qualityRuleText(rule: QualityRuleShape): string {
  const check =
    rule.check === 'REFUND'
      ? `refunded ${pct(Number(rule.percent ?? 100))} or more`
      : `fewer than ${plural(rule.minTrades ?? 1, 'trade')} opened`;
  const when = [
    rule.productTypes.length &&
      `of ${rule.productTypes.map((t) => PRODUCT_TEXT[t] ?? t.toLowerCase()).join(', ')}`,
    rule.countries.length && `from ${rule.countries.join(', ')}`,
    rule.minAmountCents != null && `worth at least ${(rule.minAmountCents / 100).toFixed(2)}`,
    rule.trustLevels.length && `by ${rule.trustLevels.map((t) => t.toLowerCase()).join(', ')} partners`,
  ]
    .filter(Boolean)
    .join(' ');
  const verb = rule.action === 'REJECT' ? 'rejected' : 'sent to review';
  return `${EVENT_TEXT[rule.event][0]?.toUpperCase()}${EVENT_TEXT[rule.event].slice(1)}${when ? ` ${when}` : ''} wait ${hours(rule.durationHours)}; ${verb} if ${check}`;
}

/** What the partner is told while the sale waits, and why it failed. */
export function qualityPartnerText(rule: QualityRuleShape): string {
  if (rule.partnerMessage) return rule.partnerMessage;
  const check =
    rule.check === 'REFUND'
      ? `the customer has not refunded ${pct(Number(rule.percent ?? 100))} or more of it`
      : `the customer has opened at least ${plural(rule.minTrades ?? 1, 'trade')}`;
  return `We check new customers' ${EVENT_TEXT[rule.event]} for ${hours(rule.durationHours)}: the sale counts if, by then, ${check}.`;
}

/** When the sale's wait ends: the longest window of the rules holding it. */
export function holdUntil(occurredAt: Date, rules: readonly QualityRuleShape[]): Date {
  const h = Math.max(...rules.map((r) => r.durationHours));
  return new Date(occurredAt.getTime() + h * 3_600_000);
}

/** A stored snapshot back into rules (anything unreadable is dropped). */
export function readQualitySnapshot(v: unknown): QualityRuleShape[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (r): r is QualityRuleShape =>
      !!r &&
      typeof r === 'object' &&
      typeof (r as QualityRuleShape).id === 'string' &&
      (QUALITY_CHECKS as readonly string[]).includes((r as QualityRuleShape).check) &&
      Number.isInteger((r as QualityRuleShape).durationHours),
  );
}
