/**
 * Partner emails from processed platform events (COMM-1): a new trader, a commission earned, a
 * commission reversed. Called by @fb/ingest in the event's transaction, after the commissions are
 * made; the worker sends them. Each thing is emailed once (dedupe keys), and events that happened
 * more than EVENT_EMAIL_MAX_AGE_DAYS ago (a history import) send nothing.
 */
import type { Prisma } from '@fb/db';
import { queueEmail } from './outbox';

export const EVENT_EMAIL_MAX_AGE_DAYS = 7;

export async function queueEventEmails(
  tx: Prisma.TransactionClient,
  eventIds: string[],
  opts: { now?: Date } = {},
): Promise<number> {
  if (!eventIds.length) return 0;
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - EVENT_EMAIL_MAX_AGE_DAYS * 86_400_000);
  const recipient = { select: { userId: true, status: true, user: { select: { email: true } } } } as const;
  let queued = 0;

  // A trader signed up through the partner's link
  const signups = await tx.platformEvent.findMany({
    where: {
      id: { in: eventIds },
      type: 'SIGNUP',
      status: 'PROCESSED',
      affiliateId: { not: null },
      occurredAt: { gte: since },
    },
    select: {
      occurredAt: true,
      affiliateId: true,
      affiliate: recipient,
      trader: {
        select: {
          id: true,
          click: { select: { affiliateId: true, s1: true, campaign: { select: { key: true } } } },
        },
      },
    },
  });
  for (const e of signups) {
    if (!e.trader || !e.affiliateId || e.affiliate?.status !== 'ACTIVE') continue;
    const click = e.trader.click?.affiliateId === e.affiliateId ? e.trader.click : null;
    const id = await queueEmail(tx, {
      kind: 'new_trader',
      to: e.affiliate.user.email,
      userId: e.affiliate.userId,
      affiliateId: e.affiliateId,
      data: {
        campaign: click?.campaign?.key ?? null,
        s1: click?.s1 ?? null,
        signedUpAt: e.occurredAt.toISOString(),
      },
      dedupeKey: `new_trader:${e.trader.id}:${e.affiliateId}`,
      now,
    });
    if (id) queued++;
  }

  // Commissions earned on these events
  const commissions = await tx.commission.findMany({
    where: {
      eventId: { in: eventIds },
      // The partner's own commissions; overrides on subs show in the portal instead of an email each
      tierLevel: 0,
      amountCents: { gt: 0 },
      status: { notIn: ['REJECTED', 'CANCELLED'] },
      event: { occurredAt: { gte: since } },
    },
    select: {
      id: true,
      amountCents: true,
      maturesAt: true,
      affiliateId: true,
      affiliate: recipient,
      event: { select: { occurredAt: true, netBaseCents: true, product: { select: { name: true } } } },
    },
  });
  for (const c of commissions) {
    if (c.affiliate.status !== 'ACTIVE') continue;
    const id = await queueEmail(tx, {
      kind: 'new_commission',
      to: c.affiliate.user.email,
      userId: c.affiliate.userId,
      affiliateId: c.affiliateId,
      data: {
        amountCents: c.amountCents,
        currency: 'USD',
        product: c.event?.product?.name ?? null,
        saleCents: c.event?.netBaseCents ?? null,
        holdUntil: c.maturesAt?.toISOString() ?? null,
        at: c.event?.occurredAt.toISOString() ?? now.toISOString(),
      },
      dedupeKey: `commission:${c.id}`,
      now,
    });
    if (id) queued++;
  }

  // Commissions taken back by refunds or chargebacks among these events
  const reversals = await tx.commissionReversal.findMany({
    where: {
      eventId: { in: eventIds },
      amountCents: { gt: 0 },
      event: { occurredAt: { gte: since } },
      commission: { tierLevel: 0 },
    },
    select: {
      id: true,
      amountCents: true,
      event: { select: { type: true, occurredAt: true } },
      commission: { select: { affiliateId: true, affiliate: recipient } },
    },
  });
  for (const x of reversals) {
    const a = x.commission.affiliate;
    if (a.status !== 'ACTIVE') continue;
    const id = await queueEmail(tx, {
      kind: 'commission_reversed',
      to: a.user.email,
      userId: a.userId,
      affiliateId: x.commission.affiliateId,
      data: {
        amountCents: x.amountCents,
        currency: 'USD',
        reason: x.event.type,
        at: x.event.occurredAt.toISOString(),
      },
      dedupeKey: `reversal:${x.id}`,
      now,
    });
    if (id) queued++;
  }
  return queued;
}
