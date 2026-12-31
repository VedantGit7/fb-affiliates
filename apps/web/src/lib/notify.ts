/**
 * What the app tells people when something happens:
 * - system emails (SPEC COMM-1): queued in the outbox, then sent at once; if sending fails the
 *   connector worker retries. Queuing one also makes the partner's in-app notification.
 * - notifications to staff who should act (COMM-3): applications, documents, payment requests
 * - webhooks to Funded Beyond's own systems (API-4), sent by the worker
 * Emails from processed events (commissions, new traders) and failing postbacks are queued by
 * @fb/ingest instead.
 */

import type { IdentityRefresh } from '@fb/engine';
import {
  type PaymentNoticeKind,
  queueIdentityNotices,
  queuePartnerWebhook,
  queuePaymentNotice,
} from '@fb/ingest';
import {
  createNotification,
  deliverEmail,
  notifyStaff,
  queueEmail,
  queueStaffAlert,
  staffToNotify,
  translateFor,
} from '@fb/mail';
import type { PartnerStatus } from '@fb/shared/partners';
import { logger } from '@fb/telemetry/log';
import type { StatusChangeResult } from './partners';
import { prisma } from './prisma';

const log = logger('notify');

export async function notify(input: Parameters<typeof queueEmail>[1]): Promise<void> {
  try {
    const id = await queueEmail(prisma, input);
    await deliverEmail(prisma, id);
  } catch (e) {
    log.error(`${input.kind} could not be queued`, e);
  }
}

/** Tells the partner about a status change (approved, rejected, suspended, reactivated, closed). */
export async function notifyStatusChange(result: StatusChangeResult, to: PartnerStatus): Promise<void> {
  if (!result.ok) return;
  if (result.from && result.from !== to)
    await queuePartnerWebhook(prisma, result.affiliateId, to, result.from).catch((e) =>
      log.error('partner webhook could not be queued', e),
    );
  if (!result.email) return;
  const kind =
    to === 'ACTIVE'
      ? result.approved
        ? 'partner_approved'
        : result.from === 'SUSPENDED'
          ? 'partner_reactivated'
          : null
      : to === 'REJECTED'
        ? 'partner_rejected'
        : to === 'SUSPENDED'
          ? 'partner_suspended'
          : to === 'TERMINATED'
            ? 'partner_terminated'
            : null;
  if (!kind) return;
  const a = await prisma.affiliate.findUnique({
    where: { id: result.affiliateId },
    select: { userId: true, referralCode: true },
  });
  await notify({
    kind,
    to: result.email,
    userId: a?.userId,
    affiliateId: result.affiliateId,
    data: {
      name: result.name ?? '',
      referralCode: kind === 'partner_approved' ? a?.referralCode : undefined,
    },
  });
}

/** Tells the partner a payment was sent, put on hold or could not be delivered. */
export async function notifyPayment(
  paymentId: string,
  kind: PaymentNoticeKind,
  extra: { reason?: string | null } = {},
): Promise<void> {
  try {
    const id = await queuePaymentNotice(prisma, paymentId, kind, extra);
    if (id) await deliverEmail(prisma, id);
  } catch (e) {
    log.error(`${kind} could not be queued`, e);
  }
}

/** After a payment or one of its parts is marked paid or failed: the email for how it settled. */
export async function notifySettled(paymentId: string): Promise<void> {
  const p = await prisma.payment.findUnique({ where: { id: paymentId }, select: { status: true } });
  if (p?.status === 'PAID') await notifyPayment(paymentId, 'payment_sent');
  else if (p?.status === 'FAILED') await notifyPayment(paymentId, 'payment_failed');
}

// ─── Staff who should act (COMM-3) ───────────────────────────────────

export async function tellStaffOf(input: Parameters<typeof notifyStaff>[1]): Promise<void> {
  await tellStaff(input);
}

async function tellStaff(input: Parameters<typeof notifyStaff>[1]): Promise<void> {
  try {
    await notifyStaff(prisma, input);
  } catch (e) {
    log.error(`${input.kind} could not be made`, e);
  }
}

const money = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** A partner applied: staff who approve partners hear about it, and webhooks get partner.applied. */
export async function notifyApplication(affiliateId: string, name: string, autoApproved: boolean) {
  await queuePartnerWebhook(prisma, affiliateId, 'PENDING', null).catch((e) =>
    log.error('partner webhook could not be queued', e),
  );
  if (autoApproved) {
    await queuePartnerWebhook(prisma, affiliateId, 'ACTIVE', 'PENDING').catch(() => {});
    return;
  }
  await tellStaff({
    permission: 'affiliates.approve',
    affiliateId,
    category: 'applications',
    kind: 'staff.application',
    title: `New partner application: ${name}`,
    url: `/admin/partners/${encodeURIComponent(affiliateId)}`,
    dedupeKey: `application:${affiliateId}`,
  });
  await tellMaster(affiliateId);
}

/**
 * Someone applied under a partner (through their sub or invite link): when the program lets
 * partners decide on their sub-affiliates, the partner gets an email and a notification.
 */
async function tellMaster(affiliateId: string): Promise<void> {
  try {
    const sub = await prisma.affiliate.findUnique({
      where: { id: affiliateId },
      select: {
        createdAt: true,
        status: true,
        brand: { select: { subApprovalByMaster: true } },
        user: { select: { name: true } },
        master: {
          select: { id: true, status: true, userId: true, user: { select: { email: true, name: true } } },
        },
      },
    });
    const m = sub?.master;
    if (!sub || !m || sub.status !== 'PENDING' || m.status !== 'ACTIVE' || !sub.brand.subApprovalByMaster)
      return;
    await notify({
      kind: 'sub_application',
      to: m.user.email,
      userId: m.userId,
      affiliateId: m.id,
      data: { name: m.user.name, subName: sub.user.name, appliedAt: sub.createdAt.toISOString() },
    });
  } catch (e) {
    log.error('sub application notice could not be made', e);
  }
}

/**
 * Staff added someone as a sub-affiliate under a partner: the master gets a notice in their
 * portal, in their own language (no email).
 */
export async function notifySubAddedByStaff(masterId: string, subName: string): Promise<void> {
  try {
    const m = await prisma.affiliate.findUnique({
      where: { id: masterId },
      select: { userId: true, brandId: true },
    });
    if (!m) return;
    const tr = await translateFor(prisma, m.userId);
    await createNotification(prisma, {
      userId: m.userId,
      brandId: m.brandId,
      category: 'account',
      kind: 'sub_added_by_staff',
      title: tr('{sub} was added as your sub-affiliate', { sub: subName }),
      body: tr('The team added them under you. You see them on your Sub-affiliates page.'),
      url: '/affiliate/subs',
    });
  } catch (e) {
    log.error('sub added notice could not be made', e);
  }
}

/** A partner approved or declined a sub-affiliate: staff who approve partners are told. */
export async function notifySubDecided(input: {
  subId: string;
  subName: string;
  masterCode: string;
  status: 'ACTIVE' | 'REJECTED';
}): Promise<void> {
  await tellStaff({
    permission: 'affiliates.approve',
    affiliateId: input.subId,
    category: 'applications',
    kind: 'staff.sub_decided',
    title:
      input.status === 'ACTIVE'
        ? `${input.masterCode} approved their sub-affiliate ${input.subName}`
        : `${input.masterCode} declined their sub-affiliate ${input.subName}`,
    url: `/admin/partners/${encodeURIComponent(input.subId)}`,
    dedupeKey: `sub-decided:${input.subId}`,
  });
}

/** A partner uploaded a compliance document to review. */
export async function notifyDocumentUploaded(affiliateId: string, documentId: string, label: string) {
  const a = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: { referralCode: true, user: { select: { name: true } } },
  });
  await tellStaff({
    permission: 'compliance.review',
    affiliateId,
    category: 'documents',
    kind: 'staff.document',
    title: `Document to review: ${label}`,
    body: a ? `${a.user.name} (${a.referralCode})` : null,
    url: '/admin/compliance',
    dedupeKey: `document:${documentId}`,
  });
}

/** A partner asked to be paid. */
export async function notifyPaymentRequest(affiliateId: string, paymentId: string) {
  const p = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: {
      amountBaseCents: true,
      commissionCents: true,
      adjustmentCents: true,
      affiliate: { select: { referralCode: true, user: { select: { name: true } } } },
    },
  });
  if (!p) return;
  const cents = p.amountBaseCents ?? p.commissionCents + p.adjustmentCents;
  await tellStaff({
    permission: 'payouts.approve',
    affiliateId,
    category: 'payment_requests',
    kind: 'staff.payment_request',
    title: `${p.affiliate.user.name} asked to be paid ${money(cents)}`,
    body: p.affiliate.referralCode,
    url: '/admin/payouts',
    dedupeKey: `payment_request:${paymentId}`,
  });
}

// ─── Plan changes waiting for a second person (COM-13) ───────────────

/**
 * A new request: everyone who may approve it hears about it, except the person who asked. A
 * decision: the person who asked hears about it.
 */
export async function notifyPlanChange(
  r: { id: string; action: string; planName: string | null; requestedById: string | null; status: string },
  by: string,
): Promise<void> {
  try {
    const what = `${r.action === 'CREATE' ? 'New plan' : 'Change to'} “${r.planName ?? 'a plan'}”`;
    if (r.status === 'PENDING') {
      await queueStaffAlert(prisma, {
        category: 'plan_changes',
        title: `${what} waits for approval`,
        url: '/admin/plans?tab=approvals',
        dedupeKey: `plan_change:${r.id}`,
      });
      for (const userId of await staffToNotify(prisma, 'plans.approve', null)) {
        if (userId === by) continue;
        await createNotification(prisma, {
          userId,
          category: 'plan_changes',
          kind: 'plan_change_requested',
          title: `${what} waits for your approval`,
          url: '/admin/plans?tab=approvals',
          dedupeKey: `plan_change:${r.id}:${userId}`,
        });
      }
    } else if (
      r.requestedById &&
      r.requestedById !== by &&
      (r.status === 'APPROVED' || r.status === 'REJECTED')
    ) {
      await createNotification(prisma, {
        userId: r.requestedById,
        category: 'plan_changes',
        kind: `plan_change_${r.status.toLowerCase()}`,
        title: `${what} was ${r.status === 'APPROVED' ? 'approved and applied' : 'rejected'}`,
        url: '/admin/plans?tab=approvals',
        dedupeKey: `plan_change:${r.id}:${r.status}`,
      });
    }
  } catch (e) {
    log.error('plan change notice could not be made', e);
  }
}

/** Tells the partner (and staff, when needed) how an identity check ended (ONB-5). */
export async function notifyIdentity(r: IdentityRefresh | null): Promise<void> {
  if (!r?.changed) return;
  try {
    const id = await queueIdentityNotices(prisma, r);
    if (id) await deliverEmail(prisma, id);
  } catch (e) {
    log.error('identity notice failed', e);
  }
}
