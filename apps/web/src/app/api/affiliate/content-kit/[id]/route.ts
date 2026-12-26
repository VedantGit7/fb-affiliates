/**
 * One piece of the partner's content kit (SPEC BEY-18): edit it, ask the AI again, send it for
 * approval, count a copy or download, or remove it (staff still see it). An edit is checked for
 * forbidden claims and length; after approval it needs approval again.
 */
import { forbiddenIn } from '@fb/shared/content-kit';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  itemProblems,
  kitSettings,
  mayLeave,
  partnerLink,
  presentItem,
  writeWithAi,
} from '@/lib/content-kit';
import { aiMessage, editInput, usage } from '@/lib/content-kit-partner';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function load(request: NextRequest, ctx: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.content.use' });
  if ('response' in me) return { response: me.response };
  const item = await prisma.contentItem.findFirst({
    where: { id: (await ctx.params).id, affiliateId: me.affiliate.id, removedAt: null },
  });
  if (!item) return { response: NextResponse.json({ error: 'Not found' }, { status: 404 }) };
  const kit = await kitSettings(prisma, item.brandId);
  if (!kit.enabled)
    return { response: NextResponse.json({ error: 'The content kit is not open' }, { status: 403 }) };
  return { me, item, kit, link: await partnerLink(prisma, item.brandId, item.affiliateId) };
}

export async function GET(request: NextRequest, ctx: Ctx) {
  const l = await load(request, ctx);
  if ('response' in l) return l.response;
  return NextResponse.json({ item: presentItem(l.item, l.kit, l.link) });
}

const WITHDRAWN = 'Staff withdrew this piece; it cannot be used or changed';

export async function PATCH(request: NextRequest, ctx: Ctx) {
  const l = await load(request, ctx);
  if ('response' in l) return l.response;
  const { item, kit, link } = l;
  if (item.status === 'WITHDRAWN') return NextResponse.json({ error: WITHDRAWN }, { status: 409 });
  const parsed = editInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const next = { ...item, ...parsed.data };
  const words = [next.body, next.headline ?? '', next.cta ?? ''].join('\n');
  const forbidden = forbiddenIn(words, kit.forbiddenClaims)[0];
  if (forbidden)
    return NextResponse.json(
      { error: `This text uses a claim that is not allowed: “${forbidden.phrase}”` },
      { status: 400 },
    );
  const tooLong = itemProblems(next, kit, link).find((p) => p.startsWith('The text is too long'));
  if (tooLong) return NextResponse.json({ error: tooLong, field: 'body' }, { status: 400 });
  const changed = (Object.keys(parsed.data) as (keyof typeof parsed.data)[]).some(
    (k) => parsed.data[k] !== item[k],
  );
  if (!changed) return NextResponse.json({ item: presentItem(item, kit, link) });
  const updated = await prisma.contentItem.update({
    where: { id: item.id },
    data: {
      ...parsed.data,
      edited: true,
      // Changed after staff looked at it: it needs approval again
      ...(item.status !== 'DRAFT' && { status: 'DRAFT', reviewNote: null }),
    },
  });
  return NextResponse.json({ item: presentItem(updated, kit, link) });
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const l = await load(request, ctx);
  if ('response' in l) return l.response;
  await prisma.contentItem.update({ where: { id: l.item.id }, data: { removedAt: new Date() } });
  return NextResponse.json({ ok: true });
}

const action = z.object({
  action: z.enum(['submit', 'use', 'rewrite']),
});

export async function POST(request: NextRequest, ctx: Ctx) {
  const l = await load(request, ctx);
  if ('response' in l) return l.response;
  const { item, kit, link, me } = l;
  const parsed = action.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  if (item.status === 'WITHDRAWN') return NextResponse.json({ error: WITHDRAWN }, { status: 409 });
  const problems = itemProblems(item, kit, link);
  if (parsed.data.action === 'use') {
    if (!mayLeave(item, kit, problems))
      return NextResponse.json({ error: 'This cannot be used yet' }, { status: 403 });
    const updated = await prisma.contentItem.update({
      where: { id: item.id },
      data: { uses: { increment: 1 }, lastUsedAt: new Date() },
    });
    return NextResponse.json({ item: presentItem(updated, kit, link) });
  }
  if (parsed.data.action === 'submit') {
    if (!kit.approval) return NextResponse.json({ error: 'No approval is needed' }, { status: 409 });
    if (item.status !== 'DRAFT' && item.status !== 'REJECTED')
      return NextResponse.json({ error: 'It was sent for approval already' }, { status: 409 });
    if (problems.length) return NextResponse.json({ error: problems[0] }, { status: 400 });
    const updated = await prisma.contentItem.update({
      where: { id: item.id },
      data: { status: 'PENDING', reviewNote: null },
    });
    return NextResponse.json({ item: presentItem(updated, kit, link) });
  }
  // rewrite: the AI writes this piece again
  const kind = kit.kinds.find((k) => k.key === item.kind && k.enabled);
  if (!kind)
    return NextResponse.json({ error: 'This kind of content is no longer offered' }, { status: 400 });
  if ((await usage(prisma, item.affiliateId)).ai >= kit.aiDailyLimit)
    return NextResponse.json(
      { error: `You can ask the AI to write up to ${kit.aiDailyLimit} times a day` },
      { status: 429 },
    );
  const r = await writeWithAi(prisma, {
    brandId: item.brandId,
    affiliateId: item.affiliateId,
    userId: request.headers.get('x-user-id'),
    kit,
    kind,
    language: item.language,
    country: item.country,
    offerKey: item.offerKey,
    toneKey: item.tone,
    link,
  });
  if (!r.ok) return NextResponse.json({ error: aiMessage(r.status), aiStatus: r.status }, { status: 422 });
  const updated = await prisma.contentItem.update({
    where: { id: item.id },
    data: {
      body: r.words.text,
      ...(item.type === 'banner' && { headline: r.words.headline, cta: r.words.cta }),
      aiRunId: r.runId,
      edited: false,
      status: 'DRAFT',
      reviewNote: null,
    },
  });
  void me;
  return NextResponse.json({ item: presentItem(updated, kit, link) });
}
