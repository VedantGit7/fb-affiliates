/**
 * The partner's links (SPEC PRT-4): default link, what the link builder needs (where links may
 * land), short links, and results per campaign, short link and sub-ID for a period; with the
 * landing-page catalogue (MKT-4, TRK-10) and UTM templates (BEY-8) for the builder. Links use the
 * partner's own tracking domain once it is active (BEY-9). POST makes a short link from the
 * builder's choices.
 */
import { addDays, dayStart, localDay } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createShortLink,
  directLink,
  linkParams,
  linkResults,
  linkSettings,
  SUB_ID_KEYS,
  shortLinkUrl,
  trackingLink,
} from '@/lib/links';
import { partnerTrackerUrl } from '@/lib/marketing';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const period = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  /** The last N days, today included */
  days: z.coerce.number().int().min(1).max(731).optional(),
  sub: z.enum(SUB_ID_KEYS).default('s1'),
});

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const p = period.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!p.success) return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: me.affiliate.id },
    select: { referralCode: true },
  });
  const zone = await reportTimeZone(prisma, me.affiliate.brandId);
  const settings = await linkSettings(prisma, me.affiliate.brandId);
  settings.trackerUrl = await partnerTrackerUrl(prisma, me.affiliate.id, settings.trackerUrl);
  const [results, landingPages, utmTemplates] = await Promise.all([
    linkResults(prisma, me.affiliate.id, {
      from: p.data.from
        ? dayStart(p.data.from, zone)
        : p.data.days
          ? dayStart(addDays(localDay(new Date(), zone), 1 - p.data.days), zone)
          : undefined,
      to: p.data.to ? dayStart(addDays(p.data.to, 1), zone) : undefined,
      subId: p.data.sub,
    }),
    prisma.landingPage.findMany({
      where: { brandId: me.affiliate.brandId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        url: true,
        description: true,
        language: true,
        countries: true,
        product: { select: { name: true } },
      },
    }),
    prisma.utmTemplate.findMany({
      where: { brandId: me.affiliate.brandId, OR: [{ affiliateId: null }, { affiliateId: me.affiliate.id }] },
      orderBy: [{ affiliateId: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        source: true,
        medium: true,
        campaign: true,
        term: true,
        content: true,
        affiliateId: true,
      },
    }),
  ]);
  return NextResponse.json({
    landingPages,
    utmTemplates: utmTemplates.map(({ affiliateId, ...t }) => ({ ...t, mine: affiliateId !== null })),
    referralCode: a.referralCode,
    refParam: settings.refParam,
    defaultLink: trackingLink(settings.trackerUrl, a.referralCode),
    directLink: directLink(settings, a.referralCode),
    trackerUrl: settings.trackerUrl,
    landingUrl: settings.landingUrl,
    allowedHosts: settings.allowedHosts,
    ...results,
    // A team member limited to some campaigns sees only those (PRT-13)
    ...(me.campaignIds && {
      campaigns: results.campaigns.filter((c) => c.id && me.campaignIds?.includes(c.id)),
      subIds: { ...results.subIds, rows: [] },
    }),
    shortLinks: results.shortLinks
      .filter((s) => !me.campaignIds || (s.campaign && me.campaignIds.includes(s.campaign.id)))
      .map((s) => ({ ...s, url: shortLinkUrl(settings.trackerUrl, s.code) })),
    campaignLimited: !!me.campaignIds,
  });
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const parsed = linkParams
    .extend({ name: z.string().trim().max(80).optional() })
    .safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  if (me.campaignIds) {
    const c = parsed.data.campaign
      ? await prisma.campaign.findFirst({
          where: { affiliateId: me.affiliate.id, key: parsed.data.campaign, id: { in: me.campaignIds } },
          select: { id: true },
        })
      : null;
    if (!c) return NextResponse.json({ error: 'Choose one of the campaigns you work on' }, { status: 403 });
  }
  const made = await createShortLink(prisma, me.affiliate.id, parsed.data);
  if ('error' in made) return NextResponse.json({ error: made.error }, { status: 400 });
  const settings = await linkSettings(prisma, me.affiliate.brandId);
  const trackerUrl = await partnerTrackerUrl(prisma, me.affiliate.id, settings.trackerUrl);
  return NextResponse.json(
    { id: made.id, code: made.code, url: shortLinkUrl(trackerUrl, made.code) },
    { status: 201 },
  );
}
