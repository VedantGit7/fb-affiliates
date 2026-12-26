/**
 * IB plans on trading data (SPEC IB-1..5): input checks, what the screens get back, and
 * assignments. The pay rules themselves are in @fb/engine (ib.ts, ib-settle.ts).
 */
import type { Prisma } from '@fb/db';
import {
  ibHeadline,
  ibPlanAt,
  ibRecordsSchema,
  ibSetup,
  ibVersionAt,
  readIbRecords,
  unknownGroups,
} from '@fb/engine';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { prisma } from '@/lib/prisma';

export const IB_TARGETS = ['default', 'group', 'affiliate', 'campaign'] as const;
export type IbTarget = (typeof IB_TARGETS)[number];

const name = z.string().trim().min(1, 'a name is required').max(120);
const description = z.string().trim().max(1000).nullish();
const holdDays = z.number().int().min(0).max(365).nullish();

export const ibVersionSchema = z
  .object({
    effectiveFrom: z.coerce.date(),
    note: z.string().trim().max(500).nullish(),
    records: ibRecordsSchema,
  })
  .strict();

export const createIbPlanSchema = z
  .object({ name, description, holdDays, version: ibVersionSchema })
  .strict();

export const updateIbPlanSchema = z
  .object({ name: name.optional(), description, holdDays, status: z.enum(['ACTIVE', 'ARCHIVED']).optional() })
  .strict();

export const createIbAssignmentSchema = z
  .object({
    planId: z.string().min(1),
    target: z.enum(IB_TARGETS),
    /** partner ID or referral code, group ID, or "CODE/campaign-key"; none for everyone */
    targetId: z.string().trim().min(1).max(64).nullish(),
    effectiveFrom: z.coerce.date(),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.target === 'default' && a.targetId)
      ctx.addIssue({ code: 'custom', message: 'the default plan has no target' });
    if (a.target !== 'default' && !a.targetId)
      ctx.addIssue({ code: 'custom', message: `choose the ${a.target}` });
  });

export const instrumentGroupSchema = z
  .object({
    name: z.string().trim().min(1, 'a name is required').max(60),
    symbols: z
      .array(
        z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z0-9._#/-]{1,32}$/, 'a symbol is letters, digits and . _ # / -'),
      )
      .min(1, 'add at least one symbol')
      .max(500)
      .transform((s) => [...new Set(s)]),
  })
  .strict();

/** A version's records name instrument groups that do not exist: their message, or null. */
export async function checkGroups(records: z.infer<typeof ibRecordsSchema>): Promise<string | null> {
  const groups = await prisma.instrumentGroup.findMany({
    where: { brandId: brandNow() },
    select: { id: true },
  });
  const missing = unknownGroups(records, new Map(groups.map((g) => [g.id, new Set<string>()])));
  return missing.length ? `unknown instrument group: ${missing.join(', ')}` : null;
}

export const ibPlanInclude = {
  versions: { orderBy: { version: 'desc' }, include: { createdBy: { select: { name: true } } } },
  _count: { select: { assignments: true, commissions: true } },
} satisfies Prisma.IbPlanInclude;
type PlanRow = Prisma.IbPlanGetPayload<{ include: typeof ibPlanInclude }>;

/** The version in force at a moment: the latest that started by then. */
export function versionAt<V extends { effectiveFrom: Date; version: number }>(
  versions: V[],
  at: Date,
): V | null {
  return (
    versions
      .filter((v) => v.effectiveFrom <= at)
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime() || b.version - a.version)[0] ??
    null
  );
}

export function presentIbPlan(p: PlanRow, now = new Date()) {
  const current = versionAt(p.versions, now);
  const next = p.versions
    .filter((v) => v.effectiveFrom > now)
    .sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime())[0];
  const shown = current ?? next ?? null;
  const records = shown ? readIbRecords(shown.records).records : [];
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    status: p.status,
    holdDays: p.holdDays,
    headline: records.length ? ibHeadline(records) : null,
    currentVersion: current?.version ?? null,
    nextVersion: next ? { version: next.version, effectiveFrom: next.effectiveFrom } : null,
    assignments: p._count.assignments,
    commissions: p._count.commissions,
    versions: p.versions.map((v) => {
      const r = readIbRecords(v.records);
      return {
        id: v.id,
        version: v.version,
        effectiveFrom: v.effectiveFrom,
        note: v.note,
        records: r.records,
        error: r.error,
        headline: r.records.length ? ibHeadline(r.records) : null,
        createdBy: v.createdBy?.name ?? null,
        createdAt: v.createdAt,
        inForce: v.id === current?.id,
      };
    }),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export const ibAssignmentInclude = {
  plan: { select: { name: true, status: true } },
  affiliate: { select: { referralCode: true, user: { select: { name: true } } } },
  partnerGroup: { select: { name: true } },
  campaign: { select: { name: true, key: true, affiliate: { select: { referralCode: true } } } },
  createdBy: { select: { name: true } },
} satisfies Prisma.IbAssignmentInclude;
type AssignmentRow = Prisma.IbAssignmentGetPayload<{ include: typeof ibAssignmentInclude }>;

export function presentIbAssignment(a: AssignmentRow, now = new Date()) {
  const target: IbTarget = a.campaignId
    ? 'campaign'
    : a.affiliateId
      ? 'affiliate'
      : a.partnerGroupId
        ? 'group'
        : 'default';
  return {
    id: a.id,
    planId: a.planId,
    planName: a.plan.name,
    planStatus: a.plan.status,
    target,
    targetId: a.campaignId ?? a.affiliateId ?? a.partnerGroupId,
    targetLabel:
      target === 'campaign'
        ? `${a.campaign?.affiliate.referralCode}/${a.campaign?.key} (${a.campaign?.name})`
        : target === 'affiliate'
          ? `${a.affiliate?.user.name} (${a.affiliate?.referralCode})`
          : target === 'group'
            ? (a.partnerGroup?.name ?? '')
            : 'Every partner',
    affiliateId: a.affiliateId,
    effectiveFrom: a.effectiveFrom,
    effectiveTo: a.effectiveTo,
    state: a.effectiveFrom > now ? 'upcoming' : a.effectiveTo && a.effectiveTo <= now ? 'ended' : 'current',
    createdBy: a.createdBy?.name ?? null,
    createdAt: a.createdAt,
  };
}

/** The target's ID from what staff typed, or why there is none. */
export async function resolveIbTarget(
  target: IbTarget,
  raw: string | null | undefined,
): Promise<{ id: string | null } | { error: string }> {
  const v = raw?.trim() ?? '';
  if (target === 'default') return { id: null };
  if (target === 'group') {
    const g = await prisma.partnerGroup.findFirst({
      where: { id: v, brandId: brandNow() },
      select: { id: true },
    });
    return g ? { id: g.id } : { error: 'partner group not found' };
  }
  if (target === 'affiliate') {
    const a = await prisma.affiliate.findFirst({
      where: {
        brandId: brandNow(),
        OR: [{ id: v }, { referralCode: { equals: v, mode: 'insensitive' } }],
      },
      select: { id: true },
    });
    return a ? { id: a.id } : { error: 'partner not found (use the ID or referral code)' };
  }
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
  return c ? { id: c.id } : { error: 'campaign not found (use CODE/campaign-key)' };
}

const targetWhere = (target: IbTarget, id: string | null) => ({
  affiliateId: target === 'affiliate' ? id : null,
  partnerGroupId: target === 'group' ? id : null,
  campaignId: target === 'campaign' ? id : null,
});

/**
 * A new assignment for a target ends the one in force there at its start date; history is kept.
 * Refused when another one starts on or after that date (end that first).
 */
export async function createIbAssignment(input: {
  planId: string;
  target: IbTarget;
  targetId: string | null;
  effectiveFrom: Date;
  staffId: string | null;
}) {
  const where = targetWhere(input.target, input.targetId);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ib-target:${JSON.stringify(where)}`}))`;
    const open = await tx.ibAssignment.findMany({
      where: {
        brandId: brandNow(),
        ...where,
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: input.effectiveFrom } }],
      },
    });
    if (open.some((o) => o.effectiveFrom >= input.effectiveFrom))
      return {
        error: 'Another IB assignment for this target starts on or after that date. End it first.',
      } as const;
    if (open.length)
      await tx.ibAssignment.updateMany({
        where: { id: { in: open.map((o) => o.id) } },
        data: { effectiveTo: input.effectiveFrom },
      });
    const created = await tx.ibAssignment.create({
      data: {
        brandId: brandNow(),
        planId: input.planId,
        ...where,
        effectiveFrom: input.effectiveFrom,
        createdById: input.staffId,
      },
      include: ibAssignmentInclude,
    });
    return { created, ended: open.map((o) => o.id) } as const;
  });
}

/** The IB plan a partner earns under now (their own, their group's or everyone's), for the portal. */
export async function partnerIbPlan(
  a: { id: string; brandId: string; partnerGroupId: string | null },
  at = new Date(),
) {
  const s = await ibSetup(prisma, a.brandId);
  if (!s.plans.size) return null;
  const found = ibPlanAt(s, { affiliateId: a.id, campaignId: null, partnerGroupId: a.partnerGroupId }, at);
  const version = found ? ibVersionAt(found.plan, at) : null;
  const records = version ? readIbRecords(version.records).records : [];
  return found && records.length ? { name: found.plan.name, headline: ibHeadline(records) } : null;
}

export function badRequest(error: z.ZodError) {
  const i = error.issues[0];
  const where = i?.path.length ? `${i.path.join('.')}: ` : '';
  return { error: `${where}${i?.message ?? 'Invalid input'}`, issues: error.issues };
}
