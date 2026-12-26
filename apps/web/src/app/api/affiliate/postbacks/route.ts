/**
 * The partner's postbacks (SPEC API-2): list them with the delivery log, and add one. The
 * signing secret is returned once, when the postback is created.
 */
import { encryptPostbackSecret } from '@fb/ingest';
import { newPostbackSecret } from '@fb/shared/postbacks';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { requireAffiliate } from '@/lib/payments';
import {
  DELIVERY_STATUSES,
  debugUntil,
  deliveryView,
  foreignCampaigns,
  MAX_POSTBACKS,
  postbackInput,
  postbackReference,
  postbackView,
  templateError,
} from '@/lib/postbacks';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.postbacks.manage' });
  if ('response' in me) return me.response;
  const status = request.nextUrl.searchParams.get('status');
  const [affiliate, postbacks, deliveries, campaigns, brand] = await Promise.all([
    prisma.affiliate.findUniqueOrThrow({ where: { id: me.affiliate.id }, select: { postbackAmounts: true } }),
    prisma.postback.findMany({ where: { affiliateId: me.affiliate.id }, orderBy: { createdAt: 'asc' } }),
    prisma.postbackDelivery.findMany({
      where: {
        affiliateId: me.affiliate.id,
        ...((DELIVERY_STATUSES as readonly string[]).includes(status ?? '') && {
          status: status as (typeof DELIVERY_STATUSES)[number],
        }),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    prisma.campaign.findMany({
      where: { affiliateId: me.affiliate.id, status: { not: 'ARCHIVED' } },
      orderBy: { name: 'asc' },
      select: { id: true, key: true, name: true },
    }),
    prisma.brand.findUniqueOrThrow({ where: { id: me.affiliate.brandId }, select: { baseCurrency: true } }),
  ]);
  return NextResponse.json({
    postbacks: postbacks.map((p) => postbackView(p)),
    deliveries: deliveries.map(deliveryView),
    campaigns,
    amountsShared: affiliate.postbackAmounts,
    currency: brand.baseCurrency,
    limit: MAX_POSTBACKS,
    ...postbackReference(affiliate.postbackAmounts),
  });
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.postbacks.manage' });
  if ('response' in me) return me.response;
  const parsed = postbackInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Choose an event and enter the URL' }, { status: 400 });
  const input = parsed.data;
  const problem = templateError(input.urlTemplate);
  if (problem) return NextResponse.json({ error: problem, field: 'urlTemplate' }, { status: 400 });
  if ((await foreignCampaigns(me.affiliate.id, input.campaignIds)).length)
    return NextResponse.json({ error: 'Choose your own campaigns', field: 'campaignIds' }, { status: 400 });
  if ((await prisma.postback.count({ where: { affiliateId: me.affiliate.id } })) >= MAX_POSTBACKS)
    return NextResponse.json({ error: `You can have up to ${MAX_POSTBACKS} postbacks` }, { status: 400 });

  const secret = newPostbackSecret();
  const postback = await prisma.$transaction(async (tx) => {
    const pb = await tx.postback.create({
      data: {
        brandId: me.affiliate.brandId,
        affiliateId: me.affiliate.id,
        trigger: input.trigger,
        method: input.method,
        urlTemplate: input.urlTemplate,
        campaignIds: [...new Set(input.campaignIds)],
        isActive: input.isActive,
        debugUntil: debugUntil(input.debug) ?? null,
        secretEnc: 'pending',
      },
    });
    return tx.postback.update({
      where: { id: pb.id },
      data: { secretEnc: encryptPostbackSecret(pb.id, secret) },
    });
  });
  await logAuditAction({
    request,
    actorId: me.affiliate.userId,
    action: 'POSTBACK_CREATED',
    objectType: 'POSTBACK',
    objectId: postback.id,
    payload: { trigger: postback.trigger, method: postback.method, urlTemplate: postback.urlTemplate },
  });
  return NextResponse.json({ postback: postbackView(postback), secret }, { status: 201 });
}
