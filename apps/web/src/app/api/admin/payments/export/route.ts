/**
 * Batch CSV of the transfers to make (SPEC FIN-5): one row per part of an approved payment still
 * to send (one part, or one per payout method when the partner splits payments), in its payout
 * currency, with the partner's full payout details (decrypted here, never shown in the UI). Each
 * export is audit-logged and stamps the parts as exported. The file has empty `status` and
 * `reference` columns: fill them in and upload it to /api/admin/payments/import.
 */
import type { Prisma } from '@fb/db';
import { minorToDecimal } from '@fb/shared/currencies';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { toCsv } from '@/lib/csv';
import { decimal } from '@/lib/payments';
import { readPayoutDetails } from '@/lib/payout-accounts';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.execute');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const sp = request.nextUrl.searchParams;
  const where: Prisma.PaymentPartWhereInput = {
    status: 'TO_SEND',
    payment: {
      brandId: brandNow(),
      status: 'APPROVED',
      ...(sp.get('cycleId') && { cycleId: sp.get('cycleId') as string }),
    },
    ...(sp.get('method') && { methodKey: sp.get('method') as string }),
    ...(sp.get('currency') && { payoutCurrency: sp.get('currency') as string }),
    ...(sp.get('notExported') === '1' && { exportedAt: null }),
  };
  const parts = await prisma.paymentPart.findMany({
    where,
    orderBy: [{ methodKey: 'asc' }, { payoutCurrency: 'asc' }, { createdAt: 'asc' }, { position: 'asc' }],
    take: 5000,
    include: {
      payoutAccount: { select: { affiliateId: true, detailsEncrypted: true, label: true } },
      payment: {
        select: {
          id: true,
          cycle: { select: { label: true } },
          affiliate: { select: { referralCode: true, user: { select: { name: true, email: true } } } },
        },
      },
    },
  });
  if (!parts.length) return NextResponse.json({ error: 'No approved payments to export' }, { status: 404 });

  const details = parts.map((x) => {
    if (!x.payoutAccount) return null;
    try {
      return readPayoutDetails(x.payoutAccount);
    } catch {
      return null;
    }
  });
  const keys: string[] = [];
  for (const d of details) for (const k of Object.keys(d ?? {})) if (!keys.includes(k)) keys.push(k);
  const csv = toCsv(
    [
      'payment_id',
      'part_id',
      'cycle',
      'affiliate',
      'name',
      'email',
      'method',
      'currency',
      'amount',
      'rate',
      'fee',
      'fee_paid_by',
      'balance_amount',
      'account',
      ...keys.map((k) => `detail_${k}`),
      'status',
      'reference',
    ],
    parts.map((x, i) => [
      x.payment.id,
      x.id,
      x.payment.cycle.label,
      x.payment.affiliate.referralCode,
      x.payment.affiliate.user.name,
      x.payment.affiliate.user.email,
      x.methodKey,
      x.payoutCurrency,
      minorToDecimal(x.amountPayoutCents, x.payoutCurrency),
      x.fxRate.toString(),
      decimal(x.feeCents),
      x.feePaidBy,
      decimal(x.amountBaseCents),
      details[i] ? (x.payoutAccount?.label ?? x.accountPreview) : 'DETAILS MISSING: account removed',
      ...keys.map((k) => details[i]?.[k] ?? ''),
      '',
      '',
    ]),
  );

  const now = new Date();
  await prisma.paymentPart.updateMany({
    where: { id: { in: parts.map((x) => x.id) }, exportedAt: null },
    data: { exportedAt: now },
  });
  const paymentIds = [...new Set(parts.map((x) => x.payment.id))];
  await prisma.payment.updateMany({
    where: { id: { in: paymentIds }, exportedAt: null },
    data: { exportedAt: now },
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'payment.export',
    objectType: 'payment_batch',
    objectId: sp.get('cycleId') ?? 'all',
    payload: {
      count: parts.length,
      method: sp.get('method'),
      currency: sp.get('currency'),
      totalCents: parts.reduce((s, x) => s + x.amountBaseCents, 0),
      paymentIds,
      partIds: parts.map((x) => x.id),
    },
  });
  const stamp = now.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="payments-${stamp}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
