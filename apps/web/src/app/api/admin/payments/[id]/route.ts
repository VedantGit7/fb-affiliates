/**
 * One payment (SPEC FIN-3): GET shows it with its commissions, ledger entries and, while in
 * review, the approval preview. POST is the single-stage approval: approve, hold, release, move
 * to the next cycle, reject, adjust (with a reason) or override the amount.
 */
import {
  adjustPayment,
  approvalState,
  approvePayment,
  holdPayment,
  movePayment,
  previewPayment,
  rejectPayment,
  releasePayment,
  signOffPayment,
} from '@fb/engine';
import { STAGE_PERMISSION } from '@fb/shared/approval-stages';
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { SEND_NOW, sendApproved, sendsOnApproval } from '@/lib/auto-send';
import { notifyPayment } from '@/lib/notify';
import { paymentErrorResponse, paymentInclude, presentPayment, reviewSchema } from '@/lib/payments';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const { id } = await params;
  const scoped = await prisma.payment.findUnique({ where: { id }, select: { affiliateId: true } });
  if (scoped && !inScope(await visibleAffiliateIds(request), scoped.affiliateId))
    return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
  const p = await prisma.payment.findUnique({ where: { id }, include: paymentInclude });
  if (!p) return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
  const [commissions, ledger] = await Promise.all([
    prisma.commission.findMany({
      where: { paymentId: id },
      orderBy: { createdAt: 'asc' },
      include: {
        event: { select: { externalId: true, type: true, occurredAt: true } },
        trader: { select: { externalId: true } },
        plan: { select: { name: true } },
      },
    }),
    prisma.ledgerEntry.findMany({
      where: { paymentId: id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { createdBy: { select: { name: true } } },
    }),
  ]);
  return NextResponse.json({
    payment: presentPayment(p),
    approval: p.status === 'IN_APPROVAL' ? await approvalState(prisma, id) : null,
    preview: p.status === 'IN_APPROVAL' || p.status === 'ON_HOLD' ? await previewPayment(prisma, p) : null,
    commissions: commissions.map((c) => ({
      id: c.id,
      kind: c.kind,
      status: c.status,
      amountCents: c.amountCents,
      reversedCents: c.reversedCents,
      netCents: c.amountCents - c.reversedCents,
      plan: c.plan?.name ?? null,
      order: c.event?.externalId ?? null,
      eventType: c.event?.type ?? null,
      occurredAt: c.event?.occurredAt ?? null,
      trader: c.trader?.externalId ?? null,
      reason: c.reason,
    })),
    ledger: ledger.map((e) => ({
      id: e.id,
      type: e.type,
      amountCents: e.amountBaseCents,
      note: e.note,
      by: e.createdBy?.name ?? null,
      at: e.createdAt,
    })),
  });
}

/** Needs payouts.view, then a sign-off its stage's permission and anything else payouts.approve. */
export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const staff = staffContext(request);
  const by = staff?.userId ?? null;
  const { id } = await params;
  const scoped = await prisma.payment.findUnique({ where: { id }, select: { affiliateId: true } });
  if (scoped && !inScope(await visibleAffiliateIds(request), scoped.affiliateId))
    return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: 'Invalid action (a reason needs 3–500 characters)', issues: parsed.error.issues },
      { status: 400 },
    );
  const a = parsed.data;
  // A sign-off needs its stage's permission (FIN-3); everything else is finance approval
  const forbidden = requirePermission(
    request,
    a.action === 'signoff' ? STAGE_PERMISSION[a.stage] : 'payouts.approve',
  );
  if (forbidden) return forbidden;
  let result: Record<string, unknown> = {};
  try {
    switch (a.action) {
      case 'signoff': {
        const st = await signOffPayment(prisma, id, a.stage, { by, note: a.note });
        result = { next: st.next };
        break;
      }
      case 'approve': {
        const r = await approvePayment(prisma, id, { by });
        result = { status: r.status, amountCents: r.preview.payableCents, carry: r.preview.carry };
        break;
      }
      case 'hold':
        await holdPayment(prisma, id, a.reason);
        break;
      case 'release':
        await releasePayment(prisma, id);
        break;
      case 'move':
        await movePayment(prisma, id, { by });
        break;
      case 'reject':
        await rejectPayment(prisma, id, a.reason, { by });
        break;
      case 'adjust':
        result = await adjustPayment(prisma, id, { amountCents: a.amountCents }, a.reason, { by });
        break;
      case 'override':
        result = await adjustPayment(prisma, id, { setPayableCents: a.payableCents }, a.reason, { by });
        break;
    }
  } catch (e) {
    return paymentErrorResponse(e);
  }
  await logAuditAction({
    request,
    actorId: by ?? 'unknown',
    action: `payment.${a.action}`,
    objectType: 'payment',
    objectId: id,
    payload: { ...a, ...result },
  });
  // Payment settings → Send on approval (6.69)
  if (a.action === 'approve' && (await sendsOnApproval(request))) {
    const sent = await sendApproved(request, id, by, { left: SEND_NOW });
    if (sent) result.sent = sent;
  }
  const p = await prisma.payment.findUniqueOrThrow({ where: { id }, include: paymentInclude });
  // The partner hears when a payment is held (by staff, or approved to a new payout account)
  if (p.status === 'ON_HOLD' && (a.action === 'hold' || a.action === 'approve'))
    await notifyPayment(id, 'payment_on_hold');
  return NextResponse.json({ payment: presentPayment(p), ...result });
}
