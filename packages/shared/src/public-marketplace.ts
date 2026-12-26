/**
 * The public partner marketplace (MKP-1): a directory anyone can read, without signing in, of
 * the programme, the brands partners may join and the network offers staff publish. Staff write
 * every text and choose every picture, address, category, filter and the order; nothing is shown
 * that staff have not published.
 *
 * Server and browser both use this file: nothing here needs Node.
 */
import { textIn } from './offers';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Where the directory lives; each listing is at `/partners/<its address>` */
export const MARKETPLACE_PATH = '/partners';

// ─── Texts ─────────────────────────────────────────────────────────────

/** The directory's own texts, per language: what the page says and what search engines read */
export const DIRECTORY_TEXTS = {
  title: { max: 120, label: 'Heading' },
  intro: { max: 2000, label: 'Introduction' },
  seoTitle: { max: 70, label: 'Title for search engines' },
  seoDescription: { max: 170, label: 'Description for search engines' },
} as const;
export type DirectoryText = keyof typeof DIRECTORY_TEXTS;

/** A listing's texts, per language */
export const LISTING_TEXTS = {
  title: { max: 120, label: 'Title' },
  summary: { max: 300, label: 'Summary (on the card)' },
  body: { max: 5000, label: 'Page text' },
  seoTitle: { max: 70, label: 'Title for search engines' },
  seoDescription: { max: 170, label: 'Description for search engines' },
} as const;
export type ListingText = keyof typeof LISTING_TEXTS;

type TextSpec = Record<string, { max: number; label: string }>;

/** `{ key: { en, es } }`: languages are two letters; each text within its length */
export function textsProblem(v: unknown, spec: TextSpec): string | null {
  if (!isObj(v)) return 'Give the texts';
  for (const [key, t] of Object.entries(v)) {
    const s = spec[key];
    if (!s) return `There is no text ${key}`;
    if (!isObj(t)) return `${s.label}: give it per language`;
    for (const [lang, text] of Object.entries(t)) {
      if (!/^[a-z]{2}$/.test(lang)) return `${s.label}: ${lang} is not a language`;
      if (typeof text !== 'string') return `${s.label}: give it as text`;
      if (text.length > s.max) return `${s.label}: at most ${s.max} characters`;
    }
  }
  return null;
}

/** A text in the visitor's language, else English, else empty */
export const pick = (texts: unknown, key: string, language: string) =>
  isObj(texts) ? textIn(texts[key], language) : '';

// ─── Addresses ─────────────────────────────────────────────────────────

export const SLUG_MAX = 80;
/** Lower-case letters, digits and single hyphens, not at either end */
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Addresses the directory uses itself */
export const RESERVED_SLUGS = new Set(['picture', 'pictures', 'apply', 'search', 'sitemap', 'api', 'new']);

export function slugProblem(slug: unknown): string | null {
  if (typeof slug !== 'string' || !slug) return 'Give the page an address';
  if (slug.length > SLUG_MAX) return `The address is at most ${SLUG_MAX} characters`;
  if (!SLUG.test(slug)) return 'The address takes lower-case letters, digits and hyphens between them';
  if (RESERVED_SLUGS.has(slug)) return `The address ${slug} is taken by the directory itself`;
  return null;
}

/** An address made from a title: "Funded Challenge 50K" → "funded-challenge-50k" */
export function slugFrom(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

// ─── Categories and filters ────────────────────────────────────────────

export interface Category {
  key: string;
  label: Record<string, string>;
}
export const MAX_CATEGORIES = 30;
const KEY = /^[a-z0-9][a-z0-9_-]{0,29}$/;

export function categoriesProblem(v: unknown): string | null {
  if (!Array.isArray(v)) return 'Give the categories as a list';
  if (v.length > MAX_CATEGORIES) return `At most ${MAX_CATEGORIES} categories`;
  const seen = new Set<string>();
  for (const [i, c] of v.entries()) {
    if (!isObj(c) || typeof c.key !== 'string' || !KEY.test(c.key))
      return `Category ${i + 1}: its key takes lower-case letters, digits, - and _ (at most 30)`;
    if (seen.has(c.key)) return `Category ${i + 1}: the key ${c.key} is used twice`;
    seen.add(c.key);
    if (!isObj(c.label) || !textIn(c.label, 'en')) return `Category ${i + 1}: give its name in English`;
    if (Object.values(c.label).some((s) => typeof s !== 'string' || s.length > 60))
      return `Category ${i + 1}: a name is at most 60 characters`;
  }
  return null;
}

export const readCategories = (v: unknown): Category[] =>
  Array.isArray(v) ? (v.filter((c) => isObj(c) && typeof c.key === 'string') as unknown as Category[]) : [];

/** The filters a visitor may use; staff choose which are shown */
export const FILTERS = ['search', 'kind', 'category', 'country'] as const;
export type Filter = (typeof FILTERS)[number];
export const FILTER_LABELS: Record<Filter, string> = {
  search: 'Search by words',
  kind: 'Brands or offers',
  category: 'Category',
  country: 'Country the offer takes',
};

// ─── Listings ─────────────────────────────────────────────────────────

export const LISTING_KINDS = ['brand', 'offer'] as const;
export type ListingKind = (typeof LISTING_KINDS)[number];

/** What a visitor filters by; each part optional */
export interface DirectoryQuery {
  q?: string | null;
  kind?: string | null;
  category?: string | null;
  country?: string | null;
}

export interface PublicCard {
  kind: ListingKind;
  slug: string;
  title: string;
  summary: string;
  categories: string[];
  /** The offer's countries, when staff show them; empty: every country */
  countries: string[] | null;
}

/** The cards a query keeps, in staff's order (the list comes ordered) */
export function filterCards<C extends PublicCard>(
  cards: C[],
  q: DirectoryQuery,
  shown: readonly string[],
): C[] {
  const on = (f: Filter) => shown.includes(f);
  const words = on('search')
    ? (q.q ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 1)
        .slice(0, 8)
    : [];
  const country = on('country') ? (q.country ?? '').toUpperCase() : '';
  return cards.filter(
    (c) =>
      (!on('kind') || !q.kind || c.kind === q.kind) &&
      (!on('category') || !q.category || c.categories.includes(q.category)) &&
      (!country || (c.kind === 'offer' && (!c.countries?.length || c.countries.includes(country)))) &&
      words.every((w) => `${c.title} ${c.summary}`.toLowerCase().includes(w)),
  );
}

/**
 * Why a listing is not shown to visitors, or null when it is. The page, the directory, the
 * sitemap and the pictures all ask this, so nothing unpublished leaks by one of them.
 */
export function hiddenBecause(l: {
  published: boolean;
  directoryPublished: boolean;
  kind: string;
  offer?: { status: string; visibility: string; advertiserActive?: boolean } | null;
  targetBrand?: { isActive: boolean; joinFromOtherBrands: string } | null;
}): string | null {
  if (!l.directoryPublished) return 'The marketplace is not published';
  if (!l.published) return 'Not published';
  if (l.kind === 'offer') {
    if (!l.offer) return 'The offer is gone';
    if (l.offer.status !== 'ACTIVE') return 'The offer is not active';
    if (l.offer.visibility !== 'PUBLIC') return 'The offer is private';
    if (l.offer.advertiserActive === false) return 'The advertiser is not active';
    return null;
  }
  if (l.kind === 'brand') {
    if (!l.targetBrand) return 'The brand is gone';
    if (!l.targetBrand.isActive) return 'The brand is closed';
    if (l.targetBrand.joinFromOtherBrands === 'off') return 'Partners may not join the brand';
    return null;
  }
  return 'Unknown kind';
}
