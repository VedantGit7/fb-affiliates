/**
 * Paying approved payments through their payout providers (SPEC FIN-9), needs payouts.execute.
 *   send   queues each part still to send whose method has a provider and sends it now (a part
 *          whose method has none is skipped: it keeps CSV export and mark paid)
 *   check  asks the provider now how the payment's sent transfers are going
 * Many payments at once: the first SEND_NOW transfers are sent straight away, the rest by the
 * worker within a minute.
 */
import { PaymentError, processTransfer, queueTransfers } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { notifySettled } from '@/lib/notify';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const SEND_NOW = 20;

const Body = z
  .object({
    action: z.enum(['send', 'check']),
    payments: z
      .array(z.object({ id: z.string().min(1), partId: z.string().min(1).optional() }).strict())
      .min(1)
      .max(200),
  })
  .strict();

interface Result {
  id: string;
  sent: number;
  paid: number;
  waiting: number;
  problems: string[];
  skipped: string[];
  error?: string;
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.execute');
  if (denied) return denied;
  const staff = staffContext(request);
  const by = staff?.userId ?? null;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { action, payments } = parsed.data;
  const visible = await visibleAffiliateIds(request);
  if (visible) {
    const owners = await prisma.payment.findMany({
      where: { id: { in: payments.map((p) => p.id) } },
      select: { affiliateId: true },
    });
    if (owners.some((p) => !inScope(visible, p.affiliateId)))
      return NextResponse.json({ error: 'One of the payments is not in your data scope' }, { status: 404 });
  }

  let budget = SEND_NOW;
  const results: Result[] = [];
  for (const p of payments) {
    const r: Result = { id: p.id, sent: 0, paid: 0, waiting: 0, problems: [], skipped: [] };
    results.push(r);
    let ids: string[];
    if (action === 'send') {
      try {
        const q = await queueTransfers(prisma, p.id, { by, partId: p.partId });
        ids = q.queued.map((x) => x.transferId);
        r.skipped = q.skipped.map((s) => s.reason);
        if (ids.length)
          await logAuditAction({
            request,
            actorId: by ?? 'unknown',
            action: 'payment.sent_to_provider',
            objectType: 'payment',
            objectId: p.id,
            payload: { transfers: ids, ...(p.partId && { partId: p.partId }) },
          });
      } catch (e) {
        if (!(e instanceof PaymentError)) throw e;
        r.error = e.message;
        continue;
      }
    } else {
      const due = await prisma.payoutTransfer.findMany({
        where: { paymentId: p.id, status: 'SENT', ...(p.partId && { partId: p.partId }) },
        select: { id: true },
      });
      ids = due.map((t) => t.id);
      if (ids.length)
        await prisma.payoutTransfer.updateMany({
          where: { id: { in: ids } },
          data: { nextCheckAt: new Date() },
        });
    }
    for (const id of ids) {
      if (budget-- <= 0) {
        r.waiting++;
        continue;
      }
      const out = await processTransfer(prisma, id);
      if (out.outcome === 'paid') r.paid++;
      else if (out.outcome === 'pending' || out.outcome === 'busy' || out.outcome === 'retry') r.waiting++;
      if (action === 'send' && out.outcome !== 'refused' && out.outcome !== 'needs_staff') r.sent++;
      if (
        ['refused', 'failed', 'needs_staff'].includes(out.outcome) ||
        (out.outcome === 'retry' && out.message)
      )
        r.problems.push(out.message ?? out.outcome);
      if (out.paymentSettled) await notifySettled(p.id);
    }
  }
  return NextResponse.json({ results });
}
