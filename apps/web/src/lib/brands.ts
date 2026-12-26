/**
 * The brands of this installation (ROL-4), and which one a request is about. Read often (every
 * request), changed rarely: kept for 15 seconds and forgotten when staff change a brand.
 */
import { DEFAULT_BRAND_ID, type PrismaClient } from '@fb/db';

export interface BrandSummary {
  id: string;
  name: string;
  domain: string | null;
  trackingDomain: string | null;
  isActive: boolean;
  joinFromOtherBrands: string;
}

/** The cookie that keeps the brand chosen with the brand switch (back office and portal). */
export const BRAND_COOKIE = 'fb_brand';

const g = globalThis as unknown as { __fbBrands?: { at: number; list: BrandSummary[] } };

export async function brandList(db: PrismaClient): Promise<BrandSummary[]> {
  if (g.__fbBrands && Date.now() - g.__fbBrands.at < 15_000) return g.__fbBrands.list;
  const list = await db.brand.findMany({
    select: {
      id: true,
      name: true,
      domain: true,
      trackingDomain: true,
      isActive: true,
      joinFromOtherBrands: true,
    },
    orderBy: { createdAt: 'asc' },
  });
  g.__fbBrands = { at: Date.now(), list };
  return list;
}

export function forgetBrands() {
  g.__fbBrands = undefined;
}

const hostOf = (h: string | null | undefined) =>
  (h ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[:/].*$/, '');

/** The brand whose portal address this is, if any. */
export function brandForHost(list: BrandSummary[], host: string | null): BrandSummary | null {
  const h = hostOf(host);
  return (h && list.find((b) => hostOf(b.domain) === h)) || null;
}

/** The brands a staff member may work in: those listed, or every brand when none are. */
export function staffBrands(list: BrandSummary[], allowed: string[]): BrandSummary[] {
  return allowed.length ? list.filter((b) => allowed.includes(b.id)) : list;
}

/**
 * The brand of a request. In the back office: the brand switch, if the staff member may work in
 * it, else the first brand they may. Elsewhere: the brand of the portal address, else the one the
 * person chose, else the first brand.
 */
export function resolveBrand(
  list: BrandSummary[],
  opts: { area: 'admin' | 'other'; host: string | null; cookie: string | undefined; staffAllowed?: string[] },
): string {
  if (opts.area === 'admin') {
    const mine = staffBrands(list, opts.staffAllowed ?? []);
    return mine.find((b) => b.id === opts.cookie)?.id ?? mine[0]?.id ?? DEFAULT_BRAND_ID;
  }
  const byHost = brandForHost(list, opts.host);
  if (byHost) return byHost.id;
  return list.find((b) => b.id === opts.cookie && b.isActive)?.id ?? list[0]?.id ?? DEFAULT_BRAND_ID;
}
