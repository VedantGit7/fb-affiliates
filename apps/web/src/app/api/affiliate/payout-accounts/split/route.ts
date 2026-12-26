/**
 * Splitting payments across payout accounts (FIN-4b, P2 step 2.7), when the brand allows it: 2 to
 * 4 of the partner's accounts with whole percentages adding up to 100. An empty list pays
 * everything to the default account again. A part under its method's minimum, or a method turned
 * off, sends the whole payment to the default account that time.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const schema = z
  .object({
    splits: z
      .array(z.object({ accountId: z.string().min(1), percent: z.number().int().min(1).max(99) }).strict())
      .max(4),
  })
  .strict();

async function handlePUT(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payout_methods.manage' });
  if ('response' in me) return me.response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: 'Give each payout method a whole percentage from 1 to 99' },
      { status: 400 },
    );
  const affiliateId = me.affiliate.id;
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: me.affiliate.brandId },
    select: { splitPayments: true },
  });
  const splits = parsed.data.splits;
  if (splits.length && !brand.splitPayments)
    return NextResponse.json({ error: 'Splitting payments is not available' }, { status: 403 });
  if (splits.length === 1)
    return NextResponse.json({ error: 'Choose at least two payout methods' }, { status: 400 });
  if (new Set(splits.map((x) => x.accountId)).size !== splits.length)
    return NextResponse.json({ error: 'Each payout method can appear once' }, { status: 400 });
  if (splits.length && splits.reduce((t, x) => t + x.percent, 0) !== 100)
    return NextResponse.json({ error: 'The percentages must add up to 100' }, { status: 400 });
  const owned = await prisma.affiliatePayoutAccount.count({
    where: { affiliateId, id: { in: splits.map((x) => x.accountId) } },
  });
  if (owned !== splits.length)
    return NextResponse.json({ error: 'Payout account not found' }, { status: 404 });
  await prisma.$transaction(async (tx) => {
    await tx.affiliatePayoutAccount.updateMany({ where: { affiliateId }, data: { splitPercent: null } });
    for (const x of splits)
      await tx.affiliatePayoutAccount.update({
        where: { id: x.accountId },
        data: { splitPercent: x.percent },
      });
  });
  return NextResponse.json({ ok: true });
}

export const PUT = withAudit('payout_account.split', 'payout_account', handlePUT);
