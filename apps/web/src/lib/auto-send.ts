/**
 * Sending on approval (6.69, closes 4.50): when Payment settings → "Send on approval" is on,
 * approving a payment also sends it through its method's payout provider, as "Send with …" would.
 * Only when the person approving may send payments (payouts.execute): approving alone never moves
 * money for someone who could not send it. Parts whose method has no provider wait for CSV export
 * or "mark paid" as before; a provider that refuses leaves the part to staff, as when sent by hand.
 * The first few are sent at once; the worker sends the rest within a minute.
 */
import { PaymentError, processTransfer, queueTransfers } from '@fb/engine';
import { readApprovalSettings } from '@fb/shared/approval-stages';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { notifySettled } from '@/lib/notify';
import { can } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export interface AutoSent {
  /** Transfers queued to providers */
  queued: number;
  paid: number;
  /** Why parts were not sent (no provider, payee check, …) */
  skipped: string[];
  problems: string[];
}

/** Whether approving sends now: the setting is on and this person may send */
export async function sendsOnApproval(request: Request): Promise<boolean> {
  if (!can(request, 'payouts.execute')) return false;
  const b = await prisma.brand.findUnique({ where: { id: brandNow() }, select: { approvalSettings: true } });
  return readApprovalSettings(b?.approvalSettings).autoSend;
}

/**
 * Sends a payment that was just approved. `budget` is how many transfers may still go out in this
 * request (the rest go with the worker). Returns null when nothing was tried.
 */
export async function sendApproved(
  request: Request,
  paymentId: string,
  by: string | null,
  budget: { left: number },
): Promise<AutoSent | null> {
  const p = await prisma.payment.findUnique({ where: { id: paymentId }, select: { status: true } });
  if (p?.status !== 'APPROVED') return null;
  const out: AutoSent = { queued: 0, paid: 0, skipped: [], problems: [] };
  let ids: string[];
  try {
    const q = await queueTransfers(prisma, paymentId, { by });
    ids = q.queued.map((x) => x.transferId);
    out.skipped = q.skipped.map((s) => s.reason);
  } catch (e) {
    if (!(e instanceof PaymentError)) throw e;
    out.problems.push(e.message);
    return out;
  }
  out.queued = ids.length;
  if (ids.length)
    await logAuditAction({
      request,
      actorId: by ?? 'unknown',
      action: 'payment.sent_to_provider',
      objectType: 'payment',
      objectId: paymentId,
      payload: { transfers: ids, onApproval: true },
    });
  for (const id of ids) {
    if (budget.left-- <= 0) continue;
    const r = await processTransfer(prisma, id);
    if (r.outcome === 'paid') out.paid++;
    if (['refused', 'failed', 'needs_staff'].includes(r.outcome) || (r.outcome === 'retry' && r.message))
      out.problems.push(r.message ?? r.outcome);
    if (r.paymentSettled) await notifySettled(paymentId);
  }
  return out;
}

/** How many transfers one request sends itself */
export const SEND_NOW = 20;
