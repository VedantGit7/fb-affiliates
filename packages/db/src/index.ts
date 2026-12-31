import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client';

export * from './generated/prisma/client';

export function createPrismaClient(connectionString = process.env.DATABASE_URL): PrismaClient {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set');
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

/** The first brand (created by migration 0003). Every brand_id column defaults to it. */
export const DEFAULT_BRAND_ID = 'fb';

const brandSource = globalThis as unknown as { __fbBrandSource?: () => string | null | undefined };

/**
 * Where the brand being worked in comes from (ROL-4): the web server registers its request brand.
 * Shared packages use `workingBrand()` where a brand is not given; without a source (the worker,
 * scripts) that is the first brand.
 */
export function setBrandSource(fn: () => string | null | undefined) {
  brandSource.__fbBrandSource = fn;
}

export const workingBrand = (): string => brandSource.__fbBrandSource?.() ?? DEFAULT_BRAND_ID;

export { BRAND_TABLES, brandScoped, brandWhere, CrossBrandError, INSTALLATION, THROUGH } from './brand-scope';
export {
  hitRateLimit,
  peekRateLimit,
  pruneRateLimits,
  pruneSignInEvents,
  type RateLimitResult,
  type RateLimitRule,
} from './rate-limit';
export { staffScopeWhere } from './staff-scope';
