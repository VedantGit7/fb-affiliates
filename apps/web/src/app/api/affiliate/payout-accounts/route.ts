/**
 * The partner's saved payout accounts (SPEC FIN-4b): list (masked previews only) and add one.
 * An account added after the first is held (BEY-5) and must be confirmed from the email that
 * announces it (P2 step 2.7), so a change the partner did not make is caught before money moves.
 */

import { sendEmailNow } from '@fb/mail';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit';
import { appUrl } from '@/lib/brand';
import { requireAffiliate } from '@/lib/payments';
import { confirmUrl, createPayoutAccount, PayoutAccountError } from '@/lib/payout-accounts';
import { prisma } from '@/lib/prisma';

const log = logger('payout-accounts');

const createSchema = z
  .object({
    methodKey: z.string().min(1).max(40),
    details: z.record(z.string(), z.unknown()),
    label: z.string().trim().max(60).optional(),
    makeDefault: z.boolean().optional(),
    currency: z.string().trim().max(5).optional(),
  })
  .strict();

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  const [accounts, brand] = await Promise.all([
    prisma.affiliatePayoutAccount.findMany({
      where: { affiliateId: me.affiliate.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      include: { method: { select: { methodKey: true, enabled: true, minAmountCents: true } } },
    }),
    prisma.brand.findUniqueOrThrow({ where: { id: me.affiliate.brandId }, select: { splitPayments: true } }),
  ]);
  const self = await prisma.affiliate.findUniqueOrThrow({
    where: { id: me.affiliate.id },
    select: { verifiedName: true },
  });
  const now = new Date();
  return NextResponse.json({
    splitAllowed: brand.splitPayments,
    // Payee lock (FIN-8): account holders must be this name
    verifiedName: self.verifiedName,
    accounts: accounts.map((a) => ({
      id: a.id,
      methodKey: a.method.methodKey,
      methodEnabled: a.method.enabled,
      label: a.label,
      preview: a.preview,
      isDefault: a.isDefault,
      heldUntil: a.holdUntil && a.holdUntil > now ? a.holdUntil : null,
      currency: a.currency,
      confirmed: a.verifiedAt != null,
      confirmSentAt: a.verifiedAt ? null : a.verifySentAt,
      splitPercent: brand.splitPayments ? a.splitPercent : null,
      minAmountCents: a.method.minAmountCents,
      payeeMatch: a.payeeMatch,
      createdAt: a.createdAt,
    })),
  });
}

async function handlePOST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payout_methods.manage' });
  if ('response' in me) return me.response;
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Choose a method and fill in the details' }, { status: 400 });
  let created: Awaited<ReturnType<typeof createPayoutAccount>>;
  try {
    created = await createPayoutAccount({ affiliateId: me.affiliate.id, ...parsed.data });
  } catch (e) {
    if (e instanceof PayoutAccountError)
      return NextResponse.json({ error: e.message, fields: e.fields }, { status: 400 });
    throw e;
  }
  const { account, confirmToken } = created;
  // Every new account is announced by email, with the link to confirm it when it needs one
  await sendEmailNow(prisma, {
    kind: 'payout_account_added',
    to: me.email,
    userId: me.affiliate.userId,
    affiliateId: me.affiliate.id,
    data: {
      preview: account.preview,
      heldUntil: account.holdUntil?.toISOString() ?? null,
      confirmUrl: confirmToken ? confirmUrl(appUrl(), confirmToken) : null,
    },
  }).catch((e) => log.error('notice email failed', e));
  return NextResponse.json(
    {
      account: {
        id: account.id,
        label: account.label,
        preview: account.preview,
        isDefault: account.isDefault,
        heldUntil: account.holdUntil,
        currency: account.currency,
        confirmed: account.verifiedAt != null,
      },
    },
    { status: 201 },
  );
}

export const POST = withAudit('payout_account.create', 'payout_account', handlePOST);
