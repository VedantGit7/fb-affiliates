/**
 * The public partner marketplace (MKP-1), on the server: what visitors may see, what staff edit,
 * and what a signed-in partner can do from a listing. The rules (addresses, texts, filters, what
 * is hidden and why) are in @fb/shared/public-marketplace; this file reads and writes the tables.
 *
 * Nothing reaches a visitor unless `hiddenBecause` says it may: the directory, each page, the
 * sitemap and the pictures all go through `visibleListings`.
 */
import { readStatuses } from '@fb/shared/offers';
import {
  categoriesProblem,
  DIRECTORY_TEXTS,
  FILTERS,
  hiddenBecause,
  LISTING_KINDS,
  LISTING_TEXTS,
  pick,
  readCategories,
  slugProblem,
  textsProblem,
} from '@fb/shared/public-marketplace';
import { z } from 'zod';
import { withBrand } from './brand-context';
import { deleteCreativeFile } from './creative-files';
import { prisma } from './prisma';

// ─── Settings ─────────────────────────────────────────────────────────

/** The settings of a brand's directory; staff have saved nothing yet: off, empty */
export async function marketplaceSettings(brandId: string) {
  const s = await prisma.marketplaceSettings.findUnique({ where: { brandId } });
  return {
    published: s?.published ?? false,
    texts: (s?.texts ?? {}) as Record<string, Record<string, string>>,
    categories: readCategories(s?.categories),
    filters: (s?.filters ?? ['search', 'kind', 'category']).filter((f) =>
      (FILTERS as readonly string[]).includes(f),
    ),
    imageKey: s?.imageKey ?? null,
    updatedAt: s?.updatedAt ?? null,
  };
}

const textsOf = (spec: Parameters<typeof textsProblem>[1]) =>
  z.unknown().superRefine((v, ctx) => {
    const p = textsProblem(v, spec);
    if (p) ctx.addIssue({ code: 'custom', message: p });
  });

export const settingsInput = z
  .object({
    published: z.boolean(),
    texts: textsOf(DIRECTORY_TEXTS),
    categories: z.unknown().superRefine((v, ctx) => {
      const p = categoriesProblem(v);
      if (p) ctx.addIssue({ code: 'custom', message: p });
    }),
    filters: z.array(z.enum(FILTERS)).max(FILTERS.length),
  })
  .strict();

/** Listings that name a category staff removed lose it, so filters never offer an empty one */
export async function saveSettings(brandId: string, input: z.infer<typeof settingsInput>) {
  const categories = readCategories(input.categories);
  const keys = categories.map((c) => c.key);
  const data = {
    published: input.published,
    texts: input.texts as object,
    categories: categories as unknown as object,
    filters: [...new Set(input.filters)],
  };
  await prisma.$transaction(async (tx) => {
    await tx.marketplaceSettings.upsert({ where: { brandId }, create: { brandId, ...data }, update: data });
    const stale = await tx.marketplaceListing.findMany({
      where: { brandId, NOT: { categories: { isEmpty: true } } },
      select: { id: true, categories: true },
    });
    for (const l of stale) {
      const kept = l.categories.filter((c) => keys.includes(c));
      if (kept.length !== l.categories.length)
        await tx.marketplaceListing.update({ where: { id: l.id }, data: { categories: kept } });
    }
  });
}

// ─── Listings ─────────────────────────────────────────────────────────

export const listingInput = z
  .object({
    kind: z.enum(LISTING_KINDS),
    offerId: z.string().min(1).max(40).nullish(),
    targetBrandId: z.string().min(1).max(40).nullish(),
    slug: z.string().superRefine((v, ctx) => {
      const p = slugProblem(v);
      if (p) ctx.addIssue({ code: 'custom', message: p });
    }),
    published: z.boolean(),
    texts: textsOf(LISTING_TEXTS),
    categories: z.array(z.string().max(30)).max(10),
    showCountries: z.boolean(),
  })
  .strict();
export type ListingInput = z.infer<typeof listingInput>;

export class MarketplaceError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** What a listing points at must exist and be listable; its address and target are its own */
async function checkListing(brandId: string, input: ListingInput, id: string | null) {
  const { categories } = await marketplaceSettings(brandId);
  const unknown = input.categories.find((c) => !categories.some((k) => k.key === c));
  if (unknown) throw new MarketplaceError(`There is no category ${unknown}`);
  if (!pick(input.texts, 'title', 'en')) throw new MarketplaceError('Give the listing a title in English');
  if (input.kind === 'offer') {
    if (!input.offerId || input.targetBrandId) throw new MarketplaceError('Choose the offer');
    const offer = await prisma.offer.findFirst({
      where: { id: input.offerId, brandId },
      select: { id: true },
    });
    if (!offer) throw new MarketplaceError('Offer not found', 404);
  } else {
    if (!input.targetBrandId || input.offerId) throw new MarketplaceError('Choose the brand');
    const brand = await prisma.brand.findUnique({ where: { id: input.targetBrandId }, select: { id: true } });
    if (!brand) throw new MarketplaceError('Brand not found', 404);
    if (brand.id === brandId) throw new MarketplaceError('This is the brand the marketplace belongs to');
  }
  const clash = await prisma.marketplaceListing.findFirst({
    where: {
      brandId,
      NOT: id ? { id } : undefined,
      OR: [
        { slug: input.slug },
        input.offerId ? { offerId: input.offerId } : { targetBrandId: input.targetBrandId },
      ],
    },
    select: { slug: true },
  });
  if (clash)
    throw new MarketplaceError(
      clash.slug === input.slug
        ? `Another listing has the address ${input.slug}`
        : `This ${input.kind} is listed already`,
      409,
    );
}

const listingData = (input: ListingInput) => ({
  kind: input.kind,
  offerId: input.kind === 'offer' ? (input.offerId ?? null) : null,
  targetBrandId: input.kind === 'brand' ? (input.targetBrandId ?? null) : null,
  slug: input.slug,
  published: input.published,
  texts: input.texts as object,
  categories: [...new Set(input.categories)],
  showCountries: input.showCountries,
});

export async function createListing(brandId: string, input: ListingInput) {
  await checkListing(brandId, input, null);
  const last = await prisma.marketplaceListing.aggregate({ where: { brandId }, _max: { position: true } });
  return prisma.marketplaceListing.create({
    data: { brandId, ...listingData(input), position: (last._max.position ?? -1) + 1 },
  });
}

export async function changeListing(brandId: string, id: string, input: ListingInput) {
  const was = await prisma.marketplaceListing.findFirst({ where: { id, brandId } });
  if (!was) throw new MarketplaceError('Listing not found', 404);
  await checkListing(brandId, input, id);
  const now = await prisma.marketplaceListing.update({ where: { id }, data: listingData(input) });
  return { was, now };
}

/** Staff's order: every listing of the brand, each once */
export async function orderListings(brandId: string, ids: string[]) {
  const all = await prisma.marketplaceListing.findMany({ where: { brandId }, select: { id: true } });
  if (ids.length !== all.length || new Set(ids).size !== ids.length || !all.every((l) => ids.includes(l.id)))
    throw new MarketplaceError('Give every listing once, in the new order');
  await prisma.$transaction(
    ids.map((id, position) => prisma.marketplaceListing.update({ where: { id }, data: { position } })),
  );
}

/** A picture's file goes only when nothing else shows it (files are shared by their contents) */
export async function dropMarketplacePicture(key: string | null) {
  if (!key) return;
  const [a, b, c, d] = await Promise.all([
    prisma.marketplaceListing.count({ where: { imageKey: key } }),
    prisma.marketplaceSettings.count({ where: { imageKey: key } }),
    prisma.creative.count({ where: { fileKey: key } }),
    prisma.competition.count({ where: { imageKey: key } }),
  ]);
  if (!a && !b && !c && !d) await deleteCreativeFile(key);
}

// ─── What visitors may see ────────────────────────────────────────────

const listingInclude = {
  offer: {
    select: {
      id: true,
      name: true,
      status: true,
      visibility: true,
      joining: true,
      questions: true,
      countries: true,
      portalTexts: true,
      advertiser: { select: { status: true } },
    },
  },
  targetBrand: { select: { id: true, name: true, isActive: true, joinFromOtherBrands: true } },
} as const;

async function activeAdvertiserStatuses(brandId: string) {
  const n = await prisma.networkSettings.findUnique({
    where: { brandId },
    select: { advertiserStatuses: true },
  });
  return new Set(
    readStatuses(n?.advertiserStatuses)
      .filter((s) => s.active)
      .map((s) => s.key),
  );
}

type Row = Awaited<ReturnType<typeof listingsWithTargets>>[number];
const listingsWithTargets = (brandId: string) =>
  prisma.marketplaceListing.findMany({
    where: { brandId },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    include: listingInclude,
  });

/** Every listing with why it is hidden (null: shown); staff see these, visitors only the shown */
export async function listingsOf(brandId: string) {
  const [settings, rows, active] = await Promise.all([
    marketplaceSettings(brandId),
    listingsWithTargets(brandId),
    activeAdvertiserStatuses(brandId),
  ]);
  return {
    settings,
    rows: rows.map((r) => ({
      ...r,
      hidden: hiddenBecause({
        published: r.published,
        directoryPublished: settings.published,
        kind: r.kind,
        offer: r.offer && {
          status: r.offer.status,
          visibility: r.offer.visibility,
          advertiserActive: active.has(r.offer.advertiser.status),
        },
        targetBrand: r.targetBrand,
      }),
    })),
  };
}

/** What a card or page shows of a listing, in a language */
function presentListing(r: Row, lang: string) {
  const offerTexts = (r.offer?.portalTexts ?? {}) as Record<string, unknown>;
  const title =
    pick(r.texts, 'title', lang) ||
    pick(offerTexts, 'title', lang) ||
    r.offer?.name ||
    r.targetBrand?.name ||
    '';
  const summary = pick(r.texts, 'summary', lang) || pick(offerTexts, 'description', lang).slice(0, 300);
  return {
    kind: r.kind as 'brand' | 'offer',
    slug: r.slug,
    title,
    summary,
    body: pick(r.texts, 'body', lang),
    seoTitle: pick(r.texts, 'seoTitle', lang) || title,
    seoDescription: pick(r.texts, 'seoDescription', lang) || summary.slice(0, 170),
    categories: r.categories,
    countries: r.kind === 'offer' && r.showCountries ? (r.offer?.countries ?? []) : null,
    picture: r.imageKey ? `/partners/picture/${r.id}` : null,
    updatedAt: r.updatedAt,
  };
}
export type PublicListing = ReturnType<typeof presentListing>;

/** The directory a visitor sees: null when staff have not published it */
export const publicDirectory = (brandId: string, lang: string) =>
  withBrand(brandId, async () => {
    const { settings, rows } = await listingsOf(brandId);
    if (!settings.published) return null;
    return {
      title: pick(settings.texts, 'title', lang),
      intro: pick(settings.texts, 'intro', lang),
      seoTitle: pick(settings.texts, 'seoTitle', lang) || pick(settings.texts, 'title', lang),
      seoDescription: pick(settings.texts, 'seoDescription', lang),
      picture: settings.imageKey ? '/partners/picture/directory' : null,
      filters: settings.filters,
      categories: settings.categories.map((c) => ({ key: c.key, label: pick({ l: c.label }, 'l', lang) })),
      listings: rows.filter((r) => !r.hidden).map((r) => presentListing(r, lang)),
      updatedAt: settings.updatedAt,
    };
  });

/** One page a visitor may see, with what it points at; null when it is not shown */
export const publicListing = (brandId: string, slug: string, lang: string) =>
  withBrand(brandId, async () => {
    if (slugProblem(slug)) return null;
    const { rows, settings } = await listingsOf(brandId);
    const r = rows.find((x) => x.slug === slug && !x.hidden);
    if (!r) return null;
    return {
      listing: presentListing(r, lang),
      categories: settings.categories
        .filter((c) => r.categories.includes(c.key))
        .map((c) => pick({ l: c.label }, 'l', lang)),
      offer: r.offer && {
        id: r.offer.id,
        joining: r.offer.joining,
        visibility: r.offer.visibility,
        hasQuestions: Array.isArray(r.offer.questions) && r.offer.questions.length > 0,
      },
      targetBrand: r.targetBrand && { id: r.targetBrand.id, name: r.targetBrand.name },
    };
  });

/** The picture of a shown listing, or of a published directory; null otherwise */
export const publicPicture = (brandId: string, id: string) =>
  withBrand(brandId, async () => {
    const { settings, rows } = await listingsOf(brandId);
    if (id === 'directory')
      return settings.published && settings.imageKey
        ? {
            key: settings.imageKey,
            type: (await prisma.marketplaceSettings.findUnique({ where: { brandId } }))?.imageType,
          }
        : null;
    const r = rows.find((x) => x.id === id && !x.hidden);
    return r?.imageKey ? { key: r.imageKey, type: r.imageType } : null;
  });

// ─── A signed-in partner on a listing ─────────────────────────────────

export type PartnerOnListing =
  | { state: 'visitor' }
  | { state: 'not_partner' }
  | { state: 'waiting' }
  | { state: 'can_promote' | 'joined' | 'pending' | 'rejected' | 'can_apply' | 'answer_in_portal' }
  | { state: 'member' | 'can_join' | 'join_waiting' };

/**
 * What the person looking at a listing may do: apply or join with one click when signed in as a
 * partner of this brand, else sign in or become a partner.
 */
export async function partnerOnListing(
  userId: string | null,
  brandId: string,
  page: NonNullable<Awaited<ReturnType<typeof publicListing>>>,
): Promise<PartnerOnListing> {
  if (!userId) return { state: 'visitor' };
  const own = await withBrand(brandId, () =>
    prisma.affiliate.findFirst({ where: { userId, brandId }, select: { id: true, status: true } }),
  );
  if (!own) return { state: 'not_partner' };
  if (own.status !== 'ACTIVE') return { state: 'waiting' };
  if (page.offer) {
    const o = page.offer;
    if (o.joining === 'OPEN' && o.visibility === 'PUBLIC') return { state: 'can_promote' };
    const [access, app] = await withBrand(brandId, () =>
      Promise.all([
        prisma.offerAccess.findUnique({
          where: { offerId_affiliateId: { offerId: o.id, affiliateId: own.id } },
        }),
        prisma.offerApplication.findUnique({
          where: { offerId_affiliateId: { offerId: o.id, affiliateId: own.id } },
          select: { status: true },
        }),
      ]),
    );
    if (access) return { state: 'joined' };
    if (app?.status === 'PENDING') return { state: 'pending' };
    if (o.hasQuestions) return { state: 'answer_in_portal' };
    return { state: app?.status === 'REJECTED' ? 'rejected' : 'can_apply' };
  }
  if (page.targetBrand) {
    const target = page.targetBrand.id;
    const there = await withBrand(target, () =>
      prisma.affiliate.findFirst({ where: { userId, brandId: target }, select: { status: true } }),
    );
    if (there) return { state: there.status === 'ACTIVE' ? 'member' : 'join_waiting' };
    return { state: 'can_join' };
  }
  return { state: 'visitor' };
}
