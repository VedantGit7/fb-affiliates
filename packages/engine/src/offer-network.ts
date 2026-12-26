/**
 * Network mode against the database (SPEC NET-2, NET-4, NET-5). Called by applyEvent inside the
 * event's transaction, for an event an advertiser reported on one of its offers:
 *
 *   applyOfferEvent   the goal the event reaches → the partner's NETWORK commission (the goal's
 *                     partner payout), the masters' overrides on it as usual (MT-2), and one
 *                     network_conversions row: what the advertiser pays, what the partner and the
 *                     masters get, and the margin. Caps, the offer's countries, a private offer
 *                     and a paused advertiser refuse the result: nothing paid, nothing charged.
 *   syncConversion    after a refund, a chargeback or a rejection: the amounts again from the
 *                     commissions as they stand now, so advertiser = partner + overrides + margin
 *                     always holds (a database check enforces it too)
 *
 * The advertiser's amount is only ever in network_conversions; the partner's commission carries
 * the partner's payout alone.
 */
import type { Prisma } from '@fb/db';
import { fraudSettings, holdDaysFor } from '@fb/shared/fraud';
import {
  capReached,
  countryAllowed,
  marginCents,
  matchGoal,
  needsAccess,
  payoutCents,
  readStatuses,
  refundedShare,
} from '@fb/shared/offers';
import { dayStart, zonedNow } from '@fb/shared/time-zone';
import { addDays } from './calc';
import { type CreatedOverride, createOverrides } from './overrides';

type Tx = Prisma.TransactionClient;
type EventRow = Awaited<ReturnType<Tx['platformEvent']['findUniqueOrThrow']>>;

export interface OfferResult {
  created: { id: string; kind: string; amountCents: number }[];
  overrides: CreatedOverride[];
  skipped: { kind: string; reason: string }[];
  conversionId: string | null;
}

const NOT_COUNTED = ['REJECTED', 'CANCELLED'] as const;

/** The goal key the advertiser sent with the event, if any */
function goalKeyOf(ev: EventRow): string | null {
  const offer = (ev.payload as { event?: { offer?: { goal?: unknown } } } | null)?.event?.offer;
  return typeof offer?.goal === 'string' && offer.goal.trim() ? offer.goal.trim() : null;
}

/** The start of the day and month `at` falls in, in the brand's time zone */
function periodStarts(at: Date, zone: string) {
  const day = zonedNow(at, zone).toISOString().slice(0, 10);
  return { day: dayStart(day, zone), month: dayStart(`${day.slice(0, 7)}-01`, zone) };
}

/** Results counted against caps today and this month, and what they cost this month (approved only) */
export async function capUse(tx: Tx, where: Prisma.NetworkConversionWhereInput, at: Date, zone: string) {
  const { day, month } = periodStarts(at, zone);
  const approved = { ...where, status: 'APPROVED' as const };
  const [today, monthRows] = await Promise.all([
    tx.networkConversion.count({ where: { ...approved, occurredAt: { gte: day } } }),
    tx.networkConversion.aggregate({
      where: { ...approved, occurredAt: { gte: month } },
      _count: { _all: true },
      _sum: { advertiserCents: true, advertiserReversedCents: true },
    }),
  ]);
  return {
    today,
    month: monthRows._count._all,
    monthAdvertiserCents:
      (monthRows._sum.advertiserCents ?? 0) - (monthRows._sum.advertiserReversedCents ?? 0),
  };
}

/**
 * What a held result of an offer would pay the partner if approved (the review queue shows it):
 * the goal it reaches, without caps, which are checked when it is approved. null when no goal.
 */
export async function previewOfferPayout(tx: Tx, ev: EventRow): Promise<number | null> {
  if (!ev.offerId) return null;
  const offer = await tx.offer.findUnique({ where: { id: ev.offerId }, include: { goals: true } });
  if (!offer) return null;
  const reached = new Set(
    (
      await tx.networkConversion.findMany({
        where: { offerId: offer.id, status: 'APPROVED', event: { traderId: ev.traderId ?? '-' } },
        select: { goalId: true },
      })
    ).map((c) => c.goalId),
  );
  const { goal } = matchGoal(
    offer.goals.map((g) => ({ ...g, eventType: g.eventType as string })),
    { type: ev.type, goalKey: goalKeyOf(ev) },
    reached,
  );
  return goal ? payoutCents(goal.partnerType, Number(goal.partnerValue), ev.netBaseCents) : null;
}

export async function applyOfferEvent(tx: Tx, ev: EventRow, now: Date): Promise<OfferResult> {
  const out: OfferResult = { created: [], overrides: [], skipped: [], conversionId: null };
  if (!ev.offerId || !ev.affiliateId) return out;
  const done = await tx.networkConversion.findUnique({ where: { eventId: ev.id }, select: { id: true } });
  if (done) return { ...out, conversionId: done.id }; // processed before: nothing changes

  // One result at a time per offer and advertiser, so two results never both take the last cap
  await tx.$queryRaw`SELECT id FROM offers WHERE id = ${ev.offerId} FOR NO KEY UPDATE`;
  const offer = await tx.offer.findUniqueOrThrow({
    where: { id: ev.offerId },
    include: { goals: true, advertiser: true },
  });
  await tx.$queryRaw`SELECT id FROM advertisers WHERE id = ${offer.advertiserId} FOR NO KEY UPDATE`;
  const [brand, settings, affiliate, trader] = await Promise.all([
    tx.brand.findUniqueOrThrow({
      where: { id: ev.brandId },
      select: { commissionHoldDays: true, fraudSettings: true, timeZone: true },
    }),
    tx.networkSettings.findUnique({ where: { brandId: ev.brandId }, select: { advertiserStatuses: true } }),
    tx.affiliate.findUniqueOrThrow({
      where: { id: ev.affiliateId },
      select: { id: true, userId: true, riskLevel: true, trustLevel: true },
    }),
    ev.traderId
      ? tx.trader.findUnique({ where: { id: ev.traderId }, select: { country: true } })
      : Promise.resolve(null),
  ]);

  const reached = new Set(
    (
      await tx.networkConversion.findMany({
        where: { offerId: offer.id, status: 'APPROVED', event: { traderId: ev.traderId ?? '-' } },
        select: { goalId: true },
      })
    ).map((c) => c.goalId),
  );
  const match = matchGoal(
    offer.goals.map((g) => ({ ...g, eventType: g.eventType as string })),
    { type: ev.type, goalKey: goalKeyOf(ev) },
    reached,
  );
  if (!match.goal) {
    out.skipped.push({ kind: 'NETWORK', reason: match.reason });
    return out;
  }
  const goal = match.goal;
  const advertiserCents = payoutCents(goal.advertiserType, Number(goal.advertiserValue), ev.netBaseCents);
  const partnerCents = payoutCents(goal.partnerType, Number(goal.partnerValue), ev.netBaseCents);
  const base = {
    brandId: ev.brandId,
    eventId: ev.id,
    offerId: offer.id,
    goalId: goal.id,
    advertiserId: offer.advertiserId,
    affiliateId: affiliate.id,
    occurredAt: ev.occurredAt,
  };

  // ── Refused: nothing paid, nothing charged, and staff see why ──
  const statuses = readStatuses(settings?.advertiserStatuses);
  const status = statuses.find((s) => s.key === offer.advertiser.status);
  const access = needsAccess(offer)
    ? await tx.offerAccess.findUnique({
        where: { offerId_affiliateId: { offerId: offer.id, affiliateId: affiliate.id } },
        select: { id: true },
      })
    : { id: 'public' };
  let refused: string | null = null;
  if (offer.status !== 'ACTIVE') refused = `the offer is ${offer.status.toLowerCase()}`;
  else if (!status?.active) refused = `the advertiser is ${status?.label ?? offer.advertiser.status}`;
  else if (!access) refused = 'the partner is not let into this offer';
  else if (!countryAllowed(offer.countries, trader?.country))
    refused = `the offer does not take ${trader?.country ?? 'traders of unknown country'}`;
  else {
    const offerCap = capReached(
      offer,
      await capUse(tx, { offerId: offer.id }, ev.occurredAt, brand.timeZone),
      advertiserCents,
    );
    const advertiserCap = offerCap
      ? null
      : capReached(
          offer.advertiser,
          await capUse(tx, { advertiserId: offer.advertiserId }, ev.occurredAt, brand.timeZone),
          advertiserCents,
        );
    if (offerCap) refused = `over the offer’s ${offerCap.replace(/^the /, '')}`;
    else if (advertiserCap) refused = `over the advertiser’s ${advertiserCap.replace(/^the /, '')}`;
  }
  if (refused) {
    const row = await tx.networkConversion.create({
      data: {
        ...base,
        status: refused.startsWith('over ') ? 'OVER_CAP' : 'REFUSED',
        note: refused,
        advertiserCents: 0,
        partnerCents: 0,
        marginCents: 0,
      },
      select: { id: true },
    });
    out.skipped.push({ kind: 'NETWORK', reason: refused });
    return { ...out, conversionId: row.id };
  }

  // ── The partner's payout, held like any commission (FRD-4) ──
  if (partnerCents > 0) {
    const holdDays = holdDaysFor(
      offer.holdDays ?? brand.commissionHoldDays,
      affiliate,
      fraudSettings(brand.fraudSettings),
    );
    const maturesAt = addDays(ev.occurredAt, holdDays);
    const row = await tx.commission.create({
      data: {
        brandId: ev.brandId,
        affiliateId: affiliate.id,
        userId: affiliate.userId,
        eventId: ev.id,
        traderId: ev.traderId,
        tierLevel: 0,
        kind: 'NETWORK',
        amountCents: partnerCents,
        baseCents: ev.netBaseCents ?? 0,
        rate: goal.partnerType === 'PERCENT' ? Number(goal.partnerValue) / 100 : 0,
        maturesAt,
        status: maturesAt <= now ? 'READY' : 'PENDING',
        // What the partner sees: the offer, the goal and their own payout, never the advertiser's
        calc: {
          offerId: offer.id,
          offer: offer.name,
          goal: goal.name,
          goalKey: goal.key,
          payout: goal.partnerType === 'PERCENT' ? `${goal.partnerValue}%` : String(goal.partnerValue),
          holdDays,
        },
      },
      select: { id: true },
    });
    out.created.push({ id: row.id, kind: 'NETWORK', amountCents: partnerCents });
    out.overrides = await createOverrides(tx, [row.id]);
  }
  const overrideCents = out.overrides.reduce((s, o) => s + o.amountCents, 0);
  const money = {
    advertiserCents,
    advertiserReversedCents: 0,
    partnerCents,
    partnerReversedCents: 0,
    overrideCents,
    overrideReversedCents: 0,
  };
  const row = await tx.networkConversion.create({
    data: { ...base, ...money, status: 'APPROVED', marginCents: marginCents(money) },
    select: { id: true },
  });
  return { ...out, conversionId: row.id };
}

/**
 * The conversion's amounts from the commissions as they stand (refunds take back their share,
 * a rejected commission is taken back whole) and the advertiser's amount by the refunded share.
 */
export async function syncConversion(tx: Tx, eventId: string): Promise<void> {
  const conv = await tx.networkConversion.findUnique({ where: { eventId } });
  if (!conv || conv.status === 'OVER_CAP' || conv.status === 'REFUSED') return;
  const [commissions, sale] = await Promise.all([
    tx.commission.findMany({
      where: { eventId, kind: 'NETWORK' },
      select: { tierLevel: true, amountCents: true, reversedCents: true, status: true },
    }),
    tx.platformEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: {
        brandId: true,
        source: true,
        traderId: true,
        externalId: true,
        orderId: true,
        netBaseCents: true,
      },
    }),
  ]);
  const taken = (c: (typeof commissions)[number]) =>
    (NOT_COUNTED as readonly string[]).includes(c.status) || c.status === 'REVERSED'
      ? c.amountCents
      : Math.min(c.amountCents, c.reversedCents);
  const partner = commissions.filter((c) => c.tierLevel === 0);
  const masters = commissions.filter((c) => c.tierLevel > 0);
  const sum = (l: typeof commissions, f: (c: (typeof commissions)[number]) => number) =>
    l.reduce((s, c) => s + f(c), 0);

  const keys = [sale.externalId, ...(sale.orderId ? [sale.orderId] : [])];
  const refunds = await tx.platformEvent.findMany({
    where: {
      brandId: sale.brandId,
      source: sale.source,
      type: { in: ['REFUND', 'CHARGEBACK'] },
      orderId: { in: keys },
      status: { in: ['PROCESSED', 'UNATTRIBUTED'] },
      netBaseCents: { not: null },
    },
    select: { netBaseCents: true },
  });
  const refundedNet = refunds.reduce((s, r) => s + (r.netBaseCents ?? 0), 0);
  const money = {
    advertiserCents: conv.advertiserCents,
    advertiserReversedCents: refunds.length
      ? refundedShare(conv.advertiserCents, refundedNet, sale.netBaseCents)
      : 0,
    // A booked amount never shrinks: what is taken back is counted as reversed
    partnerCents: Math.max(
      conv.partnerCents,
      sum(partner, (c) => c.amountCents),
    ),
    partnerReversedCents: 0,
    overrideCents: Math.max(
      conv.overrideCents,
      sum(masters, (c) => c.amountCents),
    ),
    overrideReversedCents: 0,
  };
  money.partnerReversedCents = Math.min(money.partnerCents, sum(partner, taken));
  money.overrideReversedCents = Math.min(money.overrideCents, sum(masters, taken));
  const full =
    money.advertiserReversedCents === money.advertiserCents &&
    money.partnerReversedCents === money.partnerCents &&
    money.overrideReversedCents === money.overrideCents &&
    refunds.length > 0;
  await tx.networkConversion.update({
    where: { id: conv.id },
    data: { ...money, marginCents: marginCents(money), status: full ? 'REVERSED' : 'APPROVED' },
  });
}
