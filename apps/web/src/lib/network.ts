/**
 * Network depth on the web side (SPEC MT-4, BEY-12, IB-6): split commissions and binary placement
 * as staff and partners see them, and the partner's IB dashboard. The rules and the money are the
 * engine's (@fb/engine setSplit, createSplits, placeBinary, settleBinaryPeriods).
 */

import { Prisma } from '@fb/db';
import { binaryText, previewBinary, splitAt, splitPercentSchema } from '@fb/engine';
import { dayBounds, localDay } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { subTree } from '@/lib/subs';

type Side = 'LEFT' | 'RIGHT';
const DAY_MS = 86_400_000;

// ─── Split commission (MT-4) ──────────────────────────────────────

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const splitInput = z
  .object({
    /** The share of the sub's commissions that goes to their master; null ends the split */
    percent: splitPercentSchema.nullable(),
    /** From this day (UTC, YYYY-MM-DD); default now */
    from: z.string().regex(DAY, 'a day as YYYY-MM-DD').optional(),
    note: z.string().trim().max(500).nullish(),
  })
  .strict();

/** A split's start: the day asked for (its first moment), or now. */
export function splitFrom(day: string | undefined, now = new Date()): Date {
  return day ? new Date(`${day}T00:00:00Z`) : now;
}

export interface SplitRow {
  id: string;
  percent: string;
  master: { id: string; referralCode: string; name: string };
  from: string;
  to: string | null;
  note: string | null;
  by: string | null;
  /** STAFF: set by hand; MASTER: from the master's own choices */
  source: string;
  state: 'current' | 'upcoming' | 'ended';
}

/** A sub's splits, newest first, with which one is in force. */
export async function splitsOf(affiliateId: string, now = new Date()): Promise<SplitRow[]> {
  const rows = await prisma.affiliateSplit.findMany({
    where: { affiliateId },
    orderBy: { effectiveFrom: 'desc' },
    take: 50,
    include: {
      master: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
      createdBy: { select: { name: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    percent: r.percent.toString(),
    master: { id: r.master.id, referralCode: r.master.referralCode, name: r.master.user.name },
    from: r.effectiveFrom.toISOString(),
    to: r.effectiveTo?.toISOString() ?? null,
    note: r.note,
    by: r.createdBy?.name ?? null,
    source: r.source,
    state: r.effectiveFrom > now ? 'upcoming' : r.effectiveTo && r.effectiveTo <= now ? 'ended' : 'current',
  }));
}

/** The splits a master receives from their subs now (sub code → percent). */
export async function splitsFromSubs(masterId: string, now = new Date()) {
  const rows = await prisma.affiliateSplit.findMany({
    where: {
      masterId,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      affiliate: { masterId },
    },
    select: { affiliateId: true, percent: true, affiliate: { select: { referralCode: true } } },
  });
  return rows.map((r) => ({
    affiliateId: r.affiliateId,
    referralCode: r.affiliate.referralCode,
    percent: r.percent.toString(),
  }));
}

// ─── Binary tree (BEY-12) ─────────────────────────────────────────

export const placeInput = z.union([
  z
    .object({
      /** The parent's referral code and the free side under them */
      parentCode: z.string().trim().min(1).max(64),
      side: z.enum(['LEFT', 'RIGHT']),
    })
    .strict(),
  z
    .object({
      /** The bottom of one leg of this partner (default: their master) */
      underCode: z.string().trim().min(1).max(64).optional(),
      auto: z.enum(['LEFT', 'RIGHT', 'WEAKER']),
    })
    .strict(),
]);

export interface BinaryNode {
  id: string;
  referralCode: string;
  name: string;
}

export interface BinaryInfo {
  parent: (BinaryNode & { side: Side }) | null;
  children: Record<Side, BinaryNode | null>;
  /** Partners placed in each leg, at any depth */
  legs: Record<Side, number>;
  plan: { id: string; name: string } | null;
  text: string | null;
  /** The running period so far */
  current: {
    period: string;
    start: string;
    end: string;
    leftCents: number;
    rightCents: number;
    carryInLeft: number;
    carryInRight: number;
    pairedCents: number;
    bonusCents: number;
    capped: boolean;
    paidCents: number;
  } | null;
  /** The last ended periods, newest first */
  history: {
    period: string;
    leftCents: number;
    rightCents: number;
    pairedCents: number;
    bonusCents: number;
    carryOutLeft: number;
    carryOutRight: number;
    capped: boolean;
  }[];
}

const node = (a: { id: string; referralCode: string; user: { name: string } }): BinaryNode => ({
  id: a.id,
  referralCode: a.referralCode,
  name: a.user.name,
});
const nodeSelect = { id: true, referralCode: true, user: { select: { name: true } } } as const;

/** A partner's place in the binary tree and their binary bonus. */
export async function binaryInfo(affiliateId: string, currency: string): Promise<BinaryInfo> {
  const [me, children, preview, history] = await Promise.all([
    prisma.affiliate.findUniqueOrThrow({
      where: { id: affiliateId },
      select: { binarySide: true, binaryParent: { select: nodeSelect } },
    }),
    prisma.affiliate.findMany({
      where: { binaryParentId: affiliateId },
      select: { ...nodeSelect, binarySide: true },
    }),
    previewBinary(prisma, { affiliateId }),
    prisma.binaryPeriod.findMany({
      where: { affiliateId },
      orderBy: { period: 'desc' },
      take: 6,
    }),
  ]);
  const child = (side: Side) => {
    const c = children.find((x) => x.binarySide === side);
    return c ? node(c) : null;
  };
  const c = preview.current;
  return {
    parent: me.binaryParent && me.binarySide ? { ...node(me.binaryParent), side: me.binarySide } : null,
    children: { LEFT: child('LEFT'), RIGHT: child('RIGHT') },
    legs: preview.legs,
    plan: preview.plan,
    text: preview.rules ? binaryText(preview.rules, currency) : null,
    current: c
      ? {
          period: c.period,
          start: c.start,
          end: c.end,
          leftCents: c.leftCents,
          rightCents: c.rightCents,
          carryInLeft: c.carryInLeft,
          carryInRight: c.carryInRight,
          pairedCents: c.pairedCents,
          bonusCents: c.bonusCents,
          capped: c.capped,
          paidCents: c.paidCents,
        }
      : null,
    history: history.map((h) => ({
      period: h.period,
      leftCents: Number(h.leftCents),
      rightCents: Number(h.rightCents),
      pairedCents: Number(h.pairedCents),
      bonusCents: Number(h.bonusCents),
      carryOutLeft: Number(h.carryOutLeft),
      carryOutRight: Number(h.carryOutRight),
      capped: h.capped,
    })),
  };
}

/** The binary tree below a partner, a few levels deep, for the network map. */
export async function binaryTreeBelow(affiliateId: string, depth = 4) {
  const rows = await prisma.binaryTree.findMany({
    where: { ancestorId: affiliateId, depth: { lte: depth } },
    orderBy: { depth: 'asc' },
    select: {
      depth: true,
      descendant: { select: { ...nodeSelect, binaryParentId: true, binarySide: true } },
    },
  });
  return rows.map((r) => ({
    ...node(r.descendant),
    parentId: r.descendant.binaryParentId,
    side: r.descendant.binarySide,
    depth: r.depth,
  }));
}

// ─── The IB dashboard (IB-6) ──────────────────────────────────────

export const DASHBOARD_DAYS = [7, 30, 90] as const;

export interface IbDay {
  day: string;
  commissionCents: number;
  volumeCents: number;
  lots: number;
  profitCents: number;
}

/**
 * The partner's IB dashboard over the last `days` days (today included): their commission, their
 * clients' trading (lots, volume, profit and loss) day by day, their clients and their sub-IBs.
 * Clients are shown by the platform's account ID and country only.
 */
export async function ibDashboard(
  affiliateId: string,
  days: number,
  opts: { clients: boolean; subs: boolean; currency: string },
) {
  // Calendar days in the reports' zone, and the moments they start and end
  const zone = await reportTimeZone(prisma);
  const today = new Date(`${localDay(new Date(), zone)}T00:00:00Z`);
  const to = new Date(today.getTime() + DAY_MS);
  const from = new Date(to.getTime() - days * DAY_MS);
  const dayKey = (d: Date) => d.toISOString().slice(0, 10);
  const span = dayBounds(dayKey(from), dayKey(to), zone);

  const [stats, trading, splitToMaster, master] = await Promise.all([
    prisma.dailyStat.groupBy({
      by: ['day'],
      where: { affiliateId, day: { gte: from, lt: to } },
      _sum: {
        commissionCents: true,
        reversedCents: true,
        ibCents: true,
        overrideCents: true,
        splitCents: true,
        binaryCents: true,
      },
    }),
    // Straight from the trades: profit is not in the daily totals
    prisma.$queryRaw<
      {
        day: Date;
        trades: bigint;
        clients: bigint;
        lots: bigint | null;
        volume: bigint | null;
        profit: bigint | null;
      }[]
    >`
      SELECT (t.closed_at AT TIME ZONE 'UTC' AT TIME ZONE ${zone}::text)::date AS day, COUNT(*) AS trades, COUNT(DISTINCT t.trader_id) AS clients,
             SUM(t.lots_hundredths) AS lots, SUM(t.notional_base_cents) AS volume, SUM(t.profit_base_cents) AS profit
        FROM trades t JOIN traders r ON r.id = t.trader_id
       WHERE r.affiliate_id = ${affiliateId} AND t.closed_at >= ${span.from} AND t.closed_at < ${span.to}
       GROUP BY 1`,
    splitAt(prisma, affiliateId, new Date()),
    prisma.affiliate.findUniqueOrThrow({
      where: { id: affiliateId },
      select: { master: { select: { referralCode: true, user: { select: { name: true } } } } },
    }),
  ]);
  const series: IbDay[] = [];
  for (let d = from.getTime(); d < to.getTime(); d += DAY_MS) {
    const key = new Date(d).toISOString().slice(0, 10);
    const s = stats.find((x) => x.day.toISOString().slice(0, 10) === key)?._sum;
    const t = trading.find((x) => x.day.toISOString().slice(0, 10) === key);
    series.push({
      day: key,
      commissionCents: Number(s?.commissionCents ?? 0) - Number(s?.reversedCents ?? 0),
      volumeCents: Number(t?.volume ?? 0),
      lots: Number(t?.lots ?? 0) / 100,
      profitCents: Number(t?.profit ?? 0),
    });
  }
  const sum = (f: (s: (typeof stats)[number]['_sum']) => bigint | null) =>
    stats.reduce((n, s) => n + Number(f(s._sum) ?? 0), 0);
  const [activeClients, allClients] = await Promise.all([
    prisma.trade
      .findMany({
        where: { closedAt: { gte: span.from, lt: span.to }, trader: { affiliateId } },
        distinct: ['traderId'],
        select: { traderId: true },
      })
      .then((r) => r.length),
    prisma.trader.count({ where: { affiliateId } }),
  ]);
  const totals = {
    commissionCents: series.reduce((n, d) => n + d.commissionCents, 0),
    ibCents: sum((s) => s.ibCents),
    overrideCents: sum((s) => s.overrideCents),
    splitCents: sum((s) => s.splitCents),
    binaryCents: sum((s) => s.binaryCents),
    volumeCents: series.reduce((n, d) => n + d.volumeCents, 0),
    lots: Math.round(series.reduce((n, d) => n + d.lots, 0) * 100) / 100,
    profitCents: series.reduce((n, d) => n + d.profitCents, 0),
    trades: trading.reduce((n, t) => n + Number(t.trades), 0),
    activeClients,
    clients: allClients,
  };

  const clients = opts.clients ? await clientsOf(affiliateId, span.from, span.to) : null;
  const subs = opts.subs ? await subIbs(affiliateId, { from, to }, span) : null;
  return {
    days,
    range: { from: dayKey(from), to: dayKey(today), timeZone: zone },
    totals,
    series,
    clients,
    subs,
    split: splitToMaster
      ? {
          percent: splitToMaster.percent,
          master: master.master
            ? { referralCode: master.master.referralCode, name: master.master.user.name }
            : null,
        }
      : null,
    binary: opts.subs
      ? { ...(await binaryInfo(affiliateId, opts.currency)), tree: await binaryTreeBelow(affiliateId) }
      : null,
  };
}

async function clientsOf(affiliateId: string, from: Date, to: Date) {
  const rows = await prisma.$queryRaw<
    {
      trader_id: string;
      external_id: string;
      country: string | null;
      accounts: bigint;
      trades: bigint;
      lots: bigint | null;
      volume: bigint | null;
      profit: bigint | null;
      last: Date;
    }[]
  >`
    SELECT r.id AS trader_id, r.external_id, NULLIF(r.country, '') AS country,
           COUNT(DISTINCT t.trading_account_id) AS accounts, COUNT(*) AS trades,
           SUM(t.lots_hundredths) AS lots, SUM(t.notional_base_cents) AS volume,
           SUM(t.profit_base_cents) AS profit, MAX(t.closed_at) AS last
      FROM trades t JOIN traders r ON r.id = t.trader_id
     WHERE r.affiliate_id = ${affiliateId} AND t.closed_at >= ${from} AND t.closed_at < ${to}
     GROUP BY r.id, r.external_id, r.country
     ORDER BY SUM(t.notional_base_cents) DESC NULLS LAST, r.external_id
     LIMIT 100`;
  return rows.map((r) => ({
    id: r.trader_id,
    account: r.external_id,
    country: r.country,
    accounts: Number(r.accounts),
    trades: Number(r.trades),
    lots: Number(r.lots ?? 0) / 100,
    volumeCents: Number(r.volume ?? 0),
    profitCents: Number(r.profit ?? 0),
    lastTradeAt: r.last.toISOString(),
  }));
}

/** Everyone below the partner, with their clients' trading and what the partner earned on them. */
async function subIbs(affiliateId: string, range: { from: Date; to: Date }, span: { from: Date; to: Date }) {
  const [subs, splits] = await Promise.all([subTree(affiliateId, range), splitsFromSubs(affiliateId)]);
  if (!subs.length) return [];
  const ids = subs.map((s) => s.id);
  const [trading, clients] = await Promise.all([
    // Straight from the trades, like the partner's own figures (the daily totals lag a refresh)
    prisma.$queryRaw<{ affiliateId: string; trades: bigint; lots: bigint | null; volume: bigint | null }[]>`
      SELECT r.affiliate_id AS "affiliateId", COUNT(*) AS trades, SUM(t.lots_hundredths) AS lots,
             SUM(t.notional_base_cents) AS volume
        FROM trades t JOIN traders r ON r.id = t.trader_id
       WHERE r.affiliate_id IN (${Prisma.join(ids)}) AND t.closed_at >= ${span.from} AND t.closed_at < ${span.to}
       GROUP BY 1`,
    prisma.trader.groupBy({ by: ['affiliateId'], where: { affiliateId: { in: ids } }, _count: true }),
  ]);
  return subs.map((s) => {
    const r = trading.find((x) => x.affiliateId === s.id);
    const t = r && { trades: r.trades, lotsHundredths: r.lots, volumeCents: r.volume };
    return {
      id: s.id,
      referralCode: s.referralCode,
      name: s.name,
      depth: s.depth,
      masterId: s.masterId,
      status: s.status,
      clients: clients.find((c) => c.affiliateId === s.id)?._count ?? 0,
      trades: Number(t?.trades ?? 0),
      lots: Number(t?.lotsHundredths ?? 0) / 100,
      volumeCents: Number(t?.volumeCents ?? 0),
      earnedCents: s.overrideCents,
      splitPercent: splits.find((x) => x.affiliateId === s.id)?.percent ?? null,
    };
  });
}

/** Whether the partner has anything for an IB dashboard: an IB plan, trading clients or subs. */
export async function hasNetwork(affiliateId: string): Promise<boolean> {
  const [subs, traded] = await Promise.all([
    prisma.affiliateTree.count({ where: { ancestorId: affiliateId } }),
    prisma.trade.count({ where: { trader: { affiliateId } }, take: 1 }),
  ]);
  return subs > 0 || traded > 0;
}
