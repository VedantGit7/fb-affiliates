/** Record money received from an advertiser on an invoice (NET-6); never more than is open. Audited. */
import { AdvertiserInvoiceError, recordAdvertiserPayment } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const input = z
  .object({
    // In the brand's currency (units, e.g. 1250.50)
    amount: z.number().positive('The amount must be more than zero').max(100_000_000),
    receivedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the day it arrived'),
    reference: z.string().trim().max(120).optional(),
  })
  .strict();

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.billing');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const receivedAt = new Date(`${parsed.data.receivedAt}T12:00:00Z`);
  if (receivedAt.getTime() > Date.now() + 86_400_000) return bad('The day it arrived is in the future');
  if (!(await prisma.advertiserInvoice.findUnique({ where: { id }, select: { id: true } })))
    return bad('Invoice not found', 404);
  try {
    const r = await prisma.$transaction((tx) =>
      recordAdvertiserPayment(tx, {
        invoiceId: id,
        amountCents: Math.round(parsed.data.amount * 100),
        receivedAt,
        reference: parsed.data.reference || null,
        createdById: staffContext(request)?.userId ?? null,
      }),
    );
    await audit(request, 'network.advertiser_payment_recorded', 'ADVERTISER_INVOICE', id, null, {
      amountCents: r.payment.amountCents,
      receivedAt: parsed.data.receivedAt,
      reference: r.payment.reference,
      status: r.invoice.status,
    });
    return NextResponse.json({ ok: true, status: r.invoice.status }, { status: 201 });
  } catch (e) {
    if (e instanceof AdvertiserInvoiceError) return bad(e.message, 409);
    throw e;
  }
}
