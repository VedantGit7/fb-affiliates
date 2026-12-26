/**
 * Telling the partner a payment was sent, put on hold or could not be delivered: the payment
 * webhook to Funded Beyond's systems (API-4) and the email (with its in-app notification). Used
 * by the web app when staff act and by the worker when a payout provider answers (FIN-9).
 */

import type { PrismaClient } from '@fb/db';
import { queueEmail } from '@fb/mail';
import { logger } from '@fb/telemetry/log';
import { queuePaymentWebhook } from './webhooks';

const log = logger('notify');

export type PaymentNoticeKind = 'payment_sent' | 'payment_on_hold' | 'payment_failed';

/** Hold reasons written by the engine are for staff; partners get a plain sentence. */
export function paymentHoldText(reason: string | null): string | null {
  if (!reason) return null;
  if (/^payee lock/i.test(reason))
    return 'The holder name on your payout method is not the name on your verified ID. Add a payout method in your own name to be paid.';
  if (/not confirmed/i.test(reason))
    return 'Please confirm your new payout method from the email we sent you. The payment goes ahead once you do.';
  return /payout account|held until|new account/i.test(reason)
    ? 'Your payout method was added recently, so payments to it are held for your security.'
    : null;
}

/** Queues the webhook and the email; returns the email's id (null when none is due). */
export async function queuePaymentNotice(
  prisma: PrismaClient,
  paymentId: string,
  kind: PaymentNoticeKind,
  extra: { reason?: string | null } = {},
): Promise<string | null> {
  const p = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      status: true,
      updatedAt: true,
      amountBaseCents: true,
      amountPayoutCents: true,
      payoutCurrency: true,
      accountPreview: true,
      reference: true,
      holdReason: true,
      paidAt: true,
      affiliateId: true,
      affiliate: { select: { userId: true, user: { select: { email: true } } } },
    },
  });
  if (!p) return null;
  const expected = { payment_sent: 'PAID', payment_on_hold: 'ON_HOLD', payment_failed: 'FAILED' }[kind];
  if (p.status !== expected) return null;
  await queuePaymentWebhook(
    prisma,
    p.id,
    ({ payment_sent: 'sent', payment_on_hold: 'on_hold', payment_failed: 'failed' } as const)[kind],
  ).catch((e) => log.error('payment webhook could not be queued', e));
  return queueEmail(prisma, {
    kind,
    to: p.affiliate.user.email,
    userId: p.affiliate.userId,
    affiliateId: p.affiliateId,
    data: {
      amountCents: p.amountPayoutCents ?? p.amountBaseCents ?? 0,
      currency: p.payoutCurrency ?? 'USD',
      method: p.accountPreview,
      reference: p.reference,
      paidAt: p.paidAt?.toISOString() ?? null,
      reason: extra.reason ?? (kind === 'payment_on_hold' ? paymentHoldText(p.holdReason) : null),
    },
    // One email per change: a payment held twice gets two emails
    dedupeKey: `${kind}:${p.id}:${p.updatedAt.getTime()}`,
  });
}

/** After a payment or one of its parts is paid or failed: the notice for how it settled. */
export async function queueSettledNotice(prisma: PrismaClient, paymentId: string): Promise<string | null> {
  const p = await prisma.payment.findUnique({ where: { id: paymentId }, select: { status: true } });
  if (p?.status === 'PAID') return queuePaymentNotice(prisma, paymentId, 'payment_sent');
  if (p?.status === 'FAILED') return queuePaymentNotice(prisma, paymentId, 'payment_failed');
  return null;
}
