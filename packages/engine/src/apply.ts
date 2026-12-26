/**
 * The engine against the database. Called by @fb/ingest inside the event's transaction (the
 * trader row is already locked), so two events of one trader never race:
 *
 *   applyEvent(tx, eventId)  a processed purchase or reset → commissions (COM-1..5, COM-8), plus a
 *                            boost if one is running (BEY-13);
 *                            a processed refund or chargeback → reversals (COM-9);
 *                            a stage passed or a funded account → a milestone bonus (COM-17);
 *                            a trader payout → a RevShare deduction (COM-18);
 *                            and any event may complete a bounty (BEY-13)
 *   planEvent(tx, event)     what an event earns, without writing it (recalculation, simulator)
 *
 * And from the connector worker and the payment cycle:
 *
 *   matureCommissions        PENDING commissions whose hold is over → READY (COM-7, COM-8)
 *   settleNegativeBalance    write off a negative balance unless the plan carries it (COM-12)
 *   rejectCommission         staff reject a commission that is not approved yet (COM-7)
 *
 * Everything is idempotent: a commission is unique per (event, tier, kind, revision), a reversal
 * per (commission, refund event) and a bounty per (bounty, partner), so processing an event twice
 * changes nothing. The amount an event earns of a kind is the sum over its revisions (MTR-7).
 */
import type { CommissionStatus, Prisma, PrismaClient } from '@fb/db';
import { fraudSettings, holdDaysFor } from '@fb/shared/fraud';
import {
  type AssignmentInput,
  addDays,
  type BoostInput,
  type Calculation,
  type CommissionLine,
  calculate,
  calculateBoost,
  calculateMilestone,
  calculatePayoutDeduction,
  type KpiValues,
  kpiWindows,
  type MilestoneEvent,
  negativeWriteOff,
  type PlanInput,
  type ProductRuleInput,
  pickAssignment,
  reversalTarget,
} from './calc';
import { partnerKpis } from './kpis';
import { calculateLoyalty, type LoyaltyTrack, levelAssignments, rewardAt } from './loyalty-rules';
import { loyaltyTracks } from './loyalty-track';
import { applyOfferEvent, syncConversion } from './offer-network';
import { type CreatedOverride, createOverrides, matureOverrides, rejectOverrides } from './overrides';
import { calculateLead } from './plan-rules';
import { matureSplits } from './splits';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const PURCHASE_TYPES = ['PURCHASE', 'RESET'] as const;
const MILESTONE_TYPES = ['CHALLENGE_PASSED', 'FUNDED'] as const;
const REFUND_TYPES = ['REFUND', 'CHARGEBACK'] as const;
/** Events staff enter by hand (EVT-9) */
const MANUAL_SOURCE = 'manual';
/** Still owed to the affiliate and not in the ledger yet: a reversal just reduces it. */
const OPEN: CommissionStatus[] = ['PENDING', 'READY', 'IN_APPROVAL', 'APPROVED'];
/** Commissions that do not count: refused, cancelled, or fully taken back */
const NOT_COUNTED: CommissionStatus[] = ['REJECTED', 'CANCELLED', 'REVERSED'];

export interface ApplyResult {
  created: { id: string; kind: string; amountCents: number }[];
  /** The masters' overrides on the commissions created (MT-2) */
  overrides: CreatedOverride[];
  reversed: { commissionId: string; amountCents: number; clawback: boolean }[];
  skipped: Calculation['skipped'];
  planId: string | null;
}

const none = (): ApplyResult => ({ created: [], overrides: [], reversed: [], skipped: [], planId: null });

/** Commissions or reversals for one processed event. Any other event type is a no-op. */
export async function applyEvent(tx: Tx, eventId: string, opts: { now?: Date } = {}): Promise<ApplyResult> {
  const now = opts.now ?? new Date();
  const ev = await tx.platformEvent.findUniqueOrThrow({ where: { id: eventId } });
  if (ev.status !== 'PROCESSED' || !ev.affiliateId) return none();
  // Held for fraud review, or rejected there (FRD-3): it earns nothing
  if (ev.reviewStatus === 'PENDING' || ev.reviewStatus === 'REJECTED') return none();

  if ((REFUND_TYPES as readonly string[]).includes(ev.type)) {
    if (!ev.orderId) return none();
    const purchase = await tx.platformEvent.findFirst({
      where: {
        brandId: ev.brandId,
        // Order IDs are unique within a source; a refund entered by hand (EVT-9) reverses the
        // same trader's purchase from whichever source it came
        ...(ev.source === MANUAL_SOURCE ? { traderId: ev.traderId } : { source: ev.source }),
        type: { in: [...PURCHASE_TYPES] },
        OR: [{ orderId: ev.orderId }, { externalId: ev.orderId }],
      },
      orderBy: { receivedAt: 'asc' },
    });
    if (!purchase) return none();
    const reversed = await reconcileOrder(tx, purchase, ev.id, now);
    // An offer's sale: the advertiser's amount and the margin follow (NET-4)
    if (purchase.offerId) await syncConversion(tx, purchase.id);
    return { ...none(), reversed };
  }

  // A result an advertiser reported on an offer is paid by the offer's goal, not the plan (NET-5)
  if (ev.offerId) {
    const r = await applyOfferEvent(tx, ev, now);
    const reversed = (PURCHASE_TYPES as readonly string[]).includes(ev.type)
      ? await reconcileOrder(tx, ev, null, now)
      : [];
    if (reversed.length) await syncConversion(tx, ev.id);
    return {
      created: r.created,
      overrides: r.overrides,
      reversed,
      skipped: r.skipped as Calculation['skipped'],
      planId: null,
    };
  }

  const planned = await planEvent(tx, ev);
  const result: ApplyResult = {
    created: [],
    overrides: [],
    reversed: [],
    skipped: planned.skipped,
    planId: planned.plan?.id ?? null,
  };
  if (planned.plan && planned.lines.length)
    result.created = await insertLines(tx, ev, planned, planned.lines, now);
  // A refund processed before this purchase had its commissions (e.g. attributed late)
  if ((PURCHASE_TYPES as readonly string[]).includes(ev.type))
    result.reversed = await reconcileOrder(tx, ev, null, now);
  result.created.push(...(await awardBounties(tx, ev, now)));
  result.overrides = await createOverrides(
    tx,
    result.created.map((c) => c.id),
  );
  return result;
}

export type EventRow = Awaited<ReturnType<Tx['platformEvent']['findUniqueOrThrow']>>;

/** A trader that is not in the database (the simulator). */
export interface VirtualTrader {
  country: string | null;
  signedUpAt: Date | null;
  firstPurchaseAt: Date | null;
  click: { createdAt: Date; campaignId: string | null } | null;
  /** For a stage passed: the stage */
  stage?: 'PHASE_1' | 'PHASE_2' | 'FUNDED' | null;
}

export interface PlanOptions {
  /** The simulator: this trader instead of the event's */
  trader?: VirtualTrader;
  /**
   * Recalculation: only commissions of earlier events count as "already paid" (CPA, first-purchase
   * RevShare, once-per-trader bonuses), with the run's planned changes (event → kind → cents)
   */
  recalc?: { pending: ReadonlyMap<string, ReadonlyMap<string, number>> };
  /** The loyalty preview: these levels instead of the partner's own (an empty list: none) */
  loyalty?: readonly LoyaltyTrack[];
}

export interface EventPlan {
  lines: CommissionLine[];
  skipped: Calculation['skipped'];
  plan: PlanInput | null;
  holdDays: number;
  traderId: string | null;
  userId: string | null;
  /** The boosts in the BOOST line */
  promotionIds: string[];
  /** The level behind the LOYALTY line */
  loyalty: { planId: string; levelId: string } | null;
}

/** The columns that name what paid a line: the boost, or the loyalty level. */
export function lineSource(kind: string, planned: Pick<EventPlan, 'promotionIds' | 'loyalty'>) {
  return {
    ...(kind === 'BOOST' && planned.promotionIds[0] && { promotionId: planned.promotionIds[0] }),
    ...(kind === 'LOYALTY' &&
      planned.loyalty && { loyaltyPlanId: planned.loyalty.planId, loyaltyLevelId: planned.loyalty.levelId }),
  };
}

/** What an event earns under the plan in force (no writes). */
export async function planEvent(tx: Db, ev: EventRow, opts: PlanOptions = {}): Promise<EventPlan> {
  const empty = (reason: string | null, extra: Partial<EventPlan> = {}): EventPlan => ({
    lines: [],
    skipped: reason ? [{ kind: 'ALL', reason }] : [],
    plan: null,
    holdDays: 0,
    traderId: null,
    userId: null,
    promotionIds: [],
    loyalty: null,
    ...extra,
  });
  const isPurchase = (PURCHASE_TYPES as readonly string[]).includes(ev.type);
  const isMilestone = (MILESTONE_TYPES as readonly string[]).includes(ev.type);
  const isPayout = ev.type === 'TRADER_PAYOUT';
  const isSignup = ev.type === 'SIGNUP';
  if (!ev.affiliateId || !(isPurchase || isMilestone || isPayout || isSignup)) return empty(null);
  if ((isPurchase && ev.netBaseCents == null) || (isPayout && (ev.netBaseCents ?? 0) <= 0))
    return empty(null);

  const tracks = opts.loyalty ?? (await loyaltyTracks(tx, ev.affiliateId));
  const ctx = await context(tx, ev, opts.trader, tracks);
  if ('skip' in ctx) return empty(ctx.skip as string);
  const base = {
    plan: ctx.plan,
    // The partner's risk and trust levels add (or take off) days (FRD-4)
    holdDays: holdDaysFor(
      ctx.plan.holdDays ?? ctx.brand.commissionHoldDays,
      ctx.affiliate,
      fraudSettings(ctx.brand.fraudSettings),
    ),
    traderId: ctx.trader.id,
    userId: ctx.affiliate.userId,
    promotionIds: [] as string[],
    loyalty: null,
  };
  const reward = rewardAt(tracks, ev.occurredAt);
  const loyalty = reward && { planId: reward.planId, levelId: reward.levelId };

  if (isSignup) {
    // Only a CPL plan pays for a sign-up (COM-14)
    if (ctx.plan.type !== 'CPL') return { ...base, lines: [], skipped: [] };
    // CPL caps count the partner's earlier sign-ups: one sign-up at a time per partner (COM-14).
    // Only here: other sign-ups need no lock, so a busy partner's do not queue (step 5.3)
    if (ev.affiliateId)
      await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${ev.affiliateId} FOR NO KEY UPDATE`;
    const [earlier, kpis, counts] = await Promise.all([
      ctx.trader.id ? paidBefore(tx, ev, ctx.trader.id, opts) : [],
      kpisFor(tx, ev, ctx.plan),
      leadsPaid(tx, ev, ctx.plan.id),
    ]);
    const calc = calculateLead(ctx.plan, {
      occurredAt: ev.occurredAt,
      traderCountry: ctx.trader.country,
      alreadyPaid: earlier.some((c) => c.kind === 'CPL'),
      paidToday: counts.today,
      paidThisMonth: counts.month,
      partnerKpis: kpis,
    });
    const extra = calculateLoyalty(reward, calc.lines);
    return {
      ...base,
      loyalty,
      lines: [...calc.lines, ...extra.lines],
      skipped: [...calc.skipped, ...extra.skipped],
    };
  }

  if (isPayout) {
    const calc = calculatePayoutDeduction(ctx.plan, {
      occurredAt: ev.occurredAt,
      payoutBaseCents: ev.netBaseCents as number,
      traderSince: ctx.acquiredAt,
    });
    return { ...base, ...calc };
  }

  const [earlier, kpis] = await Promise.all([
    ctx.trader.id ? paidBefore(tx, ev, ctx.trader.id, opts) : [],
    kpisFor(tx, ev, ctx.plan),
  ]);

  if (isMilestone) {
    const account =
      opts.trader?.stage !== undefined
        ? { stage: opts.trader.stage }
        : ev.tradingAccountId
          ? await tx.tradingAccount.findUnique({
              where: { id: ev.tradingAccountId },
              select: { stage: true },
            })
          : null;
    const calc = calculateMilestone(ctx.plan, {
      event: ev.type as MilestoneEvent,
      stage: account?.stage ?? null,
      traderCountry: ctx.trader.country,
      alreadyPaid: new Set(earlier.filter((c) => c.kind === 'MILESTONE').map((c) => c.milestone ?? '')),
      partnerKpis: kpis,
    });
    return { ...base, ...calc };
  }

  const product = ev.productId
    ? await tx.product.findUnique({
        where: { id: ev.productId },
        select: { id: true, type: true, accountSize: true },
      })
    : null;
  const calc = calculate(ctx.plan, ctx.rules, {
    type: ev.type as 'PURCHASE' | 'RESET',
    occurredAt: ev.occurredAt,
    isFirstPurchase: ev.isFirstPurchase === true,
    netBaseCents: ev.netBaseCents as number,
    product,
    traderCountry: ctx.trader.country,
    traderSince: ctx.acquiredAt,
    clickOrSignupAt: ctx.click?.createdAt ?? ctx.trader.signedUpAt,
    firstPurchaseAt: ctx.trader.firstPurchaseAt ?? ev.occurredAt,
    alreadyPaid: {
      cpa: earlier.some((c) => c.kind === 'CPA'),
      firstRevShare: earlier.some((c) => c.kind === 'REVSHARE' && c.scope === 'FIRST_PURCHASE'),
    },
    feeBaseCents: ev.feeBaseCents,
    partnerKpis: kpis,
  });
  const boosts = await activePromotions(tx, ev.brandId, ctx.affiliate, ev.occurredAt, 'BOOST');
  const boost = calculateBoost(
    boosts.map(
      (b): BoostInput => ({
        id: b.id,
        name: b.name,
        revSharePercent: b.revSharePercent?.toString() ?? null,
        cpaCents: b.cpaCents,
      }),
    ),
    calc.lines,
  );
  const promotionIds = String(boost.lines[0]?.calc.promotionIds ?? '')
    .split(',')
    .filter(Boolean);
  const extra = calculateLoyalty(reward, calc.lines);
  return {
    ...base,
    lines: [...calc.lines, ...boost.lines, ...extra.lines],
    skipped: [...calc.skipped, ...boost.skipped, ...extra.skipped],
    promotionIds,
    loyalty,
  };
}

/** The affiliate, trader and plan an event is paid under, or why there is none. */
async function context(
  tx: Db,
  ev: EventRow,
  virtual: VirtualTrader | undefined,
  loyalty: readonly LoyaltyTrack[],
) {
  const affiliateId = ev.affiliateId as string;
  const [affiliate, stored, brand] = await Promise.all([
    tx.affiliate.findUniqueOrThrow({
      where: { id: affiliateId },
      select: {
        id: true,
        userId: true,
        partnerGroupId: true,
        country: true,
        riskLevel: true,
        trustLevel: true,
      },
    }),
    !virtual && ev.traderId
      ? tx.trader.findUnique({
          where: { id: ev.traderId },
          include: { click: { select: { createdAt: true, campaignId: true, affiliateId: true } } },
        })
      : null,
    tx.brand.findUniqueOrThrow({
      where: { id: ev.brandId },
      select: { commissionHoldDays: true, fraudSettings: true },
    }),
  ]);
  const trader = virtual
    ? {
        id: null as string | null,
        country: virtual.country,
        signedUpAt: virtual.signedUpAt,
        firstPurchaseAt: virtual.firstPurchaseAt,
        click: virtual.click ? { ...virtual.click, affiliateId } : null,
      }
    : stored;
  if (!trader) return { skip: 'event has no trader' } as const;
  // Traders from a country the programme blocks earn partners nothing (SET-3)
  const traderCountry = trader.country?.toUpperCase() ?? null;
  if (
    traderCountry &&
    (await tx.countrySetting.findFirst({
      where: { brandId: ev.brandId, country: traderCountry, tradersBlocked: true },
      select: { country: true },
    }))
  )
    return { skip: `traders from ${traderCountry} are blocked for the programme` } as const;
  // The click only counts for the campaign if it was this affiliate's
  const click = trader.click?.affiliateId === affiliateId ? trader.click : null;
  const acquiredAt = trader.signedUpAt ?? trader.firstPurchaseAt ?? ev.occurredAt;
  const resolved = await resolvePlan(tx, ev.brandId, {
    campaignId: click?.campaignId ?? null,
    affiliateId,
    partnerGroupId: affiliate.partnerGroupId,
    country: affiliate.country,
    at: ev.occurredAt,
    acquiredAt,
    loyalty,
  });
  if (!resolved) return { skip: 'no plan assigned' } as const;
  return { affiliate, trader, brand, click, acquiredAt, ...resolved };
}

/**
 * This trader's other commissions from this partner that still count, one per event and kind
 * (summed over revisions, so a recalculation that took one to 0 means it was never paid).
 */
async function paidBefore(
  tx: Db,
  ev: EventRow,
  traderId: string,
  opts: PlanOptions,
): Promise<{ kind: string; scope?: string; milestone?: string }[]> {
  const rows = await tx.commission.findMany({
    where: {
      traderId,
      affiliateId: ev.affiliateId as string,
      tierLevel: 0,
      kind: { in: ['CPA', 'REVSHARE', 'MILESTONE', 'CPL'] },
      status: { notIn: NOT_COUNTED },
      eventId: { not: ev.id },
      ...(opts.recalc && { event: { occurredAt: { lt: ev.occurredAt } } }),
    },
    select: { eventId: true, kind: true, amountCents: true, revision: true, calc: true },
  });
  const groups = new Map<string, { kind: string; cents: number; calc: Record<string, unknown> }>();
  for (const r of rows) {
    const key = `${r.eventId}:${r.kind}`;
    const g = groups.get(key) ?? { kind: r.kind as string, cents: 0, calc: {} };
    g.cents += r.amountCents;
    if (r.revision === 0) g.calc = (r.calc ?? {}) as Record<string, unknown>;
    groups.set(key, g);
  }
  if (opts.recalc)
    for (const [eventId, kinds] of opts.recalc.pending)
      for (const [kind, cents] of kinds) {
        const g = groups.get(`${eventId}:${kind}`);
        if (g) g.cents += cents;
      }
  return [...groups.values()]
    .filter((g) => g.cents > 0)
    .map((g) => ({
      kind: g.kind,
      scope: typeof g.calc.scope === 'string' ? g.calc.scope : undefined,
      milestone: typeof g.calc.milestone === 'string' ? g.calc.milestone : undefined,
    }));
}

/**
 * Sign-ups this partner was already paid a CPL for under the plan, earlier on the event's day and
 * in its month (UTC), for the caps (COM-14). A CPL a recalculation took back to 0 does not count.
 */
async function leadsPaid(tx: Db, ev: EventRow, planId: string): Promise<{ today: number; month: number }> {
  const at = ev.occurredAt;
  const monthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const dayStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const rows = await tx.commission.findMany({
    where: {
      affiliateId: ev.affiliateId as string,
      planId,
      tierLevel: 0,
      kind: 'CPL',
      status: { notIn: NOT_COUNTED },
      eventId: { not: ev.id },
      // Earlier events, in recalculation's order (occurred, received, ID): sign-ups at the same
      // moment (batch imports) count in the order they arrived, so they cannot all pass the cap
      event: {
        OR: [
          { occurredAt: { gte: monthStart, lt: at } },
          { occurredAt: at, receivedAt: { lt: ev.receivedAt } },
          { occurredAt: at, receivedAt: ev.receivedAt, id: { lt: ev.id } },
        ],
      },
    },
    select: { eventId: true, amountCents: true, event: { select: { occurredAt: true } } },
  });
  const byEvent = new Map<string, { cents: number; at: Date }>();
  for (const r of rows) {
    const g = byEvent.get(r.eventId as string) ?? { cents: 0, at: r.event?.occurredAt ?? at };
    g.cents += r.amountCents;
    byEvent.set(r.eventId as string, g);
  }
  const paid = [...byEvent.values()].filter((g) => g.cents > 0);
  return { today: paid.filter((g) => g.at >= dayStart).length, month: paid.length };
}

/** The partner's KPIs for the plan's conditions (COM-11, COM-16), each over its days before the event. */
async function kpisFor(tx: Db, ev: EventRow, plan: PlanInput): Promise<KpiValues | undefined> {
  const windows = kpiWindows(plan);
  if (!windows.length) return undefined;
  const out: Record<string, number | null> = {};
  for (const w of windows) {
    const values = await partnerKpis(tx, {
      brandId: ev.brandId,
      affiliateId: ev.affiliateId as string,
      from: addDays(ev.occurredAt, -w.days),
      to: ev.occurredAt,
    });
    // Rules over different windows may use the same KPI: keyed "kpi@days"
    for (const k of w.keys) out[`${k}@${w.days}`] = values[k] ?? null;
  }
  return out;
}

/** Boosts or bounties running at `at` for this partner (everyone, their group, or them). */
export async function activePromotions(
  db: Db,
  brandId: string,
  affiliate: { id: string; partnerGroupId: string | null },
  at: Date,
  kind: 'BOOST' | 'BOUNTY',
) {
  return db.promotion.findMany({
    where: {
      brandId,
      kind,
      status: 'ACTIVE',
      startsAt: { lte: at },
      endsAt: { gt: at },
      OR: [
        { affiliateIds: { isEmpty: true }, partnerGroupIds: { isEmpty: true } },
        { affiliateIds: { has: affiliate.id } },
        ...(affiliate.partnerGroupId ? [{ partnerGroupIds: { has: affiliate.partnerGroupId } }] : []),
      ],
    },
    orderBy: { startsAt: 'asc' },
  });
}

/** Writes the planned lines as commissions; a kind already made for the event is left alone. */
async function insertLines(
  tx: Tx,
  ev: EventRow,
  planned: Pick<EventPlan, 'plan' | 'holdDays' | 'traderId' | 'userId' | 'promotionIds' | 'loyalty'>,
  lines: CommissionLine[],
  now: Date,
): Promise<ApplyResult['created']> {
  const plan = planned.plan as PlanInput;
  const maturesAt = addDays(ev.occurredAt, planned.holdDays);
  const created: ApplyResult['created'] = [];
  const existing = new Set(
    (await tx.commission.findMany({ where: { eventId: ev.id, tierLevel: 0 }, select: { kind: true } })).map(
      (c) => c.kind,
    ),
  );
  for (const line of lines) {
    if (existing.has(line.kind)) continue; // processed before: nothing changes
    const row = await tx.commission.create({
      data: {
        brandId: ev.brandId,
        affiliateId: ev.affiliateId as string,
        userId: planned.userId,
        eventId: ev.id,
        traderId: planned.traderId,
        planId: plan.id,
        planVersion: plan.version,
        tierLevel: 0,
        kind: line.kind,
        amountCents: line.amountCents,
        baseCents: line.baseCents,
        rate: line.rate,
        maturesAt,
        status: maturesAt <= now ? 'READY' : 'PENDING',
        ...lineSource(line.kind, planned),
        calc: { ...line.calc, holdDays: planned.holdDays } as Prisma.InputJsonObject,
      },
      select: { id: true },
    });
    created.push({ id: row.id, kind: line.kind, amountCents: line.amountCents });
  }
  return created;
}

/**
 * Bounties (BEY-13) this event completes: the partner's KPI over the bounty's window so far
 * reaches the target. Paid once per partner (a unique award row; a second transaction that
 * loses the race removes its commission).
 */
async function awardBounties(tx: Tx, ev: EventRow, now: Date): Promise<ApplyResult['created']> {
  if (!ev.affiliateId || (REFUND_TYPES as readonly string[]).includes(ev.type)) return [];
  const affiliate = await tx.affiliate.findUniqueOrThrow({
    where: { id: ev.affiliateId },
    select: { id: true, userId: true, partnerGroupId: true },
  });
  const bounties = (await activePromotions(tx, ev.brandId, affiliate, ev.occurredAt, 'BOUNTY')).filter(
    (b) => b.kpi && b.target != null && b.amountCents,
  );
  if (!bounties.length) return [];
  const done = new Set(
    (
      await tx.promotionAward.findMany({
        where: { affiliateId: affiliate.id, promotionId: { in: bounties.map((b) => b.id) } },
        select: { promotionId: true },
      })
    ).map((a) => a.promotionId),
  );
  const brand = await tx.brand.findUniqueOrThrow({
    where: { id: ev.brandId },
    select: { commissionHoldDays: true },
  });
  const created: ApplyResult['created'] = [];
  for (const b of bounties) {
    if (done.has(b.id)) continue;
    const values = await partnerKpis(tx, {
      brandId: ev.brandId,
      affiliateId: affiliate.id,
      from: b.startsAt,
      // Up to and including this event
      to: new Date(ev.occurredAt.getTime() + 1),
    });
    const value = values[b.kpi as string];
    if (value == null || value < (b.target as number)) continue;
    const maturesAt = addDays(ev.occurredAt, brand.commissionHoldDays);
    const row = await tx.commission.create({
      data: {
        brandId: ev.brandId,
        affiliateId: affiliate.id,
        userId: affiliate.userId,
        traderId: ev.traderId,
        kind: 'BOUNTY',
        amountCents: b.amountCents as number,
        rate: 0,
        earnedAt: ev.occurredAt,
        promotionId: b.id,
        maturesAt,
        status: maturesAt <= now ? 'READY' : 'PENDING',
        calc: {
          bounty: b.name,
          kpi: b.kpi,
          target: b.target,
          value,
          from: b.startsAt.toISOString(),
          reachedWith: ev.id,
          holdDays: brand.commissionHoldDays,
        } as Prisma.InputJsonObject,
      },
      select: { id: true },
    });
    const won = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO promotion_awards (id, promotion_id, affiliate_id, commission_id, value, created_at)
      VALUES (${`aw_${row.id}`}, ${b.id}, ${affiliate.id}, ${row.id}, ${value}, ${now})
      ON CONFLICT (promotion_id, affiliate_id) DO NOTHING
      RETURNING id`;
    if (!won.length) {
      await tx.commission.delete({ where: { id: row.id } });
      continue;
    }
    created.push({ id: row.id, kind: 'BOUNTY', amountCents: b.amountCents as number });
  }
  return created;
}

/** The plan in force (COM-5, COM-6), with its product rules. */
export async function resolvePlan(
  db: Db,
  brandId: string,
  t: {
    campaignId: string | null;
    affiliateId: string;
    partnerGroupId: string | null;
    country: string | null;
    at: Date;
    acquiredAt: Date;
    /** The partner's loyalty levels, if already read (or the preview's) */
    loyalty?: readonly LoyaltyTrack[];
  },
): Promise<{ plan: PlanInput; rules: ProductRuleInput[]; level: string; assignmentId: string } | null> {
  const targets: Prisma.PlanAssignmentWhereInput[] = [
    { affiliateId: t.affiliateId },
    { affiliateId: null, partnerGroupId: null, campaignId: null, country: null, regionId: null },
  ];
  if (t.campaignId) targets.push({ campaignId: t.campaignId });
  if (t.partnerGroupId) targets.push({ partnerGroupId: t.partnerGroupId });
  // The region of the partner's country (SET-3)
  const regionId = t.country
    ? ((
        await db.countrySetting.findUnique({
          where: { brandId_country: { brandId, country: t.country.toUpperCase() } },
          select: { regionId: true },
        })
      )?.regionId ?? null)
    : null;
  if (t.country) targets.push({ country: t.country.toUpperCase() });
  if (regionId) targets.push({ regionId });
  const stored = await db.planAssignment.findMany({
    where: { OR: targets, plan: { brandId, status: 'ACTIVE' } },
  });
  // Plans that come with the partner's loyalty level (GAM-1), while they are active
  const byLevel = levelAssignments(t.loyalty ?? (await loyaltyTracks(db, t.affiliateId)), t.affiliateId);
  const active = byLevel.length
    ? new Set(
        (
          await db.commissionPlan.findMany({
            where: { id: { in: [...new Set(byLevel.map((a) => a.planId))] }, brandId, status: 'ACTIVE' },
            select: { id: true },
          })
        ).map((p) => p.id),
      )
    : null;
  const assignments: AssignmentInput[] = [
    ...(stored as Omit<AssignmentInput, 'loyalty'>[]),
    ...byLevel.filter((a) => active?.has(a.planId)),
  ];
  const picked = pickAssignment(assignments, { ...t, regionId }, t.at, t.acquiredAt);
  if (!picked) return null;
  const plan = await db.commissionPlan.findUniqueOrThrow({
    where: { id: picked.assignment.planId },
    include: { productRules: true },
  });
  return {
    plan: {
      id: plan.id,
      version: plan.version,
      name: plan.name,
      type: plan.type,
      cpaCents: plan.cpaCents,
      revSharePercent: plan.revSharePercent?.toString() ?? null,
      revShareScope: plan.revShareScope,
      durationMonths: plan.durationMonths,
      qualification: plan.qualification,
      holdDays: plan.holdDays,
      carryNegative: plan.carryNegative,
      deductTraderPayouts: plan.deductTraderPayouts,
      deductPaymentFees: plan.deductPaymentFees,
      paymentFeePercent: plan.paymentFeePercent?.toString() ?? null,
      milestones: plan.milestones,
      overrides: plan.overrides,
      cplCents: plan.cplCents,
      cpcCents: plan.cpcCents,
      caps: plan.caps,
      formula: plan.formula,
      highWaterMark: plan.highWaterMark,
    },
    rules: plan.productRules.map((r) => ({
      id: r.id,
      productId: r.productId,
      productType: r.productType,
      accountSize: r.accountSize,
      cpaCents: r.cpaCents,
      revSharePercent: r.revSharePercent?.toString() ?? null,
      excluded: r.excluded,
    })),
    level: picked.level,
    assignmentId: picked.assignment.id,
  };
}

/**
 * Brings a purchase's commissions in line with every refund and chargeback of its order so far
 * (COM-9). Unpaid commissions are reduced (REVERSED when nothing is left). A commission already
 * in the ledger gets a negative entry as well: a clawback if it was paid.
 */
export async function reconcileOrder(
  tx: Tx,
  purchase: EventRow,
  triggerId: string | null,
  now: Date,
): Promise<ApplyResult['reversed']> {
  const keys = [purchase.externalId, ...(purchase.orderId ? [purchase.orderId] : [])];
  const refunds = await tx.platformEvent.findMany({
    where: {
      brandId: purchase.brandId,
      OR: [{ source: purchase.source }, { source: MANUAL_SOURCE, traderId: purchase.traderId }],
      type: { in: [...REFUND_TYPES] },
      orderId: { in: keys },
      status: { in: ['PROCESSED', 'UNATTRIBUTED'] },
      netBaseCents: { not: null },
    },
    orderBy: [{ occurredAt: 'asc' }, { receivedAt: 'asc' }],
    select: { id: true, type: true, netBaseCents: true },
  });
  if (!refunds.length) return [];
  // Serialise with payment approval, which writes these commissions to the ledger. Split
  // commissions (MT-4) have no event: they go with the commission they split
  await tx.$queryRaw`
    SELECT id FROM commissions
     WHERE event_id = ${purchase.id}
        OR (kind::text = 'SPLIT' AND source_commission_id IN (SELECT id FROM commissions WHERE event_id = ${purchase.id}))
       FOR NO KEY UPDATE`;
  const commissions = await tx.commission.findMany({
    where: {
      OR: [{ eventId: purchase.id }, { kind: 'SPLIT', sourceCommission: { eventId: purchase.id } }],
      status: { notIn: ['REJECTED', 'REVERSED'] },
    },
  });
  if (!commissions.length) return [];

  const refundedNet = refunds.reduce((s, r) => s + (r.netBaseCents ?? 0), 0);
  const purchaseNet = purchase.netBaseCents ?? 0;
  const chargeback = refunds.some((r) => r.type === 'CHARGEBACK');
  const eventId = triggerId ?? (refunds[refunds.length - 1] as { id: string }).id;
  const out: ApplyResult['reversed'] = [];

  for (const c of commissions) {
    // A negative correction (MTR-7) is taken back in proportion too, so a full refund leaves 0
    const sign = c.amountCents < 0 ? -1 : 1;
    const target = sign * reversalTarget(sign * c.amountCents, refundedNet, purchaseNet, true);
    const delta = target - c.reversedCents;
    if (delta === 0 || (sign > 0 && delta < 0) || (sign < 0 && delta > 0)) continue;
    const reversedCents = c.reversedCents + delta;
    const what = chargeback ? 'chargeback' : 'refund';
    const inLedger = await tx.ledgerEntry.findFirst({
      // Credited by payment approval: a COMMISSION entry, or an ADJUSTMENT for a negative one
      // (an ADJUSTMENT without a payment is an earlier reversal, not the credit)
      where: {
        commissionId: c.id,
        OR: [{ type: 'COMMISSION' }, { type: 'ADJUSTMENT', paymentId: { not: null } }],
      },
      select: { id: true },
    });
    let ledgerEntryId: string | null = null;
    if (inLedger) {
      const clawback = c.status === 'PAID' && delta > 0;
      const entry = await tx.ledgerEntry.create({
        data: {
          brandId: c.brandId,
          affiliateId: c.affiliateId,
          type: clawback ? 'CLAWBACK' : 'ADJUSTMENT',
          amountBaseCents: -delta,
          commissionId: c.id,
          eventId,
          createdAt: now,
          note: `${clawback ? 'Clawback' : 'Reversal'} after a ${what} (${reversedCents} of ${c.amountCents} reversed)`,
        },
        select: { id: true },
      });
      ledgerEntryId = entry.id;
    }
    const full = Math.abs(reversedCents) >= Math.abs(c.amountCents);
    await tx.commission.update({
      where: { id: c.id },
      data: {
        reversedCents,
        ...(full && OPEN.includes(c.status) && { status: 'REVERSED' }),
        reason: full ? `reversed: ${what}` : `partly reversed: ${what}`,
      },
    });
    await tx.commissionReversal.upsert({
      where: { commissionId_eventId: { commissionId: c.id, eventId } },
      create: { commissionId: c.id, eventId, amountCents: delta, ledgerEntryId, createdAt: now },
      update: { amountCents: { increment: delta }, ...(ledgerEntryId && { ledgerEntryId }) },
    });
    out.push({ commissionId: c.id, amountCents: delta, clawback: c.status === 'PAID' && delta > 0 });
  }
  return out;
}

/**
 * PENDING engine commissions whose hold is over become READY (COM-8). A master's override also
 * waits for its sub's commission to be approved for payment (MT-2).
 */
export async function matureCommissions(db: Db, opts: { now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const r = await db.commission.updateMany({
    // Engine commissions: on an event, or event-less with a day they count on (tiers, bounties).
    // Masters' IB rows are their own day of pay (no source commission), so they mature alike.
    // A sub's side of a split commission waits for the commission it splits (matureSplits).
    where: {
      status: 'PENDING',
      AND: [
        { OR: [{ tierLevel: 0 }, { kind: 'IB' }] },
        { OR: [{ eventId: { not: null } }, { earnedAt: { not: null } }] },
        { OR: [{ kind: null }, { kind: { not: 'SPLIT' } }] },
      ],
      maturesAt: { lte: now },
    },
    data: { status: 'READY' },
  });
  return r.count + (await matureSplits(db, now)) + (await matureOverrides(db, now));
}

/**
 * Staff reject a commission before it is approved (COM-7); the masters' overrides and split
 * commissions on it go with it (MT-2, MT-4). A partner's IB day takes their masters' IB rows for
 * the same plan and day with it (IB-7). Split rows are not rejected on their own: reject the
 * commission they split. Returns false if it cannot be.
 */
export async function rejectCommission(
  db: Db,
  id: string,
  reason: string,
  by: string | null,
): Promise<boolean> {
  const run = async (tx: Db): Promise<boolean> => {
    const r = await tx.commission.updateMany({
      where: {
        id,
        AND: [
          { OR: [{ eventId: { not: null } }, { earnedAt: { not: null } }] },
          { OR: [{ kind: null }, { kind: { not: 'SPLIT' } }] },
        ],
        status: { in: ['PENDING', 'READY', 'IN_APPROVAL'] },
      },
      data: { status: 'REJECTED', reason: reason.slice(0, 500), approvedBy: by },
    });
    if (r.count !== 1) return false;
    await rejectOverrides(tx, [id], reason, by);
    const row = await tx.commission.findUniqueOrThrow({
      where: { id },
      select: { kind: true, tierLevel: true, ibPlanId: true, period: true, affiliateId: true, eventId: true },
    });
    // An offer's payout rejected: the network keeps what the partner no longer gets (NET-4)
    if (row.kind === 'NETWORK' && row.eventId) await syncConversion(tx as Tx, row.eventId);
    if (row.kind === 'IB' && row.tierLevel === 0)
      await tx.commission.updateMany({
        where: {
          kind: 'IB',
          ibPlanId: row.ibPlanId,
          period: row.period,
          sourceAffiliateId: row.affiliateId,
          tierLevel: { gt: 0 },
          status: { in: ['PENDING', 'READY', 'IN_APPROVAL'] },
        },
        data: {
          status: 'REJECTED',
          reason: `partner's IB day rejected: ${reason}`.slice(0, 500),
          approvedBy: by,
        },
      });
    return true;
  };
  return '$transaction' in db ? (db as PrismaClient).$transaction((tx) => run(tx)) : run(db);
}

/**
 * Period end for one affiliate (COM-12). If the ledger balance is negative and the affiliate's
 * plan does not carry negative, an ADJUSTMENT brings it back to zero. Called by the payment cycle.
 */
export async function settleNegativeBalance(
  prisma: PrismaClient,
  affiliateId: string,
  opts: { now?: Date; by?: string | null } = {},
): Promise<{ balanceCents: number; writtenOffCents: number; carryNegative: boolean }> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${affiliateId} FOR NO KEY UPDATE`;
    return writeOffNegative(tx, affiliateId, now, opts.by ?? null);
  });
}

/** settleNegativeBalance inside a transaction that already locked the affiliate. */
export async function writeOffNegative(
  tx: Tx,
  affiliateId: string,
  now: Date,
  by: string | null,
  paymentId: string | null = null,
): Promise<{ balanceCents: number; writtenOffCents: number; carryNegative: boolean }> {
  const affiliate = await tx.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { brandId: true, partnerGroupId: true, country: true },
  });
  const sum = await tx.ledgerEntry.aggregate({ where: { affiliateId }, _sum: { amountBaseCents: true } });
  const balanceCents = sum._sum.amountBaseCents ?? 0;
  const plan = await resolvePlan(tx, affiliate.brandId, {
    campaignId: null,
    affiliateId,
    partnerGroupId: affiliate.partnerGroupId,
    country: affiliate.country,
    at: now,
    acquiredAt: now,
  });
  const carryNegative = plan?.plan.carryNegative ?? false;
  const writtenOffCents = negativeWriteOff(balanceCents, carryNegative);
  if (writtenOffCents > 0) {
    await tx.ledgerEntry.create({
      data: {
        brandId: affiliate.brandId,
        affiliateId,
        type: 'ADJUSTMENT',
        amountBaseCents: writtenOffCents,
        createdById: by,
        paymentId,
        note: 'Negative balance written off at period end (the plan does not carry negative)',
        createdAt: now,
      },
    });
  }
  return { balanceCents, writtenOffCents, carryNegative };
}
