/**
 * What the partner earns if a trader buys a challenge (SPEC BEY-1): every challenge on sale at its
 * list price, for a first and a later purchase, and one sale of the caller's choice (`product`,
 * `amount` in cents after discount, `first=0` for a later purchase). `country` is the trader's,
 * `campaign` one with its own plan. Worked out by the commission engine; nothing is written.
 */
import { msg } from '@fb/i18n';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { optionalCountry } from '@/lib/country-input';
import { earningsPreview } from '@/lib/earnings-preview';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { hiddenFor, PARTNER_AUDIENCE } from '@/lib/report-columns';

const query = z.object({
  country: optionalCountry.optional(),
  campaign: z.string().max(64).optional(),
  product: z.string().max(64).optional(),
  amount: z.coerce.number().int().min(0).max(100_000_000).optional(),
  first: z.enum(['0', '1']).optional(),
});

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  const parsed = query.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success)
    return NextResponse.json({ error: msg('Check the price and country') }, { status: 400 });
  const q = parsed.data;
  const { id, brandId } = me.affiliate;
  // Commission hidden from partners (REP-5) is hidden here too
  if ((await hiddenFor(prisma, PARTNER_AUDIENCE, brandId)).has('commissionCents'))
    return NextResponse.json({ hidden: true });
  return NextResponse.json(
    await earningsPreview(prisma, {
      affiliateId: id,
      brandId,
      campaignIds: me.campaignIds,
      campaignId: q.campaign ?? null,
      country: q.country ?? null,
      sample:
        q.product || q.amount != null
          ? { productId: q.product ?? null, amountCents: q.amount ?? null, first: q.first !== '0' }
          : null,
    }),
  );
}
