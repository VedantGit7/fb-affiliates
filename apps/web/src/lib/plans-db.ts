/** Database checks for the plans admin (server only). */
import { formulaKpis } from '@fb/engine';
import { usesCommissionKpis } from '@fb/shared/kpi';
import { brandNow } from '@/lib/brand-context';
import { activeFormulaKpis, unknownPlanKpis } from '@/lib/kpi-dictionary';
import { assignmentInclude, planKpiKeys, type targetWhere } from '@/lib/plans';
import { prisma } from '@/lib/prisma';

/**
 * A plan's conditions and tiers may only use KPIs that exist, and a tier no KPI worked out from
 * commissions (the tier adjustment would move its own threshold).
 */
export async function checkPlanKpis(p: {
  qualification?: unknown;
  tiers?: { kpi: string } | null;
  formula?: unknown;
}): Promise<string | null> {
  const unknown = (await unknownPlanKpis(prisma, planKpiKeys(p)))[0];
  if (unknown) return `unknown KPI “${unknown}”`;
  if (p.tiers || p.formula) {
    const { rows } = await activeFormulaKpis(prisma);
    if (p.tiers && usesCommissionKpis(p.tiers.kpi, rows))
      return `tiers cannot use “${p.tiers.kpi}”: it is worked out from commissions, which the tier changes`;
    // A formula plan's own commission would move a KPI worked out from commissions (COM-20)
    const own = formulaKpis(p.formula).find((k) => usesCommissionKpis(k, rows));
    if (own) return `a formula plan cannot use “${own}”: it is worked out from commissions`;
  }
  return null;
}

/** Product rules must name products of this brand. */
export async function checkRuleProducts(ids: (string | null | undefined)[]): Promise<string | null> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return null;
  const found = await prisma.product.count({ where: { id: { in: wanted }, brandId: brandNow() } });
  return found === wanted.length ? null : 'a product rule names an unknown product';
}

/**
 * The assignment target from what staff typed: an affiliate by ID or referral code, a campaign
 * as "<referral code>/<campaign key>" (or its ID), a partner group by ID, a country code.
 */
export async function resolveTarget(
  target: 'default' | 'region' | 'country' | 'group' | 'affiliate' | 'campaign',
  raw: string | null | undefined,
): Promise<{ id: string | null } | { error: string }> {
  const v = raw?.trim() ?? '';
  switch (target) {
    case 'default':
      return { id: null };
    case 'country':
      return { id: v.toUpperCase() };
    case 'region': {
      const r = await prisma.region.findFirst({
        where: { id: v, brandId: brandNow() },
        select: { id: true },
      });
      return r ? { id: r.id } : { error: 'region not found' };
    }
    case 'group': {
      const g = await prisma.partnerGroup.findFirst({
        where: { id: v, brandId: brandNow() },
        select: { id: true },
      });
      return g ? { id: g.id } : { error: 'partner group not found' };
    }
    case 'affiliate': {
      const a = await prisma.affiliate.findFirst({
        where: {
          brandId: brandNow(),
          OR: [{ id: v }, { referralCode: { equals: v, mode: 'insensitive' } }],
        },
        select: { id: true },
      });
      return a ? { id: a.id } : { error: 'affiliate not found (use the ID or referral code)' };
    }
    case 'campaign': {
      const [code, key] = v.split('/');
      const c = key
        ? await prisma.campaign.findFirst({
            where: {
              key,
              affiliate: { brandId: brandNow(), referralCode: { equals: code, mode: 'insensitive' } },
            },
            select: { id: true },
          })
        : await prisma.campaign.findFirst({
            where: { id: v, affiliate: { brandId: brandNow() } },
            select: { id: true },
          });
      return c ? { id: c.id } : { error: 'campaign not found (use <referral code>/<campaign key>)' };
    }
  }
}

/**
 * Assigns a plan to a target from a date (COM-5). The assignment in force for the same target at
 * that date ends there; history is kept. Refused when another assignment for the target starts on
 * or after the date (end it first). Returns the new row and the IDs of the ones it ended.
 */
export async function createPlanAssignment(input: {
  planId: string;
  where: ReturnType<typeof targetWhere>;
  effectiveFrom: Date;
  appliesToExisting: boolean;
  staffId: string | null;
}) {
  const { where } = input;
  return prisma.$transaction(async (tx) => {
    // One change at a time per target
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`plan-target:${JSON.stringify(where)}`}))`;
    const open = await tx.planAssignment.findMany({
      where: {
        ...where,
        plan: { brandId: brandNow() },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: input.effectiveFrom } }],
      },
    });
    if (open.some((o) => o.effectiveFrom >= input.effectiveFrom))
      return {
        error: 'Another assignment for this target starts on or after that date. End it first.',
      } as const;
    if (open.length)
      await tx.planAssignment.updateMany({
        where: { id: { in: open.map((o) => o.id) } },
        data: { effectiveTo: input.effectiveFrom },
      });
    const created = await tx.planAssignment.create({
      data: {
        planId: input.planId,
        ...where,
        effectiveFrom: input.effectiveFrom,
        appliesToExisting: input.appliesToExisting,
        createdById: input.staffId,
      },
      include: assignmentInclude,
    });
    return { created, ended: open.map((o) => ({ id: o.id, effectiveTo: o.effectiveTo })) } as const;
  });
}

/** An active plan of this brand, by ID or exact name (any case). */
export async function findActivePlan(value: string) {
  const v = value.trim();
  if (!v) return null;
  return prisma.commissionPlan.findFirst({
    where: {
      brandId: brandNow(),
      status: 'ACTIVE',
      OR: [{ id: v }, { name: { equals: v, mode: 'insensitive' } }],
    },
    select: { id: true, name: true },
  });
}
