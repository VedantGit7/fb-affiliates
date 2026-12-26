/**
 * Boosts and bounties (SPEC BEY-13) for the admin: what staff enter, checked like the database
 * CHECK constraint (migration 0015) so a bad promotion gets a clear 400.
 *
 *   BOOST   extra RevShare points and/or extra CPA on top of the plan, for sales in the window
 *   BOUNTY  a one-off amount when the partner's KPI over the window reaches a target
 *
 * The audience is partners (by ID or referral code) and/or partner groups; neither = everyone.
 */
import type { Prisma } from '@fb/db';
import { z } from 'zod';

const percent = z.coerce
  .number()
  .gt(0)
  .max(100)
  .refine((n) => Math.abs(n * 10_000 - Math.round(n * 10_000)) < 1e-6, { message: 'at most 4 decimals' });
const cents = z.coerce.number().int().positive().max(100_000_000);

const fields = {
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).nullish(),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  /** IDs or referral codes */
  affiliates: z.array(z.string().trim().min(1).max(64)).max(500),
  partnerGroupIds: z.array(z.string().min(1).max(64)).max(50),
};

export const createPromotionSchema = z
  .object({
    kind: z.enum(['BOOST', 'BOUNTY']),
    ...fields,
    affiliates: fields.affiliates.default([]),
    partnerGroupIds: fields.partnerGroupIds.default([]),
    revSharePercent: percent.nullish(),
    cpaCents: cents.nullish(),
    kpi: z.string().trim().min(1).max(40).nullish(),
    target: z.coerce.number().finite().gt(0).nullish(),
    amountCents: cents.nullish(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.endsAt <= p.startsAt)
      ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'it must end after it starts' });
    if (p.kind === 'BOOST' && p.revSharePercent == null && p.cpaCents == null)
      ctx.addIssue({ code: 'custom', message: 'a boost needs extra RevShare points or an extra CPA amount' });
    if (p.kind === 'BOUNTY' && (!p.kpi || p.target == null || p.amountCents == null))
      ctx.addIssue({ code: 'custom', message: 'a bounty needs a KPI, a target and an amount' });
  });
export type CreatePromotion = z.infer<typeof createPromotionSchema>;

/** Once a promotion has paid, only its name, description, end and status change. */
export const updatePromotionSchema = z
  .object({
    name: fields.name.optional(),
    description: fields.description,
    startsAt: fields.startsAt.optional(),
    endsAt: fields.endsAt.optional(),
    affiliates: fields.affiliates.optional(),
    partnerGroupIds: fields.partnerGroupIds.optional(),
    revSharePercent: percent.nullish(),
    cpaCents: cents.nullish(),
    target: z.coerce.number().finite().gt(0).optional(),
    amountCents: cents.optional(),
    status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  })
  .strict();
export type UpdatePromotion = z.infer<typeof updatePromotionSchema>;
export const PAID_FIELDS_LOCKED = [
  'startsAt',
  'affiliates',
  'partnerGroupIds',
  'revSharePercent',
  'cpaCents',
  'target',
  'amountCents',
] as const;

type Row = Prisma.PromotionGetPayload<{ include: { createdBy: { select: { name: true } } } }>;

export function presentPromotion(
  p: Row,
  stats: { commissions: number; paidCents: number; awards: number },
  names: Map<string, { referralCode: string; name: string }>,
  now = new Date(),
) {
  return {
    id: p.id,
    kind: p.kind,
    name: p.name,
    description: p.description,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    affiliates: p.affiliateIds.map((id) => ({ id, ...(names.get(id) ?? { referralCode: id, name: '' }) })),
    partnerGroupIds: p.partnerGroupIds,
    revSharePercent: p.revSharePercent == null ? null : Number(p.revSharePercent),
    cpaCents: p.cpaCents,
    kpi: p.kpi,
    target: p.target,
    amountCents: p.amountCents,
    status: p.status,
    state:
      p.status === 'ARCHIVED'
        ? 'ARCHIVED'
        : p.startsAt > now
          ? 'SCHEDULED'
          : p.endsAt <= now
            ? 'ENDED'
            : 'RUNNING',
    createdBy: p.createdBy?.name ?? null,
    createdAt: p.createdAt,
    ...stats,
  };
}
