/**
 * Commission plans, product rules and plan assignments for the admin (SPEC COM-1..6).
 * The rules themselves are applied by @fb/engine; this file validates what staff enter and
 * shapes rows for the UI. The checks mirror the database CHECK constraints (migrations 0003, 0007),
 * so a bad plan gets a clear 400 instead of a database error.
 */

import { Prisma } from '@fb/db';
import {
  binarySchema,
  capsSchema,
  formulaKpis,
  formulaPlanSchema,
  milestonesSchema,
  overridesSchema,
  planConditionKpis,
  qualificationSchema,
  tiersSchema,
} from '@fb/engine';
import { isCountry } from '@fb/shared/countries';
import { z } from 'zod';

const percent = z.coerce
  .number()
  .min(0)
  .max(100)
  .refine((n) => Math.abs(n * 10_000 - Math.round(n * 10_000)) < 1e-6, { message: 'at most 4 decimals' });
const cents = z.coerce.number().int().min(0).max(100_000_000);

export const productRuleSchema = z
  .object({
    productId: z.string().min(1).nullish(),
    productType: z.enum(['CHALLENGE', 'RESET', 'ADDON', 'OTHER']).nullish(),
    accountSize: z.coerce.number().int().positive().nullish(),
    cpaCents: cents.nullish(),
    revSharePercent: percent.nullish(),
    excluded: z.boolean().default(false),
  })
  .strict()
  .refine((r) => r.productId || r.productType, {
    message: 'a product rule needs a product or a product type',
  });

// Without defaults, so an update changes only what it sends
const planFields = {
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).nullish(),
  type: z.enum(['CPA', 'REVSHARE', 'HYBRID', 'CPL', 'CPC', 'FORMULA']),
  cpaCents: cents.nullish(),
  // COM-14: per qualified sign-up, per unique click; caps on either (null clears them)
  cplCents: cents.nullish(),
  cpcCents: cents.nullish(),
  caps: capsSchema.nullable(),
  // COM-20: null clears it
  formula: formulaPlanSchema.nullable(),
  // COM-19
  highWaterMark: z.boolean(),
  revSharePercent: percent.nullish(),
  revShareScope: z.enum(['FIRST_PURCHASE', 'ALL_PURCHASES']).nullish(),
  durationMonths: z.coerce.number().int().min(1).max(600).nullish(),
  qualification: qualificationSchema,
  holdDays: z.coerce.number().int().min(0).max(365).nullish(),
  carryNegative: z.boolean(),
  productRules: z.array(productRuleSchema).max(200),
  // COM-18 net revenue for RevShare
  deductTraderPayouts: z.boolean(),
  deductPaymentFees: z.boolean(),
  paymentFeePercent: percent.nullish(),
  // COM-17
  milestones: milestonesSchema,
  // COM-10: null clears them
  tiers: tiersSchema.nullable(),
  // MT-2, MT-3 sub-affiliate overrides: null clears them
  overrides: overridesSchema.nullable(),
  // BEY-12 binary bonus: null clears it
  binary: binarySchema.nullable(),
};

/** The rates each type needs (COM-1), as the database requires. */
function typeIssue(p: {
  type?: string;
  cpaCents?: number | null;
  revSharePercent?: number | null;
  revShareScope?: string | null;
  cplCents?: number | null;
  cpcCents?: number | null;
  formula?: unknown;
  highWaterMark?: boolean;
  tiers?: unknown;
  productRules?: unknown[];
}): string | null {
  if ((p.type === 'CPA' || p.type === 'HYBRID') && p.cpaCents == null)
    return `a ${p.type} plan needs a CPA amount`;
  if ((p.type === 'REVSHARE' || p.type === 'HYBRID') && (p.revSharePercent == null || !p.revShareScope))
    return `a ${p.type} plan needs a RevShare percentage and scope`;
  if (p.type === 'CPL' && p.cplCents == null) return 'a CPL plan needs an amount per sign-up';
  if (p.type === 'CPC' && p.cpcCents == null) return 'a CPC plan needs an amount per click';
  if (p.type === 'FORMULA' && !p.formula) return 'a formula plan needs a formula';
  if (p.highWaterMark && p.type !== 'REVSHARE' && p.type !== 'HYBRID')
    return 'a high-water mark needs a RevShare or Hybrid plan';
  // Tiers and per-product rates price sales: CPL, CPC and formula plans have none
  const sales = p.type === undefined || usesCpaType(p.type) || usesRevShareType(p.type);
  if (!sales && p.tiers) return `a ${p.type} plan has no tiers`;
  if (!sales && p.productRules?.length) return `a ${p.type} plan has no per-product rates`;
  return null;
}

/** The types each part of a plan belongs to. */
export const usesCpaType = (type: string) => type === 'CPA' || type === 'HYBRID';
export const usesRevShareType = (type: string) => type === 'REVSHARE' || type === 'HYBRID';

export const createPlanSchema = z
  .object({
    ...planFields,
    qualification: planFields.qualification.default({}),
    carryNegative: planFields.carryNegative.default(false),
    productRules: planFields.productRules.default([]),
    deductTraderPayouts: planFields.deductTraderPayouts.default(false),
    deductPaymentFees: planFields.deductPaymentFees.default(false),
    milestones: planFields.milestones.default([]),
    tiers: planFields.tiers.default(null),
    overrides: planFields.overrides.default(null),
    binary: planFields.binary.default(null),
    caps: planFields.caps.default(null),
    formula: planFields.formula.default(null),
    highWaterMark: planFields.highWaterMark.default(false),
  })
  .strict()
  .superRefine((p, ctx) => {
    const issue = typeIssue(p);
    if (issue) ctx.addIssue({ code: 'custom', message: issue });
  });
export type CreatePlan = z.infer<typeof createPlanSchema>;

export const updatePlanSchema = z
  .object({
    name: planFields.name.optional(),
    description: planFields.description,
    type: planFields.type.optional(),
    cpaCents: planFields.cpaCents,
    revSharePercent: planFields.revSharePercent,
    revShareScope: planFields.revShareScope,
    durationMonths: planFields.durationMonths,
    qualification: planFields.qualification.optional(),
    holdDays: planFields.holdDays,
    carryNegative: planFields.carryNegative.optional(),
    productRules: planFields.productRules.optional(),
    deductTraderPayouts: planFields.deductTraderPayouts.optional(),
    deductPaymentFees: planFields.deductPaymentFees.optional(),
    paymentFeePercent: planFields.paymentFeePercent,
    milestones: planFields.milestones.optional(),
    tiers: planFields.tiers.optional(),
    overrides: planFields.overrides.optional(),
    binary: planFields.binary.optional(),
    cplCents: planFields.cplCents,
    cpcCents: planFields.cpcCents,
    caps: planFields.caps.optional(),
    formula: planFields.formula.optional(),
    highWaterMark: planFields.highWaterMark.optional(),
    status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  })
  .strict();
export type UpdatePlan = z.infer<typeof updatePlanSchema>;

/** A full plan after an update, checked like a new one. */
export function mergedPlanIssue(
  current: {
    type: string;
    cpaCents: number | null;
    revSharePercent: unknown;
    revShareScope: string | null;
    cplCents: number | null;
    cpcCents: number | null;
    formula: unknown;
    highWaterMark: boolean;
  },
  patch: UpdatePlan,
): string | null {
  const type = patch.type ?? current.type;
  return typeIssue({
    type,
    tiers: patch.tiers,
    productRules: patch.productRules,
    cplCents: patch.cplCents !== undefined ? patch.cplCents : current.cplCents,
    cpcCents: patch.cpcCents !== undefined ? patch.cpcCents : current.cpcCents,
    formula: patch.formula !== undefined ? patch.formula : current.formula,
    // Changing the type away from RevShare turns the high-water mark off (planData)
    highWaterMark: usesRevShareType(type)
      ? patch.highWaterMark !== undefined
        ? patch.highWaterMark
        : current.highWaterMark
      : false,
    cpaCents: patch.cpaCents !== undefined ? patch.cpaCents : current.cpaCents,
    revSharePercent:
      patch.revSharePercent !== undefined
        ? patch.revSharePercent
        : current.revSharePercent == null
          ? null
          : Number(current.revSharePercent),
    revShareScope: patch.revShareScope !== undefined ? patch.revShareScope : current.revShareScope,
  });
}

/** Plan columns for create/update; rates a type does not use are cleared. */
export function planData(p: UpdatePlan, type: string): Prisma.CommissionPlanUncheckedUpdateInput {
  const usesCpa = usesCpaType(type);
  const usesRev = usesRevShareType(type);
  const usesLead = type === 'CPL' || type === 'CPC';
  const data: Prisma.CommissionPlanUncheckedUpdateInput = {};
  if (p.name !== undefined) data.name = p.name;
  if (p.description !== undefined) data.description = p.description ?? null;
  if (p.type !== undefined) data.type = p.type;
  if (p.cpaCents !== undefined || p.type !== undefined)
    data.cpaCents = usesCpa ? (p.cpaCents ?? undefined) : null;
  if (p.revSharePercent !== undefined || p.type !== undefined)
    data.revSharePercent = usesRev ? (p.revSharePercent ?? undefined) : null;
  if (p.revShareScope !== undefined || p.type !== undefined)
    data.revShareScope = usesRev ? (p.revShareScope ?? undefined) : null;
  if (p.durationMonths !== undefined || p.type !== undefined)
    data.durationMonths = usesRev ? (p.durationMonths ?? null) : null;
  if (p.qualification !== undefined) data.qualification = p.qualification as Prisma.InputJsonObject;
  if (p.holdDays !== undefined) data.holdDays = p.holdDays ?? null;
  if (p.carryNegative !== undefined) data.carryNegative = p.carryNegative;
  // Net-revenue options only mean something with RevShare
  if (p.deductTraderPayouts !== undefined || p.type !== undefined)
    data.deductTraderPayouts = usesRev ? (p.deductTraderPayouts ?? undefined) : false;
  if (p.deductPaymentFees !== undefined || p.type !== undefined)
    data.deductPaymentFees = usesRev ? (p.deductPaymentFees ?? undefined) : false;
  if (p.paymentFeePercent !== undefined || p.type !== undefined)
    data.paymentFeePercent = usesRev ? (p.paymentFeePercent ?? null) : null;
  if (p.milestones !== undefined) data.milestones = p.milestones as Prisma.InputJsonArray;
  if (p.tiers !== undefined) data.tiers = p.tiers ? (p.tiers as Prisma.InputJsonObject) : Prisma.DbNull;
  else if (p.type !== undefined && !usesCpa && !usesRev) data.tiers = Prisma.DbNull;
  if (p.overrides !== undefined)
    data.overrides = p.overrides ? (p.overrides as Prisma.InputJsonObject) : Prisma.DbNull;
  if (p.binary !== undefined) data.binary = p.binary ? (p.binary as Prisma.InputJsonObject) : Prisma.DbNull;
  // COM-14, COM-19, COM-20: each only with its type
  if (p.cplCents !== undefined || p.type !== undefined)
    data.cplCents = type === 'CPL' ? (p.cplCents ?? undefined) : null;
  if (p.cpcCents !== undefined || p.type !== undefined)
    data.cpcCents = type === 'CPC' ? (p.cpcCents ?? undefined) : null;
  if (!usesLead) {
    if (p.type !== undefined) data.caps = Prisma.DbNull;
  } else if (p.caps !== undefined) data.caps = p.caps ? (p.caps as Prisma.InputJsonObject) : Prisma.DbNull;
  if (type !== 'FORMULA') {
    if (p.type !== undefined) data.formula = Prisma.DbNull;
  } else if (p.formula !== undefined)
    data.formula = p.formula ? (p.formula as Prisma.InputJsonObject) : Prisma.DbNull;
  if (p.highWaterMark !== undefined || p.type !== undefined)
    data.highWaterMark = usesRev ? (p.highWaterMark ?? undefined) : false;
  return data;
}

/** The KPIs a plan's conditions (COM-11, COM-16), tiers (COM-10) and formula (COM-20) name. */
export function planKpiKeys(p: {
  qualification?: unknown;
  tiers?: { kpi: string } | null;
  formula?: unknown;
}): string[] {
  return [
    ...new Set([
      ...planConditionKpis(p.qualification ?? {}),
      ...(p.tiers ? [p.tiers.kpi] : []),
      ...formulaKpis(p.formula),
    ]),
  ];
}

export function ruleRows(planId: string, rules: z.infer<typeof productRuleSchema>[]) {
  return rules.map((r) => ({
    planId,
    productId: r.productId ?? null,
    productType: r.productId ? null : (r.productType ?? null),
    accountSize: r.productId ? null : (r.accountSize ?? null),
    cpaCents: r.excluded ? null : (r.cpaCents ?? null),
    revSharePercent: r.excluded ? null : (r.revSharePercent ?? null),
    excluded: r.excluded,
  }));
}

type PlanRow = Prisma.CommissionPlanGetPayload<{
  include: { productRules: { include: { product: { select: { name: true; externalId: true } } } } };
}>;

export function presentPlan(p: PlanRow, activeAssignments = 0) {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    type: p.type,
    currency: p.currency,
    cpaCents: p.cpaCents,
    revSharePercent: p.revSharePercent == null ? null : Number(p.revSharePercent),
    revShareScope: p.revShareScope,
    durationMonths: p.durationMonths,
    qualification: p.qualification,
    holdDays: p.holdDays,
    carryNegative: p.carryNegative,
    deductTraderPayouts: p.deductTraderPayouts,
    deductPaymentFees: p.deductPaymentFees,
    paymentFeePercent: p.paymentFeePercent == null ? null : Number(p.paymentFeePercent),
    milestones: p.milestones,
    tiers: p.tiers,
    overrides: p.overrides,
    binary: p.binary,
    cplCents: p.cplCents,
    cpcCents: p.cpcCents,
    caps: p.caps,
    formula: p.formula,
    highWaterMark: p.highWaterMark,
    version: p.version,
    status: p.status,
    updatedAt: p.updatedAt,
    activeAssignments,
    productRules: p.productRules.map((r) => ({
      id: r.id,
      productId: r.productId,
      productName: r.product?.name ?? null,
      productType: r.productType,
      accountSize: r.accountSize,
      cpaCents: r.cpaCents,
      revSharePercent: r.revSharePercent == null ? null : Number(r.revSharePercent),
      excluded: r.excluded,
    })),
  };
}

// ─── Assignments ──────────────────────────────────────────────────

export const TARGETS = ['default', 'region', 'country', 'group', 'affiliate', 'campaign'] as const;

export const createAssignmentSchema = z
  .object({
    planId: z.string().min(1),
    target: z.enum(TARGETS),
    /** affiliate, group, campaign or region id; the ISO code for a country; empty for the default */
    targetId: z.string().trim().min(1).max(64).nullish(),
    effectiveFrom: z.coerce.date(),
    appliesToExisting: z.boolean().default(false),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.target === 'default' && a.targetId)
      ctx.addIssue({ code: 'custom', message: 'the default plan has no target' });
    if (a.target !== 'default' && !a.targetId)
      ctx.addIssue({ code: 'custom', message: `choose the ${a.target}` });
    if (a.target === 'country' && a.targetId && !isCountry(a.targetId))
      ctx.addIssue({ code: 'custom', message: 'Choose a country from the list' });
  });

export function targetWhere(target: (typeof TARGETS)[number], targetId: string | null | undefined) {
  return {
    affiliateId: target === 'affiliate' ? (targetId as string) : null,
    partnerGroupId: target === 'group' ? (targetId as string) : null,
    campaignId: target === 'campaign' ? (targetId as string) : null,
    country: target === 'country' ? (targetId as string).toUpperCase() : null,
    regionId: target === 'region' ? (targetId as string) : null,
  };
}

type AssignmentRow = Prisma.PlanAssignmentGetPayload<{
  include: {
    plan: { select: { name: true; type: true } };
    affiliate: { select: { referralCode: true; user: { select: { name: true } } } };
    partnerGroup: { select: { name: true } };
    campaign: { select: { name: true; affiliate: { select: { referralCode: true } } } };
    region: { select: { name: true } };
    createdBy: { select: { name: true } };
  };
}>;

export function presentAssignment(a: AssignmentRow, now = new Date()) {
  const target = a.campaignId
    ? {
        kind: 'campaign',
        label: `${a.campaign?.name ?? a.campaignId} (${a.campaign?.affiliate.referralCode ?? '?'})`,
      }
    : a.affiliateId
      ? {
          kind: 'affiliate',
          label: `${a.affiliate?.user.name ?? ''} (${a.affiliate?.referralCode ?? a.affiliateId})`,
        }
      : a.partnerGroupId
        ? { kind: 'group', label: a.partnerGroup?.name ?? a.partnerGroupId }
        : a.country
          ? { kind: 'country', label: a.country }
          : a.regionId
            ? { kind: 'region', label: a.region?.name ?? a.regionId }
            : { kind: 'default', label: 'Everyone (brand default)' };
  const state =
    a.effectiveFrom > now ? 'SCHEDULED' : a.effectiveTo && a.effectiveTo <= now ? 'ENDED' : 'ACTIVE';
  return {
    id: a.id,
    planId: a.planId,
    planName: a.plan.name,
    planType: a.plan.type,
    target,
    effectiveFrom: a.effectiveFrom,
    effectiveTo: a.effectiveTo,
    appliesToExisting: a.appliesToExisting,
    createdBy: a.createdBy?.name ?? null,
    createdAt: a.createdAt,
    state,
  };
}

export const assignmentInclude = {
  plan: { select: { name: true, type: true } },
  affiliate: { select: { referralCode: true, user: { select: { name: true } } } },
  partnerGroup: { select: { name: true } },
  campaign: { select: { name: true, affiliate: { select: { referralCode: true } } } },
  region: { select: { name: true } },
  createdBy: { select: { name: true } },
} as const;

export const planInclude = {
  productRules: { include: { product: { select: { name: true, externalId: true } } } },
} as const;
