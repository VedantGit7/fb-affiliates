/**
 * One of the partner's postbacks: change it, delete it (its delivery log stays), send a test
 * (API-3), or replace the signing secret (shown once).
 */
import { encryptPostbackSecret, sendTestPostback } from '@fb/ingest';
import { newPostbackSecret } from '@fb/shared/postbacks';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { limitByKey } from '@/lib/limits';
import { requireAffiliate } from '@/lib/payments';
import { debugUntil, foreignCampaigns, postbackPatch, postbackView, templateError } from '@/lib/postbacks';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function ownPostback(request: NextRequest, context: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.postbacks.manage' });
  if ('response' in me) return me;
  const { id } = await context.params;
  const postback = await prisma.postback.findFirst({ where: { id, affiliateId: me.affiliate.id } });
  if (!postback) return { response: NextResponse.json({ error: 'Postback not found' }, { status: 404 }) };
  return { me, postback };
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const own = await ownPostback(request, context);
  if ('response' in own) return own.response;
  const { me, postback } = own;
  const parsed = postbackPatch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Check the postback details' }, { status: 400 });
  const input = parsed.data;
  if (input.urlTemplate !== undefined) {
    const problem = templateError(input.urlTemplate);
    if (problem) return NextResponse.json({ error: problem, field: 'urlTemplate' }, { status: 400 });
  }
  if (input.campaignIds && (await foreignCampaigns(me.affiliate.id, input.campaignIds)).length)
    return NextResponse.json({ error: 'Choose your own campaigns', field: 'campaignIds' }, { status: 400 });
  const updated = await prisma.postback.update({
    where: { id: postback.id },
    data: {
      trigger: input.trigger,
      method: input.method,
      urlTemplate: input.urlTemplate,
      campaignIds: input.campaignIds && [...new Set(input.campaignIds)],
      isActive: input.isActive,
      debugUntil: debugUntil(input.debug),
    },
  });
  await logAuditAction({
    request,
    actorId: me.affiliate.userId,
    action: 'POSTBACK_UPDATED',
    objectType: 'POSTBACK',
    objectId: postback.id,
    payload: { changed: Object.keys(input) },
  });
  return NextResponse.json({ postback: postbackView(updated) });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const own = await ownPostback(request, context);
  if ('response' in own) return own.response;
  await prisma.postback.delete({ where: { id: own.postback.id } });
  await logAuditAction({
    request,
    actorId: own.me.affiliate.userId,
    action: 'POSTBACK_DELETED',
    objectType: 'POSTBACK',
    objectId: own.postback.id,
    payload: { trigger: own.postback.trigger, urlTemplate: own.postback.urlTemplate },
  });
  return NextResponse.json({ success: true });
}

const actionSchema = z.object({ action: z.enum(['test', 'rotate-secret']) }).strict();

export async function POST(request: NextRequest, context: Ctx) {
  const own = await ownPostback(request, context);
  if ('response' in own) return own.response;
  const { me, postback } = own;
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Unknown action' }, { status: 400 });

  if (parsed.data.action === 'rotate-secret') {
    const secret = newPostbackSecret();
    await prisma.postback.update({
      where: { id: postback.id },
      data: { secretEnc: encryptPostbackSecret(postback.id, secret) },
    });
    await logAuditAction({
      request,
      actorId: me.affiliate.userId,
      action: 'POSTBACK_SECRET_ROTATED',
      objectType: 'POSTBACK',
      objectId: postback.id,
    });
    return NextResponse.json({ secret });
  }

  const limited = await limitByKey(
    `affiliate:${me.affiliate.id}`,
    'postbackTest',
    'Too many tests: wait a minute and try again',
  );
  if (limited) return limited;
  const result = await sendTestPostback(prisma, postback.id);
  return NextResponse.json({ result });
}
