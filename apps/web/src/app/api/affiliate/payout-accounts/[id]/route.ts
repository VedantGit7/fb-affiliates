/**
 * One saved payout account (SPEC FIN-4b): make it the default or rename it (PATCH), or remove it
 * (DELETE), or change the currency it is paid in. Details cannot be edited: add a new account
 * instead (it is held and confirmed by email, BEY-5). An account an approved payment is about to
 * be sent to cannot be removed.
 */
import { methodCurrencies } from '@fb/shared/currencies';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    makeDefault: z.literal(true).optional(),
    label: z.string().trim().max(60).nullable().optional(),
    currency: z.string().trim().toUpperCase().max(5).optional(),
  })
  .strict();

async function handlePATCH(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.payout_methods.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid change' }, { status: 400 });
  const affiliateId = me.affiliate.id;
  const found = await prisma.affiliatePayoutAccount.findFirst({
    where: { id, affiliateId },
    include: { method: { select: { methodKey: true, currencies: true } } },
  });
  if (!found) return NextResponse.json({ error: 'Payout account not found' }, { status: 404 });
  const currency = parsed.data.currency;
  if (currency && !methodCurrencies(found.method.methodKey, found.method.currencies).includes(currency))
    return NextResponse.json({ error: 'This method cannot pay in that currency' }, { status: 400 });
  await prisma.$transaction(async (tx) => {
    if (currency) await tx.affiliatePayoutAccount.update({ where: { id }, data: { currency } });
    if (parsed.data.makeDefault) {
      await tx.affiliatePayoutAccount.updateMany({
        where: { affiliateId, isDefault: true, id: { not: id } },
        data: { isDefault: false },
      });
      await tx.affiliatePayoutAccount.update({ where: { id }, data: { isDefault: true } });
    }
    if (parsed.data.label !== undefined)
      await tx.affiliatePayoutAccount.update({ where: { id }, data: { label: parsed.data.label || null } });
  });
  return NextResponse.json({ ok: true });
}

async function handleDELETE(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.payout_methods.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const affiliateId = me.affiliate.id;
  const found = await prisma.affiliatePayoutAccount.findFirst({ where: { id, affiliateId } });
  if (!found) return NextResponse.json({ error: 'Payout account not found' }, { status: 404 });
  if (await prisma.paymentPart.count({ where: { payoutAccountId: id, status: 'TO_SEND' } }))
    return NextResponse.json(
      { error: 'A payment is being sent to this account; remove it after the payment is made' },
      { status: 409 },
    );
  await prisma.$transaction(async (tx) => {
    await tx.affiliatePayoutAccount.delete({ where: { id } });
    if (found.isDefault) {
      const next = await tx.affiliatePayoutAccount.findFirst({
        where: { affiliateId },
        orderBy: { createdAt: 'asc' },
      });
      if (next) await tx.affiliatePayoutAccount.update({ where: { id: next.id }, data: { isDefault: true } });
    }
  });
  return NextResponse.json({ ok: true });
}

export const PATCH = withAudit('payout_account.update', 'payout_account', handlePATCH);
export const DELETE = withAudit('payout_account.delete', 'payout_account', handleDELETE);
