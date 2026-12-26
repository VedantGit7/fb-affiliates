/**
 * Paying payment parts straight from the system (SPEC FIN-9). A payout method can be linked to a
 * payout provider account (PayPal, Wise, NOWPayments: @fb/payouts). Staff send an approved
 * payment's parts through it; each part becomes a PayoutTransfer that the provider pays, and the
 * provider's answer settles the part (markPaid or markFailed), as staff would by hand. Methods
 * with no provider keep CSV export and mark paid (FIN-5).
 *
 * Sending is safe to repeat: the transfer's id is the provider's idempotency key. A provider that
 * keeps no key (NOWPayments) is never sent the same transfer twice: if its answer was lost, the
 * transfer waits for staff to check the provider and settle the part by hand.
 *
 * Live payouts need PAYOUTS_ALLOW_LIVE=true on the server, so a copy of the database on a test
 * machine can never pay anyone.
 */

import type { PayoutProviderAccount, PayoutTransfer, PrismaClient } from '@fb/db';
import {
  type PayoutProviderDefinition,
  type PayoutRequest,
  type ProviderContext,
  ProviderError,
  payoutProvider,
  providerPays,
  type TransferResult,
} from '@fb/payouts';
import { decryptJson } from '@fb/shared/secret-box';
import { logger } from '@fb/telemetry/log';
import { accountDetails } from './payee';
import { markFailed, markPaid, PaymentError, SENDING } from './payments';

const log = logger('payouts');

export const providerCredentialsContext = (id: string) => `payout_provider:${id}`;

/** How long a request to a provider may take before another worker may pick the transfer up */
const LEASE_MS = 10 * 60_000;
/** A transfer that keeps failing to send waits for staff after this many tries */
const MAX_ATTEMPTS = 8;
/** providerStatus of a transfer whose send answer was lost (provider without idempotency) */
export const UNKNOWN = 'unknown';

export function liveAllowed(): boolean {
  return process.env.PAYOUTS_ALLOW_LIVE === 'true';
}

function checkAfterMs(): number {
  const s = Number(process.env.PAYOUT_CHECK_SECONDS ?? 300);
  return (Number.isFinite(s) && s >= 5 ? s : 300) * 1000;
}

const backoffMs = (attempts: number) => Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000;

export function providerContext(
  account: Pick<PayoutProviderAccount, 'id' | 'environment' | 'baseUrl' | 'credentialsEncrypted'>,
  opts: { fetch?: typeof fetch; now?: () => Date } = {},
): ProviderContext {
  return {
    environment: account.environment,
    baseUrl: account.baseUrl,
    credentials: account.credentialsEncrypted
      ? decryptJson<Record<string, string>>(
          account.credentialsEncrypted,
          providerCredentialsContext(account.id),
        )
      : {},
    fetch: opts.fetch,
    now: opts.now,
  };
}

export type RouteResult =
  | { ok: true; account: PayoutProviderAccount; def: PayoutProviderDefinition }
  | { ok: false; reason: string };

/** The provider that pays this method in this currency, if any. */
export async function payoutRoute(
  db: Pick<PrismaClient, 'payoutMethodSetting'>,
  brandId: string,
  methodKey: string,
  currency: string,
): Promise<RouteResult> {
  const m = await db.payoutMethodSetting.findUnique({
    where: { brandId_methodKey: { brandId, methodKey } },
    include: { provider: true },
  });
  const account = m?.provider;
  if (!account) return { ok: false, reason: 'no payout provider for this method' };
  const def = payoutProvider(account.provider);
  if (!def) return { ok: false, reason: `unknown provider ${account.provider}` };
  if (account.status !== 'ACTIVE') return { ok: false, reason: `${account.name} is not active` };
  if (!providerPays(def, methodKey, currency))
    return { ok: false, reason: `${def.label} does not pay this method in ${currency}` };
  return { ok: true, account, def };
}

export interface QueueResult {
  queued: { transferId: string; partId: string }[];
  skipped: { partId: string; reason: string }[];
}

/**
 * Queues an approved payment's parts still to send (or one part) for their providers. Parts
 * whose method has no provider are skipped (or refused, when one part is asked for).
 */
export async function queueTransfers(
  prisma: PrismaClient,
  paymentId: string,
  opts: { by?: string | null; partId?: string; now?: Date } = {},
): Promise<QueueResult> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const first = await tx.payment.findUnique({ where: { id: paymentId }, select: { affiliateId: true } });
    if (!first) throw new PaymentError('not_found', 'payment not found');
    await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${first.affiliateId} FOR NO KEY UPDATE`;
    const p = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    if (p.status !== 'APPROVED')
      throw new PaymentError('conflict', `cannot send a payment that is ${p.status.toLowerCase()}`);
    const parts = await tx.paymentPart.findMany({
      where: { paymentId, ...(opts.partId ? { id: opts.partId } : { status: 'TO_SEND' }) },
      include: {
        payoutAccount: { select: { payeeMatch: true } },
        transfers: { where: { status: { in: ['QUEUED', 'SENT', 'PAID'] } }, select: { id: true } },
      },
      orderBy: { position: 'asc' },
    });
    if (opts.partId && !parts.length) throw new PaymentError('not_found', 'payment part not found');
    const out: QueueResult = { queued: [], skipped: [] };
    for (const x of parts) {
      const refuse = (reason: string) => {
        if (opts.partId) throw new PaymentError('conflict', reason);
        out.skipped.push({ partId: x.id, reason });
      };
      if (x.status !== 'TO_SEND') {
        refuse('this part is already marked paid or failed');
        continue;
      }
      if (x.transfers.length) {
        refuse('this part is already being sent');
        continue;
      }
      if (!x.payoutAccountId || !x.payoutAccount) {
        refuse('the payout account was removed');
        continue;
      }
      if (x.payoutAccount.payeeMatch === false) {
        refuse("payee lock: the account holder is not the partner's verified name");
        continue;
      }
      if (x.amountPayoutCents <= 0) {
        refuse('nothing to send');
        continue;
      }
      const route = await payoutRoute(tx, p.brandId, x.methodKey, x.payoutCurrency);
      if (!route.ok) {
        refuse(route.reason);
        continue;
      }
      if (route.account.environment === 'LIVE' && !liveAllowed()) {
        refuse('live payouts are switched off on this server');
        continue;
      }
      const t = await tx.payoutTransfer.create({
        data: {
          brandId: p.brandId,
          paymentId,
          partId: x.id,
          providerId: route.account.id,
          provider: route.account.provider,
          amountCents: x.amountPayoutCents,
          currency: x.payoutCurrency,
          nextCheckAt: now,
          createdById: opts.by ?? null,
          createdAt: now,
        },
      });
      out.queued.push({ transferId: t.id, partId: x.id });
    }
    return out;
  });
}

export type TransferOutcome = 'pending' | 'paid' | 'failed' | 'refused' | 'retry' | 'needs_staff' | 'busy';

export interface ProcessResult {
  transferId: string;
  paymentId: string;
  affiliateId: string;
  provider: string;
  outcome: TransferOutcome;
  message: string | null;
  /** The payment became PAID or FAILED: tell the partner */
  paymentSettled: boolean;
}

/** Sends a queued transfer, or asks the provider how a sent one is going. */
export async function processTransfer(
  prisma: PrismaClient,
  id: string,
  opts: { now?: Date; fetch?: typeof fetch } = {},
): Promise<ProcessResult> {
  const now = opts.now ?? new Date();
  const lease = new Date(now.getTime() + LEASE_MS);
  // Claim it: only one worker (or the staff request) talks to the provider about a transfer
  const claimed = await prisma.$queryRaw<{ status: string; was: string | null }[]>`
    UPDATE payout_transfers t SET
      next_check_at = ${lease},
      provider_status = CASE WHEN t.status = 'QUEUED' THEN ${SENDING} ELSE t.provider_status END,
      attempts = CASE WHEN t.status = 'QUEUED' THEN t.attempts + 1 ELSE t.attempts END,
      updated_at = ${now}
    FROM (
      SELECT id, provider_status AS was FROM payout_transfers
      WHERE id = ${id} AND status IN ('QUEUED', 'SENT') AND next_check_at <= ${now}
      FOR NO KEY UPDATE SKIP LOCKED
    ) o
    WHERE t.id = o.id
    RETURNING t.status::text AS status, o.was`;
  const t = await prisma.payoutTransfer.findUniqueOrThrow({
    where: { id },
    include: { account: true, part: { include: { payment: { select: { affiliateId: true } } } } },
  });
  const base = {
    transferId: id,
    paymentId: t.paymentId,
    affiliateId: t.part.payment.affiliateId,
    provider: t.provider,
    paymentSettled: false,
  };
  const row = claimed[0];
  if (!row) return { ...base, outcome: 'busy', message: null };
  const def = payoutProvider(t.provider);
  const label = def?.label ?? t.provider;

  const update = (data: Partial<PayoutTransfer>) =>
    prisma.payoutTransfer.update({ where: { id }, data: { ...data, updatedAt: now } });
  const needsStaff = async (message: string) => {
    await update({ providerStatus: UNKNOWN, nextCheckAt: null, error: message.slice(0, 1000) });
    return { ...base, outcome: 'needs_staff' as const, message };
  };

  if (!def) return needsStaff(`Unknown provider ${t.provider}`);
  if (t.account.environment === 'LIVE' && !liveAllowed())
    return needsStaff('Live payouts are switched off on this server (PAYOUTS_ALLOW_LIVE)');
  const ctx = providerContext(t.account, { fetch: opts.fetch, now: () => now });
  const req = (): PayoutRequest => ({
    id,
    methodKey: t.part.methodKey,
    currency: t.currency,
    amountCents: t.amountCents,
    recipient: {},
    note: 'Partner commission payment',
  });

  if (row.status === 'QUEUED') {
    // The last send's answer was lost: a provider without idempotency might have paid it
    if (row.was === SENDING && !def.idempotent)
      return needsStaff(
        `We could not tell whether ${label} took this payout. Check ${label}, then mark the part paid or failed.`,
      );
    if (t.account.status !== 'ACTIVE') {
      await update({
        providerStatus: null,
        nextCheckAt: new Date(now.getTime() + checkAfterMs()),
        error: `${t.account.name} is paused`,
      });
      return { ...base, outcome: 'retry', message: `${t.account.name} is paused` };
    }
    let result: TransferResult;
    try {
      if (!t.part.payoutAccountId) throw new Error('The payout account was removed');
      const account = await prisma.affiliatePayoutAccount.findUniqueOrThrow({
        where: { id: t.part.payoutAccountId },
        select: { affiliateId: true, detailsEncrypted: true },
      });
      result = await def.send(ctx, {
        ...req(),
        recipient: accountDetails(account.affiliateId, account.detailsEncrypted),
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const safeRetry = e instanceof ProviderError && e.retryable && (def.idempotent || e.status === 429);
      if (safeRetry && t.attempts < MAX_ATTEMPTS) {
        await update({
          providerStatus: null,
          nextCheckAt: new Date(now.getTime() + backoffMs(t.attempts)),
          error: message,
        });
        return { ...base, outcome: 'retry', message };
      }
      if (e instanceof ProviderError && e.retryable && !def.idempotent)
        return needsStaff(
          `${message}. ${label} may have taken it: check ${label}, then mark the part paid or failed.`,
        );
      // Refused: no money moved. Staff can send it again or settle the part by hand
      await update({
        status: 'FAILED',
        providerStatus: null,
        nextCheckAt: null,
        error: message.slice(0, 1000),
        completedAt: now,
      });
      return { ...base, outcome: 'refused', message };
    }
    if (result.state === 'failed') {
      await update({
        status: 'FAILED',
        providerRef: result.ref,
        providerStatus: result.providerStatus,
        nextCheckAt: null,
        error: (result.detail ?? `${label} refused it`).slice(0, 1000),
        completedAt: now,
      });
      return { ...base, outcome: 'refused', message: result.detail ?? null };
    }
    await update({ status: 'SENT', sentAt: now, providerRef: result.ref.slice(0, 200) });
    return settle(prisma, t, result, now, base);
  }

  // SENT: how is it going?
  let result: TransferResult;
  try {
    result = await def.check(ctx, t.providerRef ?? '', req());
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await update({ nextCheckAt: new Date(now.getTime() + checkAfterMs()), error: message.slice(0, 1000) });
    return { ...base, outcome: 'retry', message };
  }
  return settle(prisma, t, result, now, base);
}

/** Applies a provider's answer for a sent transfer: still pending, paid, or failed. */
async function settle(
  prisma: PrismaClient,
  t: PayoutTransfer,
  result: TransferResult,
  now: Date,
  base: Omit<ProcessResult, 'outcome' | 'message'>,
): Promise<ProcessResult> {
  const common = {
    providerRef: result.ref,
    providerStatus: result.providerStatus.slice(0, 60),
    updatedAt: now,
  };
  if (result.state === 'pending') {
    await prisma.payoutTransfer.update({
      where: { id: t.id },
      data: {
        ...common,
        error: result.detail?.slice(0, 1000) ?? null,
        nextCheckAt: new Date(now.getTime() + checkAfterMs()),
      },
    });
    return { ...base, outcome: 'pending', message: result.detail ?? null };
  }
  if (result.state === 'paid') {
    const reference = (result.reference ?? result.ref).slice(0, 200);
    let error: string | null = null;
    try {
      await markPaid(prisma, t.paymentId, {
        by: t.createdById,
        reference,
        paidAt: now,
        partId: t.partId,
        transferId: t.id,
        now,
      });
    } catch (e) {
      if (!(e instanceof PaymentError)) throw e;
      const part = await prisma.paymentPart.findUnique({ where: { id: t.partId }, select: { status: true } });
      if (part?.status !== 'PAID') error = `Paid, but the payment could not be marked paid: ${e.message}`;
    }
    await prisma.payoutTransfer.update({
      where: { id: t.id },
      data: { ...common, status: 'PAID', reference, error, nextCheckAt: null, completedAt: now },
    });
    return {
      ...base,
      outcome: 'paid',
      message: error,
      paymentSettled: !error && (await settled(prisma, t.paymentId)),
    };
  }
  // Failed after it was sent: the money did not arrive, so the part failed
  const reason = (result.detail ?? 'the provider could not pay it').slice(0, 400);
  let error: string | null = reason;
  try {
    await markFailed(prisma, t.paymentId, reason, {
      by: t.createdById,
      partId: t.partId,
      transferId: t.id,
      now,
    });
  } catch (e) {
    if (!(e instanceof PaymentError)) throw e;
    error = `${reason}. The part could not be marked failed: ${e.message}`;
  }
  await prisma.payoutTransfer.update({
    where: { id: t.id },
    data: { ...common, status: 'FAILED', error: error.slice(0, 1000), nextCheckAt: null, completedAt: now },
  });
  return { ...base, outcome: 'failed', message: reason, paymentSettled: await settled(prisma, t.paymentId) };
}

async function settled(prisma: PrismaClient, paymentId: string): Promise<boolean> {
  const p = await prisma.payment.findUnique({ where: { id: paymentId }, select: { status: true } });
  return p?.status === 'PAID' || p?.status === 'FAILED';
}

/** The worker's job: send queued transfers and check sent ones that are due. */
export async function runPayoutTransfers(
  prisma: PrismaClient,
  opts: { now?: Date; limit?: number; fetch?: typeof fetch } = {},
): Promise<ProcessResult[]> {
  const now = opts.now ?? new Date();
  const due = await prisma.payoutTransfer.findMany({
    where: { status: { in: ['QUEUED', 'SENT'] }, nextCheckAt: { lte: now } },
    orderBy: { nextCheckAt: 'asc' },
    take: opts.limit ?? 50,
    select: { id: true },
  });
  const out: ProcessResult[] = [];
  for (const { id } of due) {
    try {
      const r = await processTransfer(prisma, id, opts);
      if (r.outcome !== 'busy') out.push(r);
    } catch (e) {
      log.error(`transfer ${id}`, e);
    }
  }
  return out;
}
