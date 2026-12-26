/**
 * Payout methods the partner can add (SPEC FIN-4): the ones that are on and open to their country,
 * with the details form, minimum, fee rule and processing time.
 */
import { readFeeRule } from '@fb/engine';
import { defaultMethodCurrency, methodCurrencies } from '@fb/shared/currencies';
import { isPayoutMethodKey, PAYOUT_METHODS } from '@fb/shared/payout-methods';
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { methodAvailable } from '@/lib/payout-accounts';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  const [settings, brand] = await Promise.all([
    prisma.payoutMethodSetting.findMany({
      where: { brandId: me.affiliate.brandId },
      orderBy: [{ sortOrder: 'asc' }, { methodKey: 'asc' }],
    }),
    prisma.brand.findUniqueOrThrow({
      where: { id: me.affiliate.brandId },
      select: { payoutAccountHoldHours: true },
    }),
  ]);
  return NextResponse.json({
    holdHours: brand.payoutAccountHoldHours,
    methods: settings
      .filter((m) => isPayoutMethodKey(m.methodKey) && methodAvailable(m, me.affiliate.country))
      .map((m) => {
        const def = PAYOUT_METHODS[m.methodKey as keyof typeof PAYOUT_METHODS];
        return {
          methodKey: m.methodKey,
          label: def.label,
          type: def.type,
          network: 'network' in def ? def.network : null,
          fields: def.fields.map((f) => ({ key: f.key, label: f.label, kind: f.kind, required: f.required })),
          // What it can pay in (a coin for crypto), and what a new account starts in
          currencies: methodCurrencies(m.methodKey, m.currencies),
          defaultCurrency: defaultMethodCurrency(m.methodKey, m.currencies),
          minAmountCents: m.minAmountCents,
          feeRule: readFeeRule(m.feeRule),
          processingDays: m.processingDays,
        };
      }),
  });
}
