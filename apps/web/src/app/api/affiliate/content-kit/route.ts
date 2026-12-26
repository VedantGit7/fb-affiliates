/**
 * The partner's content kit (SPEC BEY-18): what they can make, what they made, and making a new
 * piece, written by the AI from the offer and the allowed claims or started blank.
 */
import { parseSize } from '@fb/shared/content-kit';
import { type NextRequest, NextResponse } from 'next/server';
import { kitSettings, offerOpen, partnerLink, presentItem, writeWithAi } from '@/lib/content-kit';
import { aiMessage, createInput, partnerOptions, usage, wordingFor } from '@/lib/content-kit-partner';
import { offeredLanguages } from '@/lib/languages';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const offered = async () => ['en', ...(await offeredLanguages())];

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.content.use' });
  if ('response' in me) return me.response;
  const { id, brandId, country } = me.affiliate;
  const kit = await kitSettings(prisma, brandId);
  if (!kit.enabled) return NextResponse.json({ open: false });
  // For the menu: only whether it is open
  if (request.nextUrl.searchParams.has('brief')) return NextResponse.json({ open: true });
  const [link, rows, used, languages] = await Promise.all([
    partnerLink(prisma, brandId, id),
    prisma.contentItem.findMany({
      where: { affiliateId: id, removedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    usage(prisma, id),
    offered(),
  ]);
  return NextResponse.json({
    open: true,
    country,
    link,
    used,
    ...partnerOptions(kit, languages),
    items: rows.map((r) => presentItem(r, kit, link)),
  });
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.content.use' });
  if ('response' in me) return me.response;
  const parsed = createInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose what to make' }, { status: 400 });
  const p = parsed.data;
  const { id, brandId } = me.affiliate;
  const kit = await kitSettings(prisma, brandId);
  if (!kit.enabled) return NextResponse.json({ error: 'The content kit is not open' }, { status: 403 });
  const kind = kit.kinds.find((k) => k.key === p.kind && k.enabled);
  if (!kind) return NextResponse.json({ error: 'Choose a kind of content', field: 'kind' }, { status: 400 });
  if (!(await offered()).includes(p.language) || !wordingFor(kit, p.language, p.country))
    return NextResponse.json(
      { error: 'There is no risk wording for this language yet; ask your manager', field: 'language' },
      { status: 400 },
    );
  if (p.offerKey && !offerOpen(kit.offers.find((o) => o.key === p.offerKey)))
    return NextResponse.json({ error: 'Choose one of the offers', field: 'offerKey' }, { status: 400 });
  const template =
    kind.type === 'banner'
      ? (kit.templates.find((t) => t.key === p.templateKey && t.active) ??
        kit.templates.find((t) => t.active))
      : null;
  const size = kind.type === 'banner' ? (parseSize(p.size, kit.sizes) ?? kit.sizes[0] ?? null) : null;
  if (kind.type === 'banner' && (!template || !size))
    return NextResponse.json({ error: 'Choose one of the banner templates' }, { status: 400 });
  const used = await usage(prisma, id);
  if (used.made >= kit.dailyLimit)
    return NextResponse.json({ error: `You can make up to ${kit.dailyLimit} pieces a day` }, { status: 429 });
  if (p.ai && used.ai >= kit.aiDailyLimit)
    return NextResponse.json(
      { error: `You can ask the AI to write up to ${kit.aiDailyLimit} times a day` },
      { status: 429 },
    );
  const link = await partnerLink(prisma, brandId, id);
  const userId = request.headers.get('x-user-id');
  let words = { headline: '', text: '', cta: '' };
  let aiRunId: string | null = null;
  if (p.ai) {
    const r = await writeWithAi(prisma, {
      brandId,
      affiliateId: id,
      userId,
      kit,
      kind,
      language: p.language,
      country: p.country ?? null,
      offerKey: p.offerKey ?? null,
      toneKey: p.tone ?? null,
      link,
    });
    if (!r.ok) return NextResponse.json({ error: aiMessage(r.status), aiStatus: r.status }, { status: 422 });
    words = r.words;
    aiRunId = r.runId;
  }
  const item = await prisma.contentItem.create({
    data: {
      brandId,
      affiliateId: id,
      userId,
      kind: kind.key,
      type: kind.type,
      language: p.language,
      country: p.country ?? null,
      offerKey: p.offerKey ?? null,
      tone: p.tone ?? null,
      templateKey: template?.key ?? null,
      size: size ? `${size.w}x${size.h}` : null,
      body: words.text,
      headline: kind.type === 'banner' ? words.headline : null,
      cta: kind.type === 'banner' ? words.cta : null,
      aiRunId,
    },
  });
  return NextResponse.json({ item: presentItem(item, kit, link) }, { status: 201 });
}
