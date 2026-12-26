/**
 * One offer (NET-2, NET-5): details, landing pages per language, the link pattern, countries,
 * caps, visibility and the partners let into a private offer, and its goals with both payouts.
 */
import { readPortalTexts, readQuestions, readShows } from '@fb/shared/offers';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { linkSettings } from '@/lib/links';
import {
  audit,
  bad,
  conversionTotals,
  firstIssue,
  LINK_MACROS,
  money2,
  offerInput,
  presentGoal,
} from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

const FIELDS = [
  'advertiserId',
  'categoryId',
  'name',
  'description',
  'status',
  'visibility',
  'countries',
  'linkPattern',
  'fallbackUrl',
  'dailyCap',
  'monthlyCap',
  'monthlyBudgetCents',
  'holdDays',
] as const;

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const o = await prisma.offer.findUnique({
    where: { id },
    include: {
      advertiser: { select: { id: true, name: true } },
      landingPages: { orderBy: { language: 'asc' } },
      goals: {
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        include: { _count: { select: { conversions: true } } },
      },
      applications: {
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
        include: {
          affiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
        },
      },
      access: {
        orderBy: { createdAt: 'asc' },
        include: {
          affiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
        },
      },
    },
  });
  if (!o) return bad('Offer not found', 404);
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const [advertisers, categories, rows, brand] = await Promise.all([
    prisma.advertiser.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.offerCategory.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    }),
    prisma.networkConversion.findMany({ where: { offerId: id, occurredAt: { gte: monthStart } } }),
    prisma.brand.findUniqueOrThrow({
      where: { id: brandNow() },
      select: { baseCurrency: true, trackingDomain: true, commissionHoldDays: true },
    }),
  ]);
  return NextResponse.json({
    currency: brand.baseCurrency,
    brandHoldDays: brand.commissionHoldDays,
    trackingBase: (await linkSettings(prisma)).trackerUrl,
    macros: LINK_MACROS,
    advertisers,
    categories,
    offer: {
      id: o.id,
      advertiser: o.advertiser,
      advertiserId: o.advertiserId,
      categoryId: o.categoryId,
      name: o.name,
      description: o.description,
      status: o.status,
      visibility: o.visibility,
      countries: o.countries,
      linkPattern: o.linkPattern,
      fallbackUrl: o.fallbackUrl,
      dailyCap: o.dailyCap,
      monthlyCap: o.monthlyCap,
      monthlyBudget: money2(o.monthlyBudgetCents),
      holdDays: o.holdDays,
      landingPages: o.landingPages.map((p) => ({ language: p.language, url: p.url })),
      // The marketplace (NET-3)
      joining: o.joining,
      portalTexts: readPortalTexts(o.portalTexts),
      shows: readShows(o.shows),
      questions: readQuestions(o.questions),
      applications: o.applications.map((a) => ({
        id: a.id,
        status: a.status,
        createdAt: a.createdAt,
        partner: { id: a.affiliate.id, referralCode: a.affiliate.referralCode, name: a.affiliate.user.name },
      })),
      goals: o.goals.map((g) => ({ ...presentGoal(g), used: g._count.conversions > 0 })),
      access: o.access.map((a) => ({
        affiliateId: a.affiliate.id,
        referralCode: a.affiliate.referralCode,
        name: a.affiliate.user.name,
      })),
    },
    month: conversionTotals(rows),
  });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.offer.findUnique({ where: { id }, include: { landingPages: true } });
  if (!before) return bad('Offer not found', 404);
  const parsed = offerInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const { monthlyBudget, landingPages, ...rest } = parsed.data;
  if (!(await prisma.advertiser.findUnique({ where: { id: rest.advertiserId }, select: { id: true } })))
    return bad('Pick one of the advertisers');
  if (rest.categoryId && !(await prisma.offerCategory.findUnique({ where: { id: rest.categoryId } })))
    return bad('Pick one of the categories');
  if (
    rest.advertiserId !== before.advertiserId &&
    (await prisma.networkConversion.count({ where: { offerId: id } }))
  )
    return bad('The offer has results already, so it stays with its advertiser', 409);
  const next: Record<string, unknown> = {
    ...rest,
    categoryId: rest.categoryId ?? null,
    countries: rest.countries ?? before.countries,
    linkPattern: rest.linkPattern ?? before.linkPattern,
    monthlyBudgetCents: monthlyBudget ?? null,
  };
  const old = before as unknown as Record<string, unknown>;
  const changed = FIELDS.filter((k) => JSON.stringify(next[k] ?? null) !== JSON.stringify(old[k] ?? null));
  const pagesBefore = before.landingPages
    .map((p) => ({ language: p.language, url: p.url }))
    .sort((a, b) => a.language.localeCompare(b.language));
  const pagesAfter = landingPages
    ? [...landingPages].sort((a, b) => a.language.localeCompare(b.language))
    : null;
  const pagesChanged = !!pagesAfter && JSON.stringify(pagesAfter) !== JSON.stringify(pagesBefore);
  if (!changed.length && !pagesChanged) return NextResponse.json({ ok: true, changed: [] });
  await prisma.$transaction(async (tx) => {
    if (changed.length)
      await tx.offer.update({
        where: { id },
        data: Object.fromEntries(changed.map((k) => [k, next[k] ?? null])),
      });
    if (pagesChanged && pagesAfter) {
      await tx.offerLandingPage.deleteMany({ where: { offerId: id } });
      if (pagesAfter.length)
        await tx.offerLandingPage.createMany({ data: pagesAfter.map((p) => ({ ...p, offerId: id })) });
    }
  });
  await audit(
    request,
    'network.offer.update',
    'offer',
    id,
    {
      ...Object.fromEntries(changed.map((k) => [k, old[k] ?? null])),
      ...(pagesChanged && { landingPages: pagesBefore }),
    },
    {
      ...Object.fromEntries(changed.map((k) => [k, next[k] ?? null])),
      ...(pagesChanged && { landingPages: pagesAfter }),
    },
  );
  return NextResponse.json({ ok: true, changed: [...changed, ...(pagesChanged ? ['landingPages'] : [])] });
}
