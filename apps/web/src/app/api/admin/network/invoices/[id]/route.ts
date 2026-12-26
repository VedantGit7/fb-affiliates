/** Cancel an advertiser invoice (NET-6): only the latest one, while nothing was paid on it. Audited. */
import { AdvertiserInvoiceError, voidAdvertiserInvoice } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const input = z
  .object({ action: z.literal('void'), reason: z.string().trim().min(1, 'Say why').max(500) })
  .strict();

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.billing');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const before = await prisma.advertiserInvoice.findUnique({
    where: { id },
    select: { status: true, number: true },
  });
  if (!before) return bad('Invoice not found', 404);
  try {
    const inv = await prisma.$transaction((tx) =>
      voidAdvertiserInvoice(tx, id, parsed.data.reason, new Date()),
    );
    await audit(request, 'network.advertiser_invoice_cancelled', 'ADVERTISER_INVOICE', id, before, {
      status: inv.status,
      reason: inv.voidReason,
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof AdvertiserInvoiceError) return bad(e.message, 409);
    throw e;
  }
}
