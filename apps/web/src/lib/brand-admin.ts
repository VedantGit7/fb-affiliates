/**
 * Brands and business units (ROL-4): what staff may change about a brand, and the unit tree.
 *
 * Everything about a brand is editable: its name, whether it is open, its portal and tracking
 * addresses, base currency (until money is recorded in it), the countries partners may join
 * from, who sends its emails, its colour and logo, the names of its unit levels and whether
 * partners of other brands may join it. Plans, agreements and company details live on their own
 * screens, which work in the brand chosen in the header.
 */
import { z } from 'zod';
import { withBrand, withoutBrand } from './brand-context';
import { prisma } from './prisma';

export const MAX_UNIT_DEPTH = 6;
export const JOIN_POLICIES = ['off', 'apply', 'auto'] as const;

const host = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => v.replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
  .refine((v) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{2,5})?$/.test(v), {
    message: 'An address is a host name, like partners.example.com',
  });
const optional = <T extends z.ZodTypeAny>(t: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), t.nullable());

export const brandTheme = z
  .object({
    primaryColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'A colour is # and six hex digits, like #1d4ed8')
      .optional(),
    logoUrl: z
      .url('The logo is the address of an image')
      .refine((v) => v.startsWith('https://') || v.startsWith('/'), 'The logo address starts with https://')
      .optional(),
  })
  .strict();
export type BrandTheme = z.infer<typeof brandTheme>;

export const brandInput = z
  .object({
    name: z.string().trim().min(1, 'Give the brand a name').max(80, 'A name is at most 80 characters'),
    isActive: z.boolean(),
    domain: optional(host),
    trackingDomain: optional(host),
    baseCurrency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, 'A currency is three letters, like USD'),
    countries: z
      .array(
        z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]{2}$/, 'Countries are two-letter codes, like DE'),
      )
      .max(250),
    senderName: optional(z.string().trim().max(80, 'The sender name is at most 80 characters')),
    senderEmail: optional(z.email('The sender is an email address').max(200)),
    replyTo: optional(z.email('Replies go to an email address').max(200)),
    joinFromOtherBrands: z.enum(JOIN_POLICIES),
    unitLevels: z
      .array(z.string().trim().min(1, 'Name every level').max(40, 'A level name is at most 40 characters'))
      .max(MAX_UNIT_DEPTH, `At most ${MAX_UNIT_DEPTH} levels`),
    theme: brandTheme,
  })
  .partial()
  .strict();
export type BrandInput = z.infer<typeof brandInput>;

export const newBrandInput = z.object({
  id: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,19}$/, 'The ID is 2–20 lowercase letters, digits or dashes'),
  name: z.string().trim().min(1, 'Give the brand a name').max(80),
  baseCurrency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'A currency is three letters, like USD'),
});

export const brandSelect = {
  id: true,
  name: true,
  isActive: true,
  domain: true,
  trackingDomain: true,
  baseCurrency: true,
  countries: true,
  senderName: true,
  senderEmail: true,
  replyTo: true,
  joinFromOtherBrands: true,
  unitLevels: true,
  theme: true,
  createdAt: true,
} as const;

/** The level names, as stored (a list of strings); anything else reads as none. */
export function unitLevels(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** What a level is called: its name, else "Level n". */
export const levelName = (levels: string[], depth: number) => levels[depth] ?? `Level ${depth + 1}`;

export function readTheme(value: unknown): BrandTheme {
  const r = brandTheme.safeParse(value ?? {});
  return r.success ? r.data : {};
}

/** Money is recorded in the brand: its base currency can no longer change. */
export async function brandHasMoney(brandId: string): Promise<boolean> {
  return withBrand(brandId, async () => {
    const [ledger, commissions] = await Promise.all([
      prisma.ledgerEntry.count({ where: { brandId }, take: 1 }),
      prisma.commission.count({ where: { brandId }, take: 1 }),
    ]);
    return ledger + commissions > 0;
  });
}

export interface UnitRow {
  id: string;
  parentId: string | null;
  name: string;
  sortOrder: number;
}

/** Depth of each unit (0 for the top), and whether moving `id` under `parentId` makes a loop. */
export function unitDepths(units: UnitRow[]): Map<string, number> {
  const byId = new Map(units.map((u) => [u.id, u]));
  const depth = new Map<string, number>();
  const of = (id: string, seen = new Set<string>()): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    const u = byId.get(id);
    if (!u?.parentId || seen.has(id) || !byId.has(u.parentId)) return depth.set(id, 0).get(id) as number;
    seen.add(id);
    const d = of(u.parentId, seen) + 1;
    depth.set(id, d);
    return d;
  };
  for (const u of units) of(u.id);
  return depth;
}

/** The unit and every unit below it. */
export function subtree(units: UnitRow[], id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const u of units)
      if (u.parentId && out.has(u.parentId) && !out.has(u.id)) {
        out.add(u.id);
        grew = true;
      }
  }
  return out;
}

/** How deep the tree below a unit goes (0 when it has no units below it). */
export function heightBelow(units: UnitRow[], id: string): number {
  const kids = units.filter((u) => u.parentId === id);
  return kids.length ? 1 + Math.max(...kids.map((k) => heightBelow(units, k.id))) : 0;
}

/** Every brand with its settings, how many partners it has and whether its currency is fixed. */
export async function listBrands() {
  const brands = await prisma.brand.findMany({ select: brandSelect, orderBy: { createdAt: 'asc' } });
  // Across brands: how many partners each has
  const counts = await withoutBrand(() =>
    prisma.affiliate.groupBy({ by: ['brandId'], _count: { _all: true } }),
  );
  const n = new Map(counts.map((c) => [c.brandId, c._count._all]));
  return Promise.all(
    brands.map(async (b) => ({
      ...b,
      unitLevels: unitLevels(b.unitLevels),
      theme: readTheme(b.theme),
      partners: n.get(b.id) ?? 0,
      currencyLocked: await brandHasMoney(b.id),
    })),
  );
}

export const unitName = z
  .string()
  .trim()
  .min(1, 'Give the unit a name')
  .max(80, 'A name is at most 80 characters');

/** The unit tree of a brand, with each unit's level name and how many partners are in it. */
export async function unitView(brandId: string) {
  const [brand, units, counts] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { name: true, unitLevels: true } }),
    prisma.businessUnit.findMany({
      select: { id: true, parentId: true, name: true, sortOrder: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
    prisma.affiliate.groupBy({ by: ['businessUnitId'], _count: { _all: true } }),
  ]);
  const levels = unitLevels(brand.unitLevels);
  const depth = unitDepths(units);
  const n = new Map(counts.map((c) => [c.businessUnitId, c._count._all]));
  return {
    brand: { id: brandId, name: brand.name },
    levels,
    units: units.map((u) => ({
      ...u,
      depth: depth.get(u.id) ?? 0,
      level: levelName(levels, depth.get(u.id) ?? 0),
      partners: n.get(u.id) ?? 0,
    })),
    withoutUnit: n.get(null) ?? 0,
  };
}
