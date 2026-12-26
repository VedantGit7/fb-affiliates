/**
 * Refer a friend for the admin: rewards, friends, traders, held purchases and the report (SPEC
 * RAF-3). Everything comes from the programme's own tables; partner commissions are never read.
 */
import type { Prisma } from '@fb/db';
import { FriendError, friendTermsOf, friendTrackerUrl } from '@fb/ingest';
import {
  cleanFriendCode,
  isFriendCode,
  REFUSALS,
  REWARD_KINDS,
  REWARD_STATES,
  type Refusal,
  rewardCostCents,
  SKIP_REASONS,
  type SkipReason,
} from '@fb/shared/friends';
import { dayBounds, localDay } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { z } from 'zod';
import { toCsv } from '@/lib/csv';
import { prisma } from '@/lib/prisma';

export const FRIEND_PAGE = 50;
const page = z.coerce.number().int().min(1).max(10_000).default(1);
const q = z.string().trim().max(100).optional();

const traderFields = { select: { id: true, externalId: true, platform: true, country: true } } as const;
const saleFields = {
  select: {
    id: true,
    type: true,
    externalId: true,
    occurredAt: true,
    product: { select: { name: true } },
  },
} as const;
const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const });

// ─── Rewards ─────────────────────────────────────────────────────────

export const rewardsQuery = z.object({
  state: z.enum([...REWARD_STATES, 'ALL']).default('TO_APPROVE'),
  kind: z.enum(REWARD_KINDS).optional(),
  memberId: z.string().max(60).optional(),
  q,
  page,
});
export async function listFriendRewards(brandId: string, f: z.infer<typeof rewardsQuery>) {
  const filter: Prisma.FriendRewardWhereInput = {
    brandId,
    ...(f.kind && { kind: f.kind }),
    ...(f.memberId && { memberId: f.memberId }),
    ...(f.q && {
      OR: [
        { trader: { externalId: contains(f.q) } },
        { referral: { trader: { externalId: contains(f.q) } } },
        { member: { trader: { externalId: contains(f.q) } } },
        { member: { code: contains(f.q) } },
        { code: { code: contains(f.q) } },
        { event: { externalId: contains(f.q) } },
      ],
    }),
  };
  const where = { ...filter, ...(f.state !== 'ALL' && { status: f.state }) };
  const waiting = f.state === 'TO_APPROVE' || f.state === 'APPROVED' || f.state === 'WAITING';
  const [rows, total, counts] = await Promise.all([
    prisma.friendReward.findMany({
      where,
      orderBy: waiting ? [{ dueAt: 'asc' }, { id: 'asc' }] : [{ purchasedAt: 'desc' }, { id: 'desc' }],
      skip: (f.page - 1) * FRIEND_PAGE,
      take: FRIEND_PAGE,
      include: {
        trader: traderFields,
        member: { select: { id: true, code: true, trader: traderFields } },
        referral: { select: { number: true, trader: traderFields } },
        event: saleFields,
        code: true,
        approvedBy: { select: { name: true } },
        givenBy: { select: { name: true } },
      },
    }),
    prisma.friendReward.count({ where }),
    prisma.friendReward.groupBy({ by: ['status'], where: filter, _count: { _all: true } }),
  ]);
  return {
    total,
    pageSize: FRIEND_PAGE,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) as Record<string, number>,
    rewards: rows.map((r) => {
      const terms = friendTermsOf(r);
      return {
        id: r.id,
        status: r.status,
        side: r.side,
        terms,
        /** What it costs: for a discount, as if the next challenge were the same one */
        costCents: rewardCostCents(terms, r.saleCents),
        saleCents: r.saleCents,
        currency: r.currency,
        to: r.trader,
        invitedBy: { ...r.member.trader, memberId: r.member.id, code: r.member.code },
        friend: { ...r.referral.trader, number: r.referral.number },
        sale: r.event,
        purchasedAt: r.purchasedAt,
        dueAt: r.dueAt,
        reason: r.reason ? (SKIP_REASONS[r.reason as SkipReason] ?? r.reason) : null,
        note: r.note,
        error: r.status === 'APPROVED' ? r.error : null,
        approvedBy: r.approvedBy?.name ?? null,
        approvedAt: r.approvedAt,
        givenBy: r.givenBy?.name ?? null,
        givenAt: r.givenAt,
        reference: r.reference,
        takenBackAt: r.takenBackAt,
        code: r.code && {
          code: r.code.code,
          active: r.code.active,
          uses: r.code.uses,
          expiresAt: r.code.expiresAt,
        },
      };
    }),
  };
}
export type FriendRewardList = Awaited<ReturnType<typeof listFriendRewards>>;

// ─── Friends ─────────────────────────────────────────────────────────

export const referralsQuery = z.object({
  status: z.enum(['ALL', 'JOINED', 'BOUGHT', 'REFUSED']).default('ALL'),
  memberId: z.string().max(60).optional(),
  q,
  page,
});
export async function listFriends(brandId: string, f: z.infer<typeof referralsQuery>) {
  const where: Prisma.FriendReferralWhereInput = {
    brandId,
    ...(f.status === 'BOUGHT'
      ? { status: 'JOINED', rewards: { some: {} } }
      : f.status !== 'ALL' && { status: f.status }),
    ...(f.memberId && { memberId: f.memberId }),
    ...(f.q && {
      OR: [
        { trader: { externalId: contains(f.q) } },
        { member: { trader: { externalId: contains(f.q) } } },
        { member: { code: contains(f.q) } },
      ],
    }),
  };
  const [rows, total] = await Promise.all([
    prisma.friendReferral.findMany({
      where,
      orderBy: [{ joinedAt: 'desc' }, { id: 'desc' }],
      skip: (f.page - 1) * FRIEND_PAGE,
      take: FRIEND_PAGE,
      include: {
        trader: {
          select: { ...traderFields.select, affiliateId: true, firstPurchaseAt: true },
        },
        member: { select: { id: true, code: true, trader: traderFields } },
        rewards: { select: { status: true } },
      },
    }),
    prisma.friendReferral.count({ where }),
  ]);
  return {
    total,
    pageSize: FRIEND_PAGE,
    friends: rows.map((r) => {
      const { affiliateId, ...trader } = r.trader;
      return {
        id: r.id,
        number: r.number,
        status: r.status,
        refusal: r.refusal ? (REFUSALS[r.refusal as Refusal] ?? r.refusal) : null,
        via: r.via,
        openedAt: r.openedAt,
        joinedAt: r.joinedAt,
        friend: trader,
        /** Also a partner's trader; which partner is not shown here */
        partners: !!affiliateId,
        invitedBy: { ...r.member.trader, memberId: r.member.id, code: r.member.code },
        rewards: r.rewards.length,
        given: r.rewards.filter((x) => x.status === 'GIVEN').length,
      };
    }),
  };
}
export type FriendList = Awaited<ReturnType<typeof listFriends>>;

// ─── Traders who invite ──────────────────────────────────────────────

export const membersQuery = z.object({
  status: z.enum(['ALL', 'ACTIVE', 'BLOCKED']).default('ALL'),
  q,
  page,
});
export async function listFriendMembers(brandId: string, f: z.infer<typeof membersQuery>) {
  const where: Prisma.FriendMemberWhereInput = {
    brandId,
    ...(f.status !== 'ALL' && { status: f.status }),
    ...(f.q && { OR: [{ trader: { externalId: contains(f.q) } }, { code: contains(f.q) }] }),
  };
  const [rows, total, trackerUrl] = await Promise.all([
    prisma.friendMember.findMany({
      where,
      orderBy: [{ referrals: { _count: 'desc' } }, { createdAt: 'asc' }],
      skip: (f.page - 1) * FRIEND_PAGE,
      take: FRIEND_PAGE,
      include: { trader: traderFields, welcome: { select: { pushError: true, active: true, value: true } } },
    }),
    prisma.friendMember.count({ where }),
    friendTrackerUrl(prisma, brandId),
  ]);
  const ids = rows.map((r) => r.id);
  const [opens, joined, rewards] = await Promise.all([
    prisma.friendOpenDay.groupBy({
      by: ['memberId'],
      where: { memberId: { in: ids } },
      _sum: { opens: true },
    }),
    prisma.friendReferral.groupBy({
      by: ['memberId'],
      where: { memberId: { in: ids }, status: 'JOINED' },
      _count: { _all: true },
    }),
    prisma.friendReward.groupBy({
      by: ['memberId', 'status'],
      where: { memberId: { in: ids }, side: 'REFERRER' },
      _count: { _all: true },
    }),
  ]);
  const count = (id: string, states: string[]) =>
    rewards
      .filter((r) => r.memberId === id && states.includes(r.status))
      .reduce((s, r) => s + r._count._all, 0);
  return {
    total,
    pageSize: FRIEND_PAGE,
    traders: rows.map((m) => ({
      id: m.id,
      code: m.code,
      link: `${trackerUrl}/f/${m.code}`,
      status: m.status,
      blockedReason: m.blockedReason,
      blockedAt: m.blockedAt,
      createdAt: m.createdAt,
      trader: m.trader,
      opens: opens.find((o) => o.memberId === m.id)?._sum.opens ?? 0,
      friends: joined.find((j) => j.memberId === m.id)?._count._all ?? 0,
      waiting: count(m.id, ['WAITING', 'REVIEW', 'TO_APPROVE', 'APPROVED']),
      given: count(m.id, ['GIVEN']),
      welcomeError: m.welcome?.active ? m.welcome.pushError : null,
    })),
  };
}
export type FriendMemberList = Awaited<ReturnType<typeof listFriendMembers>>;

/**
 * Another code for a trader, e.g. the name they are known by. The link with the old code stops
 * working; friends who joined with it stay.
 */
export async function changeFriendCode(a: { brandId: string; memberId: string; code: string }) {
  const code = cleanFriendCode(a.code);
  if (!isFriendCode(code))
    throw new FriendError(
      400,
      'A code has 4 to 24 letters, digits, - or _, and starts with a letter or digit',
    );
  return prisma.$transaction(async (tx) => {
    const m = await tx.friendMember.findFirst({ where: { id: a.memberId, brandId: a.brandId } });
    if (!m) throw new FriendError(404, 'Trader not found');
    if (m.code === code) return { from: m.code, to: code };
    const any = { equals: code, mode: 'insensitive' as const };
    const taken = await Promise.all([
      tx.friendMember.count({ where: { brandId: a.brandId, code } }),
      tx.friendCode.count({ where: { brandId: a.brandId, code } }),
      tx.affiliate.count({ where: { referralCode: any } }),
      tx.coupon.count({ where: { code: any } }),
    ]);
    if (taken.some((n) => n > 0))
      throw new FriendError(409, 'This code is taken by another trader, a reward, a partner or a coupon');
    await tx.friendMember.update({ where: { id: m.id }, data: { code } });
    // The same code at checkout, if it gives a welcome discount: renamed on the platform next
    await tx.friendCode.updateMany({ where: { memberId: m.id }, data: { code, changedAt: new Date() } });
    return { from: m.code, to: code };
  });
}

// ─── Purchases held for review ───────────────────────────────────────

export const friendReviewsQuery = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING'),
  page,
});
export async function listFriendReviews(brandId: string, f: z.infer<typeof friendReviewsQuery>) {
  const where = { brandId, status: f.status };
  const [rows, total, counts] = await Promise.all([
    prisma.friendReview.findMany({
      where,
      orderBy: f.status === 'PENDING' ? { createdAt: 'asc' } : { decidedAt: 'desc' },
      skip: (f.page - 1) * FRIEND_PAGE,
      take: FRIEND_PAGE,
      include: {
        event: saleFields,
        decidedBy: { select: { name: true } },
        referral: {
          select: {
            number: true,
            trader: traderFields,
            member: { select: { id: true, code: true, trader: traderFields } },
          },
        },
      },
    }),
    prisma.friendReview.count({ where }),
    prisma.friendReview.groupBy({ by: ['status'], where: { brandId }, _count: { _all: true } }),
  ]);
  const rewards = await prisma.friendReward.findMany({
    where: { eventId: { in: rows.map((r) => r.eventId) } },
  });
  return {
    total,
    pageSize: FRIEND_PAGE,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) as Record<string, number>,
    reviews: rows.map((r) => {
      const mine = rewards.filter((x) => x.eventId === r.eventId);
      return {
        id: r.id,
        status: r.status,
        score: r.score,
        threshold: r.threshold,
        reasons: (r.reasons ?? []) as { key: string; label: string; points: number; detail: string }[],
        note: r.note,
        createdAt: r.createdAt,
        decidedAt: r.decidedAt,
        decidedBy: r.decidedBy?.name ?? null,
        sale: r.event,
        saleCents: mine[0]?.saleCents ?? null,
        currency: mine[0]?.currency ?? null,
        friend: { ...r.referral.trader, number: r.referral.number },
        invitedBy: { ...r.referral.member.trader, code: r.referral.member.code },
        rewards: mine.map((x) => ({ side: x.side, terms: friendTermsOf(x), status: x.status })),
      };
    }),
  };
}
export type FriendReviewList = Awaited<ReturnType<typeof listFriendReviews>>;

// ─── The report ──────────────────────────────────────────────────────

const dayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a day');
export const friendReportQuery = z
  .object({
    from: dayText.optional(),
    to: dayText.optional(),
    format: z.enum(['json', 'csv']).default('json'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, 'The first day must be before the last');

interface Row {
  opens: number;
  joined: number;
  bought: number;
  purchases: number;
  saleCents: number;
  refundedCents: number;
  givenCents: number;
  waitingCents: number;
  takenBackCents: number;
}
const EMPTY: Row = {
  opens: 0,
  joined: 0,
  bought: 0,
  purchases: 0,
  saleCents: 0,
  refundedCents: 0,
  givenCents: 0,
  waitingCents: 0,
  takenBackCents: 0,
};

/**
 * What friends brought and what the rewards cost, per month and per trader. Sales are those of
 * friends since they joined, after tax and in the base currency; a reward counts in the month of
 * its purchase. A sale that also belongs to a partner is in the partner reports as well.
 */
export async function friendReport(brandId: string, f: z.infer<typeof friendReportQuery>) {
  const zone = await reportTimeZone(prisma, brandId);
  const today = localDay(new Date(), zone);
  const to = f.to ?? today;
  const from = f.from ?? `${to.slice(0, 4)}-01-01`;
  const next = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const span = dayBounds(from, next, zone);
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { baseCurrency: true },
  });
  type Part = { month: string; memberId: string } & Partial<Record<keyof Row, number>>;
  const [opens, joined, sales, rewards, used] = await Promise.all([
    prisma.$queryRaw<Part[]>`
      SELECT left(day, 7) AS month, member_id AS "memberId", SUM(opens)::int AS opens
      FROM friend_open_days WHERE brand_id = ${brandId} AND day >= ${from} AND day <= ${to}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Part[]>`
      SELECT to_char((joined_at AT TIME ZONE 'UTC') AT TIME ZONE ${zone}, 'YYYY-MM') AS month,
             member_id AS "memberId", COUNT(*)::int AS joined
      FROM friend_referrals
      WHERE brand_id = ${brandId} AND status = 'JOINED' AND joined_at >= ${span.from}::timestamp AND joined_at < ${span.to}::timestamp
      GROUP BY 1, 2`,
    prisma.$queryRaw<Part[]>`
      SELECT to_char((e.occurred_at AT TIME ZONE 'UTC') AT TIME ZONE ${zone}, 'YYYY-MM') AS month,
             r.member_id AS "memberId",
             (COUNT(*) FILTER (WHERE e.type IN ('PURCHASE', 'RESET')))::int AS purchases,
             (COUNT(*) FILTER (WHERE e.type IN ('PURCHASE', 'RESET') AND NOT EXISTS (
               SELECT 1 FROM events o WHERE o.trader_id = e.trader_id AND o.type IN ('PURCHASE', 'RESET')
                 AND o.status IN ('PROCESSED', 'UNATTRIBUTED') AND o.occurred_at >= r.joined_at
                 AND (o.occurred_at, o.id) < (e.occurred_at, e.id))))::int AS bought,
             COALESCE(SUM(e.net_base_cents) FILTER (WHERE e.type IN ('PURCHASE', 'RESET')), 0)::float8 AS "saleCents",
             COALESCE(SUM(ABS(e.net_base_cents)) FILTER (WHERE e.type IN ('REFUND', 'CHARGEBACK')), 0)::float8 AS "refundedCents"
      FROM friend_referrals r JOIN events e ON e.trader_id = r.trader_id
      WHERE r.brand_id = ${brandId} AND r.status = 'JOINED'
        AND e.type IN ('PURCHASE', 'RESET', 'REFUND', 'CHARGEBACK')
        AND e.status IN ('PROCESSED', 'UNATTRIBUTED') AND e.occurred_at >= r.joined_at
        AND e.occurred_at >= ${span.from}::timestamp AND e.occurred_at < ${span.to}::timestamp
      GROUP BY 1, 2`,
    prisma.$queryRaw<Part[]>`
      SELECT month, "memberId",
             COALESCE(SUM(cost) FILTER (WHERE status = 'GIVEN'), 0)::float8 AS "givenCents",
             COALESCE(SUM(cost) FILTER (WHERE status IN ('WAITING', 'REVIEW', 'TO_APPROVE', 'APPROVED')), 0)::float8 AS "waitingCents",
             COALESCE(SUM(cost) FILTER (WHERE status = 'TAKEN_BACK'), 0)::float8 AS "takenBackCents"
      FROM (SELECT to_char((purchased_at AT TIME ZONE 'UTC') AT TIME ZONE ${zone}, 'YYYY-MM') AS month,
                   member_id AS "memberId", status,
                   CASE WHEN kind = 'DISCOUNT' THEN round(sale_cents * percent / 100.0) ELSE amount_cents END AS cost
            FROM friend_rewards
            WHERE brand_id = ${brandId} AND purchased_at >= ${span.from}::timestamp AND purchased_at < ${span.to}::timestamp) x
      GROUP BY 1, 2`,
    prisma.friendReward.groupBy({
      by: ['kind'],
      where: {
        brandId,
        status: 'GIVEN',
        purchasedAt: { gte: span.from, lt: span.to },
        code: { uses: { gt: 0 } },
      },
      _count: { _all: true },
    }),
  ]);
  const add = (into: Map<string, Row>, key: string, p: Part) => {
    const row = into.get(key) ?? { ...EMPTY };
    for (const k of Object.keys(EMPTY) as (keyof Row)[]) row[k] += p[k] ?? 0;
    into.set(key, row);
  };
  const months = new Map<string, Row>();
  const traders = new Map<string, Row>();
  const all = new Map<string, Row>();
  for (const p of [...opens, ...joined, ...sales, ...rewards]) {
    add(months, p.month, p);
    add(traders, p.memberId, p);
    add(all, 'all', p);
  }
  const top = [...traders.entries()]
    .sort(([, a], [, b]) => b.saleCents - a.saleCents || b.joined - a.joined || b.opens - a.opens)
    .slice(0, 100);
  const members = await prisma.friendMember.findMany({
    where: { id: { in: top.map(([id]) => id) } },
    select: { id: true, code: true, trader: traderFields },
  });
  return {
    from,
    to,
    zone,
    currency: brand.baseCurrency,
    total: all.get('all') ?? { ...EMPTY },
    codesUsed: used.reduce((s, u) => s + u._count._all, 0),
    months: [...months.entries()].sort(([a], [b]) => (a < b ? 1 : -1)).map(([month, r]) => ({ month, ...r })),
    traders: top.flatMap(([id, r]) => {
      const m = members.find((x) => x.id === id);
      return m ? [{ memberId: id, code: m.code, trader: m.trader, ...r }] : [];
    }),
  };
}
export type FriendReport = Awaited<ReturnType<typeof friendReport>>;

export function friendReportCsv(r: FriendReport): string {
  const money = (cents: number) => (cents / 100).toFixed(2);
  const cells = (x: Row) => [
    x.opens,
    x.joined,
    x.bought,
    x.purchases,
    Number(money(x.saleCents)),
    Number(money(x.refundedCents)),
    Number(money(x.givenCents)),
    Number(money(x.waitingCents)),
    Number(money(x.takenBackCents)),
  ];
  const c = r.currency;
  return toCsv(
    [
      'Group',
      'Month or trader',
      'Code',
      'Link opens',
      'Friends joined',
      'Friends who bought first',
      'Purchases',
      `Sales (${c})`,
      `Refunded (${c})`,
      `Rewards given (${c})`,
      `Rewards on the way (${c})`,
      `Rewards taken back (${c})`,
    ],
    [
      ...r.months.map((m) => ['Month', m.month, '', ...cells(m)]),
      ...r.traders.map((t) => ['Trader', t.trader.externalId, t.code, ...cells(t)]),
    ],
  );
}
