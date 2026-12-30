/**
 * Deciding a held sale (SPEC FRD-3, DRM-1). Approving it lets it earn: the commission engine runs
 * as if it had just been processed (refunds that came in meanwhile are applied too), and its
 * postbacks and partner emails are queued. Rejecting it means it never earns; the partner is told
 * why (`partnerNote`, or a default), and a sale the fraud rules held counts against the partner's
 * risk (one a customer quality rule held does not). Either way the partner's risk is worked out
 * again.
 *
 * settleQualityHolds (the worker) ends the wait of sales held by customer quality rules once their
 * window is over: a sale that passes every check is released (approved); one that fails goes to
 * the review queue, or is rejected when the failing rule says so. Staff and the partner hear of
 * it.
 */
import type { Prisma, PrismaClient, ReviewStatus } from '@fb/db';
import {
  applyEvent,
  QUALITY_FAILED,
  QUALITY_HELD_FOR,
  QUALITY_WINDOW,
  qualityPartnerText,
  qualityResult,
  readQualitySnapshot,
  refreshPartnerRisk,
} from '@fb/engine';
import type { Translate } from '@fb/i18n';
import { createNotification, notifyStaff, queueEmail, queueEventEmails, translateFor } from '@fb/mail';
import { queuePostbacks } from './postbacks';

type Tx = Prisma.TransactionClient;

export class ReviewError extends Error {
  constructor(
    readonly code: 'not_found' | 'decided',
    message: string,
  ) {
    super(message);
  }
}

export interface ReviewDecision {
  reviewId: string;
  eventId: string;
  affiliateId: string | null;
  status: Exclude<ReviewStatus, 'PENDING'>;
  /** Commissions made by approving (the partner's and their masters' overrides) */
  commissions: number;
}

/** What the partner is told about a rejected sale when staff give no reason for them */
export const DEFAULT_PARTNER_NOTE = 'This sale did not pass our checks, so it earns no commission.';

const isQuality = (heldFor: string) => (QUALITY_HELD_FOR as readonly string[]).includes(heldFor);

/** Why the partner is told a sale was rejected, unless staff wrote it themselves. */
function defaultPartnerNote(review: { heldFor: string; rules: unknown }): string {
  if (!isQuality(review.heldFor)) return DEFAULT_PARTNER_NOTE;
  const [rule] = readQualitySnapshot(review.rules);
  return rule ? `${qualityPartnerText(rule)} This customer did not meet that.` : DEFAULT_PARTNER_NOTE;
}

const saleWord = (type: string) => (type === 'RESET' ? 'reset' : 'sale');

async function tellPartner(
  tx: Tx,
  affiliateId: string,
  input: {
    kind: string;
    title: (tr: Translate) => string;
    body: string;
    eventId: string;
    now: Date;
    /** The email that goes too, when the partner keeps it on (6.69; their email choices) */
    email: { kind: 'sale_in_review' | 'sale_rejected'; trader: string | null; type: string };
  },
) {
  const a = await tx.affiliate.findUnique({
    where: { id: affiliateId },
    select: { userId: true, brandId: true, status: true, user: { select: { email: true } } },
  });
  if (!a) return;
  if (a.status === 'ACTIVE')
    await queueEmail(tx, {
      kind: input.email.kind,
      to: a.user.email,
      userId: a.userId,
      affiliateId,
      brandId: a.brandId,
      data: {
        trader: input.email.trader,
        type: input.email.type,
        reason: input.body,
        at: input.now.toISOString(),
      },
      dedupeKey: `${input.email.kind}:${input.eventId}`,
      now: input.now,
    });
  const tr = await translateFor(tx, a.userId);
  await createNotification(tx, {
    userId: a.userId,
    brandId: a.brandId,
    category: 'sale_reviews',
    kind: input.kind,
    title: input.title(tr),
    body: tr(input.body),
    url: '/affiliate/traders#held-sales',
    dedupeKey: `${input.kind}:${input.eventId}`,
    now: input.now,
  });
}

async function decideLocked(
  tx: Tx,
  reviewId: string,
  decision: 'APPROVED' | 'REJECTED',
  opts: { by?: string | null; note?: string | null; partnerNote?: string | null; now: Date },
): Promise<ReviewDecision> {
  const { now } = opts;
  const [row] = await tx.$queryRaw<{ event_id: string }[]>`
    SELECT event_id FROM fraud_reviews WHERE id = ${reviewId} FOR NO KEY UPDATE`;
  if (!row) throw new ReviewError('not_found', 'review not found');
  await tx.$queryRaw`SELECT id FROM events WHERE id = ${row.event_id} FOR NO KEY UPDATE`;
  const review = await tx.fraudReview.findUniqueOrThrow({ where: { id: reviewId } });
  if (review.status !== 'PENDING')
    throw new ReviewError('decided', `this sale was already ${review.status.toLowerCase()}`);
  const ev = await tx.platformEvent.findUniqueOrThrow({
    where: { id: review.eventId },
    select: { affiliateId: true, type: true, traderExternalId: true },
  });
  const partnerNote =
    decision === 'REJECTED' ? opts.partnerNote?.trim().slice(0, 500) || defaultPartnerNote(review) : null;
  await tx.fraudReview.update({
    where: { id: reviewId },
    data: {
      status: decision,
      note: opts.note?.trim().slice(0, 1000) || null,
      partnerNote,
      decidedById: opts.by ?? null,
      decidedAt: now,
      // The trader may have been moved to another partner while the sale waited
      ...(ev.affiliateId && { affiliateId: ev.affiliateId }),
    },
  });
  await tx.platformEvent.update({ where: { id: review.eventId }, data: { reviewStatus: decision } });
  let commissions = 0;
  if (decision === 'APPROVED') {
    const applied = await applyEvent(tx, review.eventId, { now });
    commissions = applied.created.length + applied.overrides.length;
    await queuePostbacks(tx, [review.eventId], { now });
    await queueEventEmails(tx, [review.eventId], { now });
  } else if (ev.affiliateId && partnerNote) {
    const trader = ev.traderExternalId;
    await tellPartner(tx, ev.affiliateId, {
      kind: 'partner.sale_rejected',
      title: (tr) =>
        ev.type === 'RESET'
          ? trader
            ? tr('A reset of trader {trader} was rejected', { trader })
            : tr('A reset was rejected')
          : trader
            ? tr('A sale of trader {trader} was rejected', { trader })
            : tr('A sale was rejected'),
      body: partnerNote,
      eventId: review.eventId,
      now,
      email: { kind: 'sale_rejected', trader, type: ev.type },
    });
  }
  if (ev.affiliateId) await refreshPartnerRisk(tx, ev.affiliateId, { now });
  return {
    reviewId,
    eventId: review.eventId,
    affiliateId: ev.affiliateId,
    status: decision,
    commissions,
  };
}

export async function decideReview(
  prisma: PrismaClient,
  reviewId: string,
  decision: 'APPROVED' | 'REJECTED',
  opts: { by?: string | null; note?: string | null; partnerNote?: string | null; now?: Date } = {},
): Promise<ReviewDecision> {
  const now = opts.now ?? new Date();
  return prisma.$transaction((tx) => decideLocked(tx, reviewId, decision, { ...opts, now }), {
    timeout: 20_000,
  });
}

export interface QualitySettlement {
  reviewId: string;
  eventId: string;
  outcome: 'released' | 'review' | 'rejected';
}

/** Ends the wait of held sales whose quality window is over (the worker, each tick). */
export async function settleQualityHolds(
  prisma: PrismaClient,
  opts: { now?: Date; limit?: number } = {},
): Promise<QualitySettlement[]> {
  const now = opts.now ?? new Date();
  const due = await prisma.fraudReview.findMany({
    where: { heldFor: QUALITY_WINDOW, status: 'PENDING', holdUntil: { lte: now } },
    orderBy: [{ holdUntil: 'asc' }, { id: 'asc' }],
    take: opts.limit ?? 200,
    select: { id: true },
  });
  const out: QualitySettlement[] = [];
  for (const { id } of due) {
    const r = await prisma.$transaction((tx) => settleOne(tx, id, now), { timeout: 20_000 });
    if (r) out.push(r);
  }
  return out;
}

async function settleOne(tx: Tx, reviewId: string, now: Date): Promise<QualitySettlement | null> {
  const [row] = await tx.$queryRaw<{ event_id: string }[]>`
    SELECT event_id FROM fraud_reviews
    WHERE id = ${reviewId} AND status = 'PENDING' AND held_for = ${QUALITY_WINDOW} AND hold_until <= ${now}
    FOR NO KEY UPDATE SKIP LOCKED`;
  if (!row) return null;
  const results = await qualityResult(tx, reviewId);
  const reasons = results.map((r) => ({
    key: `quality:${r.rule.id}`,
    label: r.rule.name,
    points: 0,
    detail: r.detail,
    failed: r.failed,
  })) as unknown as Prisma.InputJsonArray;
  await tx.fraudReview.update({ where: { id: reviewId }, data: { reasons } });
  const failed = results.filter((r) => r.failed);
  if (!failed.length) {
    await decideLocked(tx, reviewId, 'APPROVED', {
      note: 'Passed the customer quality check',
      now,
    });
    return { reviewId, eventId: row.event_id, outcome: 'released' };
  }
  const rejecting = failed.find((r) => r.rule.action === 'REJECT');
  if (rejecting) {
    await decideLocked(tx, reviewId, 'REJECTED', {
      note: `Failed the customer quality rule “${rejecting.rule.name}”: ${rejecting.detail}`,
      partnerNote: `${qualityPartnerText(rejecting.rule)} This customer did not meet that.`,
      now,
    });
    return { reviewId, eventId: row.event_id, outcome: 'rejected' };
  }
  // To the review queue: staff decide, the partner is told it waits and why
  await tx.fraudReview.update({ where: { id: reviewId }, data: { heldFor: QUALITY_FAILED } });
  const ev = await tx.platformEvent.findUniqueOrThrow({
    where: { id: row.event_id },
    select: { affiliateId: true, type: true, traderExternalId: true },
  });
  if (ev.affiliateId) {
    const trader = ev.traderExternalId;
    await notifyStaff(tx, {
      permission: 'fraud.review',
      affiliateId: ev.affiliateId,
      category: 'fraud',
      kind: 'staff.quality_hold',
      title: `A ${saleWord(ev.type)} failed a customer quality rule`,
      body: `${failed.map((f) => f.rule.name).join(', ')}${trader ? ` · Trader ${trader}` : ''}`,
      url: '/admin/fraud?held=quality',
      dedupeKey: `quality_hold:${row.event_id}`,
      now,
    });
    await tellPartner(tx, ev.affiliateId, {
      kind: 'partner.sale_in_review',
      title: (tr) =>
        ev.type === 'RESET'
          ? trader
            ? tr('A reset of trader {trader} is in review', { trader })
            : tr('A reset is in review')
          : trader
            ? tr('A sale of trader {trader} is in review', { trader })
            : tr('A sale is in review'),
      body: `${qualityPartnerText((failed[0] as (typeof failed)[number]).rule)} We are checking this customer before the sale counts.`,
      eventId: row.event_id,
      now,
      email: { kind: 'sale_in_review', trader, type: ev.type },
    });
  }
  return { reviewId, eventId: row.event_id, outcome: 'review' };
}
