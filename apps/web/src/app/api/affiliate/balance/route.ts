/**
 * The partner's balance widget and payments (SPEC FIN-10, PRT): what is in the hold period, ready,
 * in approval, approved and paid; the next payment date; recent payments; the default account.
 */
import { balanceSummary } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

/** What partners see of a payment's status (staff hold reasons and notes stay internal). */
const PARTNER_STATUS: Record<string, string> = {
  IN_APPROVAL: 'IN_REVIEW',
  ON_HOLD: 'IN_REVIEW',
  APPROVED: 'APPROVED',
  PAID: 'PAID',
  FAILED: 'FAILED',
  CARRIED: 'CARRIED_OVER',
  CANCELLED: 'CANCELLED',
};

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  const affiliateId = me.affiliate.id;
  const [summary, payments, account] = await Promise.all([
    balanceSummary(prisma, affiliateId),
    prisma.payment.findMany({
      where: { affiliateId, status: { not: 'CANCELLED' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
      include: {
        cycle: { select: { label: true, cutoff: true } },
        // Each transfer of a split payment, in its own currency (P2 step 2.7)
        parts: { orderBy: { position: 'asc' } },
        invoices: { where: { status: 'ISSUED' }, select: { id: true, number: true } },
      },
    }),
    prisma.affiliatePayoutAccount.findFirst({
      where: { affiliateId, isDefault: true },
      include: { method: { select: { methodKey: true, minAmountCents: true, processingDays: true } } },
    }),
  ]);
  return NextResponse.json({
    summary,
    defaultAccount: account
      ? {
          id: account.id,
          methodKey: account.method.methodKey,
          preview: account.preview,
          label: account.label,
          heldUntil: account.holdUntil && account.holdUntil > new Date() ? account.holdUntil : null,
          minAmountCents: account.method.minAmountCents,
          processingDays: account.method.processingDays,
        }
      : null,
    payments: payments.map((p) => ({
      id: p.id,
      cycle: p.cycle.label,
      status: PARTNER_STATUS[p.status] ?? p.status,
      commissionCents: p.commissionCents,
      adjustmentCents: p.adjustmentCents,
      amountCents: p.amountBaseCents,
      feeCents: p.feeCents,
      payoutCurrency: p.payoutCurrency,
      amountPayoutCents: p.amountPayoutCents,
      methodKey: p.methodKey,
      accountPreview: p.accountPreview,
      reference: p.status === 'PAID' ? p.reference : null,
      requested: p.requestedAt != null,
      createdAt: p.createdAt,
      paidAt: p.paidAt,
      parts: p.parts.map((x) => ({
        methodKey: x.methodKey,
        accountPreview: x.accountPreview,
        percent: x.percent,
        currency: x.payoutCurrency,
        amountCents: x.amountPayoutCents,
        status: x.status,
        reference: x.status === 'PAID' ? x.reference : null,
        paidAt: x.paidAt,
      })),
      invoice: p.invoices[0] ?? null,
    })),
  });
}
