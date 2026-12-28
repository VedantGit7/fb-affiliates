/**
 * Splits a partner sets for their own subs (MT-4). Staff switch it on for the programme and set
 * the highest share (and may give one partner another); the partner then chooses, from now on:
 *
 *   one share for all their subs (new subs included),
 *   groups of their own, each with a share,
 *   a share for one sub.
 *
 * A sub's own share wins over their group's, which wins over the share for all; the highest share
 * caps all of them, and 0 means no split. The choices are made into ordinary splits
 * (applyMasterSplits), so commissions, refunds and reports work as with any split. A sub whose
 * split staff set by hand stays with staff until staff hand it back. Subs whose share changes
 * are told (email and notice), queued for the worker.
 */
import type { MasterSplitChange } from '@fb/engine';
import { applyMasterSplits, chosenShare, percentUnits } from '@fb/engine';
import { queueEmail } from '@fb/mail';
import { logger } from '@fb/telemetry/log';
import { z } from 'zod';
import { prisma } from './prisma';

const log = logger('master-splits');

/** A share a partner or staff type: 0 to 100, at most 2 decimals. */
export const shareSchema = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, 'Enter a share like 10 or 12.5')
  .refine((v) => Number(v) <= 100, 'At most 100%');

/** The highest share staff allow: above 0% and below 100%. */
export const maxShareSchema = shareSchema.refine((v) => {
  const n = Number(v);
  return n > 0 && n < 100;
}, 'Above 0% and below 100%');

export type ShareFrom = 'OWN' | 'GROUP' | 'ALL' | 'NONE' | 'STAFF';

export interface SplitChoicesView {
  /** Partners may set their subs' splits in this programme */
  enabled: boolean;
  /** The highest share this partner may take */
  max: string;
  /** Their share for all subs (null: none) */
  all: string | null;
  groups: { id: string; name: string; percent: string; members: number }[];
  subs: {
    id: string;
    referralCode: string;
    name: string;
    status: string;
    groupId: string | null;
    /** The share chosen for this sub alone (null: their group's or the one for all) */
    own: string | null;
    /** The share in force now (null: none) */
    current: string | null;
    /** Where it comes from; STAFF: Funded Beyond set it, the partner cannot change it */
    from: ShareFrom;
    /** The choice is above the highest share, so the highest applies */
    capped: boolean;
  }[];
}

const dec = (d: { toString(): string } | null | undefined) => (d == null ? null : d.toString());

export async function splitChoices(masterId: string, now = new Date()): Promise<SplitChoicesView> {
  const m = await prisma.affiliate.findUniqueOrThrow({
    where: { id: masterId },
    select: {
      subSplitMax: true,
      subSplitDefault: true,
      brand: { select: { masterSplits: true, masterSplitMax: true } },
      subGroups: {
        orderBy: { name: 'asc' },
        select: { id: true, name: true, percent: true, _count: { select: { members: true } } },
      },
    },
  });
  const max = (m.subSplitMax ?? m.brand.masterSplitMax).toString();
  const all = dec(m.subSplitDefault);
  const groups = new Map(m.subGroups.map((g) => [g.id, g.percent.toString()]));
  const subs = await prisma.affiliate.findMany({
    where: { masterId, status: { in: ['ACTIVE', 'PENDING', 'SUSPENDED'] } },
    orderBy: { createdAt: 'asc' },
    take: 1000,
    select: {
      id: true,
      referralCode: true,
      status: true,
      splitByStaff: true,
      masterSplitPercent: true,
      masterGroupId: true,
      user: { select: { name: true } },
      splits: {
        where: { OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
        select: { percent: true, effectiveFrom: true, source: true },
      },
    },
  });
  return {
    enabled: m.brand.masterSplits,
    max,
    all,
    groups: m.subGroups.map((g) => ({
      id: g.id,
      name: g.name,
      percent: g.percent.toString(),
      members: g._count.members,
    })),
    subs: subs.map((s) => {
      const current = s.splits.find((r) => r.effectiveFrom <= now) ?? null;
      const byStaff =
        s.splitByStaff ||
        s.splits.some((r) => r.effectiveFrom > now) ||
        (!!current && current.source !== 'MASTER');
      const own = dec(s.masterSplitPercent);
      const choice = chosenShare({
        own,
        group: s.masterGroupId ? (groups.get(s.masterGroupId) ?? null) : null,
        all,
      });
      return {
        id: s.id,
        referralCode: s.referralCode,
        name: s.user.name,
        status: s.status,
        groupId: s.masterGroupId,
        own,
        current: dec(current?.percent),
        from: byStaff ? 'STAFF' : choice.from,
        capped: !byStaff && choice.percent != null && percentUnits(choice.percent) > percentUnits(max),
      };
    }),
  };
}

export const choiceInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('all'), percent: shareSchema.nullable() }).strict(),
  z
    .object({
      action: z.literal('group'),
      id: z.string().max(40).optional(),
      name: z.string().trim().min(1, 'Name the group').max(60),
      percent: shareSchema,
    })
    .strict(),
  z.object({ action: z.literal('deleteGroup'), id: z.string().max(40) }).strict(),
  z
    .object({
      action: z.literal('subs'),
      ids: z.array(z.string().max(40)).min(1, 'Choose at least one sub').max(1000),
      /** The sub's own share; null clears it (their group's or the one for all applies) */
      own: shareSchema.nullable().optional(),
      /** The group; null takes them out of their group */
      groupId: z.string().max(40).nullable().optional(),
    })
    .strict()
    .refine((b) => b.own !== undefined || b.groupId !== undefined, 'Choose a share or a group'),
]);
export type ChoiceInput = z.infer<typeof choiceInput>;

export class ChoiceError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * A partner changes their choices, and the splits of the subs it touches follow from now. Throws
 * ChoiceError for what the partner can put right.
 */
export async function changeChoices(input: {
  masterId: string;
  actorUserId: string;
  change: ChoiceInput;
  now?: Date;
}): Promise<MasterSplitChange[]> {
  const now = input.now ?? new Date();
  const c = input.change;
  const m = await prisma.affiliate.findUniqueOrThrow({
    where: { id: input.masterId },
    select: {
      brandId: true,
      subSplitMax: true,
      brand: { select: { masterSplits: true, masterSplitMax: true } },
    },
  });
  if (!m.brand.masterSplits)
    throw new ChoiceError(403, 'Funded Beyond sets the splits of sub-affiliates in this program');
  const max = (m.subSplitMax ?? m.brand.masterSplitMax).toString();
  const overMax = (v: string | null | undefined) => v != null && percentUnits(v) > percentUnits(max);
  if (
    (c.action === 'all' && overMax(c.percent)) ||
    (c.action === 'group' && overMax(c.percent)) ||
    (c.action === 'subs' && overMax(c.own))
  )
    throw new ChoiceError(400, `At most ${max}%`);

  const changes = await prisma.$transaction(async (tx) => {
    // One change at a time per master
    await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${input.masterId} FOR NO KEY UPDATE`;
    let subIds: string[] | undefined;
    if (c.action === 'all') {
      await tx.affiliate.update({ where: { id: input.masterId }, data: { subSplitDefault: c.percent } });
    } else if (c.action === 'group') {
      const taken = await tx.masterSubGroup.findFirst({
        where: { masterId: input.masterId, name: c.name, ...(c.id && { id: { not: c.id } }) },
        select: { id: true },
      });
      if (taken) throw new ChoiceError(409, 'You already have a group with this name');
      if (c.id) {
        const g = await tx.masterSubGroup.updateMany({
          where: { id: c.id, masterId: input.masterId },
          data: { name: c.name, percent: c.percent },
        });
        if (!g.count) throw new ChoiceError(404, 'Group not found');
        subIds = (await tx.affiliate.findMany({ where: { masterGroupId: c.id }, select: { id: true } })).map(
          (s) => s.id,
        );
      } else {
        const count = await tx.masterSubGroup.count({ where: { masterId: input.masterId } });
        if (count >= 50) throw new ChoiceError(409, 'At most 50 groups');
        await tx.masterSubGroup.create({
          data: { brandId: m.brandId, masterId: input.masterId, name: c.name, percent: c.percent },
        });
        subIds = [];
      }
    } else if (c.action === 'deleteGroup') {
      subIds = (
        await tx.affiliate.findMany({
          where: { masterGroupId: c.id, masterId: input.masterId },
          select: { id: true },
        })
      ).map((s) => s.id);
      const g = await tx.masterSubGroup.deleteMany({ where: { id: c.id, masterId: input.masterId } });
      if (!g.count) throw new ChoiceError(404, 'Group not found');
    } else {
      if (c.groupId) {
        const g = await tx.masterSubGroup.findFirst({
          where: { id: c.groupId, masterId: input.masterId },
          select: { id: true },
        });
        if (!g) throw new ChoiceError(404, 'Group not found');
      }
      const ids = [...new Set(c.ids)];
      const r = await tx.affiliate.updateMany({
        where: { id: { in: ids }, masterId: input.masterId },
        data: {
          ...(c.own !== undefined && { masterSplitPercent: c.own }),
          ...(c.groupId !== undefined && { masterGroupId: c.groupId }),
        },
      });
      if (r.count !== ids.length) throw new ChoiceError(404, 'Sub-affiliate not found');
      subIds = ids;
    }
    if (subIds && !subIds.length) return [];
    return applyMasterSplits(tx, { masterId: input.masterId, subIds, now, by: input.actorUserId });
  });
  await tellSubs(input.masterId, changes, now);
  return changes;
}

/**
 * Staff changed the programme's switch or highest share (or one partner's): every master's subs
 * follow, one master at a time. Returns how many subs' shares changed.
 */
export async function reapplyMasters(input: {
  brandId: string;
  masterId?: string;
  by: string | null;
  now?: Date;
}): Promise<number> {
  const now = input.now ?? new Date();
  const masterIds = input.masterId
    ? [input.masterId]
    : (
        await prisma.$queryRaw<{ id: string }[]>`
          SELECT id FROM affiliates WHERE brand_id = ${input.brandId} AND sub_split_default IS NOT NULL
          UNION SELECT master_id FROM master_sub_groups WHERE brand_id = ${input.brandId}
          UNION SELECT master_id FROM affiliates
                 WHERE brand_id = ${input.brandId} AND master_id IS NOT NULL AND master_split_percent IS NOT NULL
          UNION SELECT master_id FROM affiliate_splits
                 WHERE brand_id = ${input.brandId} AND source = 'MASTER'
                   AND (effective_to IS NULL OR effective_to > ${now})`
      ).map((r) => r.id);
  let changed = 0;
  for (const masterId of masterIds) {
    const changes = await prisma.$transaction((tx) => applyMasterSplits(tx, { masterId, now, by: input.by }));
    changed += changes.length;
    await tellSubs(masterId, changes, now);
  }
  return changed;
}

/** Each sub whose share changed gets an email and a notice (queued; the worker sends them). */
async function tellSubs(masterId: string, changes: MasterSplitChange[], now: Date): Promise<void> {
  if (!changes.length) return;
  try {
    const master = await prisma.affiliate.findUniqueOrThrow({
      where: { id: masterId },
      select: { referralCode: true, user: { select: { name: true } } },
    });
    const subs = await prisma.affiliate.findMany({
      // Only those who can sign in: an applicant still waiting hears nothing until approved
      where: { id: { in: changes.map((c) => c.affiliateId) }, status: { in: ['ACTIVE', 'SUSPENDED'] } },
      select: { id: true, userId: true, user: { select: { name: true, email: true } } },
    });
    const byId = new Map(subs.map((s) => [s.id, s]));
    for (const c of changes) {
      const s = byId.get(c.affiliateId);
      if (!s) continue;
      await queueEmail(prisma, {
        kind: 'split_changed',
        to: s.user.email,
        userId: s.userId,
        affiliateId: s.id,
        data: {
          name: s.user.name,
          masterName: master.user.name,
          masterCode: master.referralCode,
          before: c.before,
          after: c.after,
          at: now.toISOString(),
        },
      });
    }
  } catch (e) {
    log.error('split change notices could not be made', e);
  }
}

/** For staff: what a master has chosen, in short. */
export async function choicesSummary(masterId: string) {
  const v = await splitChoices(masterId);
  return {
    enabled: v.enabled,
    max: v.max,
    all: v.all,
    groups: v.groups,
    subsWithOwn: v.subs.filter((s) => s.own != null).length,
    subsWithStaffSplit: v.subs.filter((s) => s.from === 'STAFF').length,
  };
}
