/**
 * The partner's campaigns (PRT-10): each with its results for a period and the commission plan it
 * earns under now and the changes already scheduled. Links without a campaign earn under the
 * partner's own plan, shown as `withoutCampaign`. POST adds a campaign (links can also add one
 * by using a new `c=` key).
 */

import { addDays, dayBounds } from '@fb/shared/time-zone';
import { isCampaignKey } from '@fb/shared/tracking';
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { rangeFrom } from '@/lib/creatives';
import { linkResults } from '@/lib/links';
import { campaignPlans } from '@/lib/marketing';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const MAX_CAMPAIGNS = 500;

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const range = rangeFrom(request.nextUrl.searchParams, await reportTimeZone(prisma));
  if (!range) return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: me.affiliate.id },
    select: { id: true, brandId: true, partnerGroupId: true, country: true },
  });
  const results = await linkResults(
    prisma,
    a.id,
    dayBounds(range.from, addDays(range.to, 1), await reportTimeZone(prisma)),
  );
  // Only campaigns with a plan of their own differ from the partner's plan
  const own = new Set(
    (
      await prisma.planAssignment.findMany({
        where: { campaign: { affiliateId: a.id }, plan: { status: 'ACTIVE' } },
        select: { campaignId: true },
      })
    ).map((x) => x.campaignId),
  );
  const base = await campaignPlans(prisma, a, null);
  const campaigns = await Promise.all(
    results.campaigns
      .filter((c) => c.id && (!me.campaignIds || me.campaignIds.includes(c.id)))
      .map(async (c) => ({
        ...c,
        ownPlan: own.has(c.id),
        plans: own.has(c.id) ? await campaignPlans(prisma, a, c.id) : base,
      })),
  );
  const none = results.campaigns.find((c) => !c.id);
  return NextResponse.json({
    range,
    campaigns,
    campaignLimited: !!me.campaignIds,
    withoutCampaign: me.campaignIds
      ? null
      : {
          ...(none ?? { clicks: 0, signups: 0, customers: 0, commissionCents: 0 }),
          plans: base,
        },
  });
}

const Create = z.object({
  key: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'Enter a key, e.g. youtube-may')
    .max(64)
    .refine(isCampaignKey, 'Key: use letters, digits, - and _ (up to 64)'),
  name: z.string().trim().max(120).optional(),
});

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const parsed = Create.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  if (me.campaignIds)
    return NextResponse.json({ error: 'Only the account owner can add campaigns' }, { status: 403 });
  const affiliateId = me.affiliate.id;
  if ((await prisma.campaign.count({ where: { affiliateId } })) >= MAX_CAMPAIGNS)
    return NextResponse.json({ error: `At most ${MAX_CAMPAIGNS} campaigns` }, { status: 400 });
  const { key, name } = parsed.data;
  if (await prisma.campaign.findUnique({ where: { affiliateId_key: { affiliateId, key } } }))
    return NextResponse.json({ error: 'You already have a campaign with that key' }, { status: 409 });
  const c = await prisma.campaign.create({
    data: { affiliateId, key, name: name || key },
    select: { id: true, key: true },
  });
  return NextResponse.json(c, { status: 201 });
}
