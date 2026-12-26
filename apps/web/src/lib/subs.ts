/**
 * Sub-affiliates on the web side (SPEC MT-1, MT-5, PRT-12, BEY-6 invites): sub links, invite
 * links, the tree and each sub's performance. The tree itself and the overrides are the engine's
 * (@fb/engine setMaster, chainOf, createOverrides).
 *
 * Joining:
 *   sub link     /register?sub=<the master's referral code>: the new partner becomes their sub
 *   invite link  /register?invite=<code>: a partner's invite (the new partner becomes their sub)
 *                or a staff invite (optionally approved straight away and put in a group).
 *                In an invite-only programme, the only way in
 */
import { randomBytes } from 'node:crypto';
import type { Prisma } from '@fb/db';
import { dayBounds, localDay } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';

type Db = typeof prisma | Prisma.TransactionClient;

/** Invite codes: 16 URL-safe characters (96 bits) */
export const newInviteCode = (): string => randomBytes(12).toString('base64url');
export const INVITE_CODE = /^[A-Za-z0-9_-]{8,32}$/;
/** A partner can have this many invite links that still work */
export const MAX_PARTNER_INVITES = 20;

export const joinFields = {
  sub: z.string().trim().max(64).optional(),
  invite: z.string().trim().max(32).optional(),
};

export const inviteInput = z
  .object({
    label: z.string().trim().max(80).nullish(),
    maxUses: z.number().int().min(1).max(10_000).nullish(),
    expiresAt: z.coerce.date().nullish(),
  })
  .strict();

export const staffInviteInput = inviteInput
  .extend({
    autoApprove: z.boolean().default(false),
    partnerGroupId: z.string().max(64).nullish(),
    /** A staff invite on a partner's behalf: the new partner becomes their sub */
    masterCode: z.string().trim().max(64).nullish(),
  })
  .strict();

export interface JoinTarget {
  master: { id: string; referralCode: string; name: string } | null;
  invite: {
    id: string;
    autoApprove: boolean;
    partnerGroupId: string | null;
  } | null;
}

export type JoinCheck = JoinTarget | { error: string };

const activeMaster = (referralCode: string, db: Db) =>
  db.affiliate.findFirst({
    where: { referralCode: { equals: referralCode, mode: 'insensitive' }, status: 'ACTIVE' },
    select: { id: true, referralCode: true, user: { select: { name: true } } },
  });

/** Whether an invite can still be used, and why not. */
export function inviteProblem(
  i: { revokedAt: Date | null; expiresAt: Date | null; maxUses: number | null; uses: number },
  now = new Date(),
): string | null {
  if (i.revokedAt) return 'This invite link was withdrawn.';
  if (i.expiresAt && i.expiresAt <= now) return 'This invite link has expired.';
  if (i.maxUses != null && i.uses >= i.maxUses) return 'This invite link has been used up.';
  return null;
}

/** Who a new partner joins under, from the link they came with. */
export async function checkJoin(
  brandId: string,
  input: { sub?: string; invite?: string },
  db: Db = prisma,
): Promise<JoinCheck> {
  if (input.invite) {
    const invite = await db.partnerInvite.findUnique({
      where: { code: input.invite },
      include: {
        master: { select: { id: true, referralCode: true, status: true, user: { select: { name: true } } } },
      },
    });
    if (!invite || invite.brandId !== brandId) return { error: 'This invite link is not valid.' };
    const problem = inviteProblem(invite);
    if (problem) return { error: problem };
    if (invite.master && invite.master.status !== 'ACTIVE')
      return { error: 'This invite link is no longer valid.' };
    return {
      master: invite.master
        ? { id: invite.master.id, referralCode: invite.master.referralCode, name: invite.master.user.name }
        : null,
      invite: { id: invite.id, autoApprove: invite.autoApprove, partnerGroupId: invite.partnerGroupId },
    };
  }
  if (input.sub) {
    const m = await activeMaster(input.sub, db);
    if (!m) return { error: 'This sub-affiliate link is not valid.' };
    return { master: { id: m.id, referralCode: m.referralCode, name: m.user.name }, invite: null };
  }
  return { master: null, invite: null };
}

/**
 * Takes one use of an invite, if it is still free (two people racing for the last use: one
 * wins). Returns false when it was used up in the meantime.
 */
export async function claimInvite(db: Db, id: string, now = new Date()): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE partner_invites SET uses = uses + 1
     WHERE id = ${id} AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${now})
       AND (max_uses IS NULL OR uses < max_uses)`;
  return n === 1;
}

export function inviteUrl(origin: string, code: string): string {
  return `${origin}/register?invite=${encodeURIComponent(code)}`;
}

export function subLinkUrl(origin: string, referralCode: string): string {
  return `${origin}/register?sub=${encodeURIComponent(referralCode)}`;
}

export function presentInvite(
  i: Prisma.PartnerInviteGetPayload<{ include: { partnerGroup: { select: { name: true } } } }> & {
    master?: { referralCode: string } | null;
  },
  origin: string,
) {
  return {
    id: i.id,
    code: i.code,
    url: inviteUrl(origin, i.code),
    label: i.label,
    masterCode: i.master?.referralCode ?? null,
    autoApprove: i.autoApprove,
    partnerGroup: i.partnerGroup?.name ?? null,
    partnerGroupId: i.partnerGroupId,
    maxUses: i.maxUses,
    uses: i.uses,
    expiresAt: i.expiresAt,
    revokedAt: i.revokedAt,
    createdAt: i.createdAt,
    state: i.revokedAt
      ? 'WITHDRAWN'
      : i.expiresAt && i.expiresAt <= new Date()
        ? 'EXPIRED'
        : i.maxUses != null && i.uses >= i.maxUses
          ? 'USED_UP'
          : 'ACTIVE',
  };
}

export interface SubRow {
  id: string;
  referralCode: string;
  name: string;
  /** Levels below the partner the tree is for */
  depth: number;
  masterId: string | null;
  status: string;
  joinedAt: Date;
  joinedVia: string | null;
  signups: number;
  firstPurchases: number;
  purchases: number;
  revenueCents: number;
  /** What the partner the tree is for earned on this sub (overrides, before reversals) */
  overrideCents: number;
  /** The sub's own commission (staff only) */
  commissionCents?: number;
}

/**
 * Everyone below a partner, with each sub's results over [from, to) from the daily totals, and
 * the overrides the partner earned on them (counted from the commissions, by the day they count on).
 */
export async function subTree(
  affiliateId: string,
  range: { from: Date; to: Date },
  opts: { staff?: boolean } = {},
): Promise<SubRow[]> {
  const rows = await prisma.affiliateTree.findMany({
    where: { ancestorId: affiliateId },
    orderBy: [{ depth: 'asc' }],
    select: {
      depth: true,
      descendant: {
        select: {
          id: true,
          referralCode: true,
          masterId: true,
          joinedVia: true,
          createdAt: true,
          masterSince: true,
          status: true,
          user: { select: { name: true } },
        },
      },
    },
  });
  if (!rows.length) return [];
  const ids = rows.map((r) => r.descendant.id);
  // The totals are per calendar day; commissions are read by the moments those days start and end
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const span = dayBounds(day(range.from), day(range.to), await reportTimeZone(prisma));
  const at = { gte: span.from, lt: span.to };
  const [stats, overrides] = await Promise.all([
    prisma.dailyStat.groupBy({
      by: ['affiliateId'],
      where: { affiliateId: { in: ids }, day: { gte: range.from, lt: range.to } },
      _sum: {
        signups: true,
        firstPurchases: true,
        purchases: true,
        revenueCents: true,
        refundCents: true,
        commissionCents: true,
      },
    }),
    prisma.commission.groupBy({
      by: ['sourceAffiliateId'],
      where: {
        affiliateId,
        sourceAffiliateId: { in: ids },
        tierLevel: { gt: 0 },
        status: { notIn: ['REJECTED', 'CANCELLED'] },
        OR: [{ event: { occurredAt: at } }, { eventId: null, earnedAt: at }],
      },
      _sum: { amountCents: true },
    }),
  ]);
  const byId = new Map(stats.map((s) => [s.affiliateId, s._sum]));
  const earned = new Map(overrides.map((o) => [o.sourceAffiliateId, o._sum.amountCents ?? 0]));
  return rows.map(({ depth, descendant: d }) => {
    const s = byId.get(d.id);
    return {
      id: d.id,
      referralCode: d.referralCode,
      name: d.user.name,
      depth,
      masterId: d.masterId,
      status: d.status,
      joinedAt: d.masterSince ?? d.createdAt,
      joinedVia: d.joinedVia,
      signups: s?.signups ?? 0,
      firstPurchases: s?.firstPurchases ?? 0,
      purchases: s?.purchases ?? 0,
      revenueCents: Number(s?.revenueCents ?? 0) - Number(s?.refundCents ?? 0),
      overrideCents: earned.get(d.id) ?? 0,
      ...(opts.staff && { commissionCents: Number(s?.commissionCents ?? 0) }),
    };
  });
}

/**
 * Calendar days from ?from=&to= (YYYY-MM-DD, to inclusive), as Dates at 00:00 UTC of the day;
 * default the last 30 days in the reports' zone.
 */
export function rangeFrom(params: URLSearchParams, zone: string): { from: Date; to: Date } {
  const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null);
  const today = new Date(`${localDay(new Date(), zone)}T00:00:00Z`);
  const to = day(params.get('to'));
  const end = to ? new Date(to.getTime() + 86_400_000) : new Date(today.getTime() + 86_400_000);
  const from = day(params.get('from')) ?? new Date(end.getTime() - 30 * 86_400_000);
  return from < end ? { from, to: end } : { from: end, to: new Date(end.getTime() + 86_400_000) };
}
