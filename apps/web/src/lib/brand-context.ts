/**
 * The brand being worked in (ROL-4), for the database client: while one is current, every query
 * on a brand's table only reaches that brand (`brandScoped` in @fb/db). The guards make the
 * request's brand current (`requirePermission`, `requireAffiliate`, `workInBrand`); jobs that go
 * through brands run each one with `withBrand`, and work across brands with `withoutBrand`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { DEFAULT_BRAND_ID, setBrandSource } from '@fb/db';

const g = globalThis as unknown as { __fbBrandContext?: AsyncLocalStorage<{ brandId: string | null }> };
if (!g.__fbBrandContext) g.__fbBrandContext = new AsyncLocalStorage<{ brandId: string | null }>();
const store = g.__fbBrandContext;

/** The brand current for this request or job; null when none is (no filtering). */
export const brandInContext = (): string | null => store.getStore()?.brandId ?? null;

/** The brand to work in: the current one, else the first brand (scripts, one-brand jobs). */
export const brandNow = (): string => brandInContext() ?? DEFAULT_BRAND_ID;

// Shared packages (emails, alerts, stats) work in the same brand when none is given
setBrandSource(brandInContext);

/** Makes a brand current for the rest of this request (called by the guards, synchronously). */
export function enterBrand(brandId: string) {
  store.enterWith({ brandId });
}

/**
 * Runs `fn` in one brand. Awaited inside: a database query runs when it is awaited, not when it
 * is made, so `withBrand(id, () => prisma.x.findMany())` must await it while the brand is current.
 */
export const withBrand = <T>(brandId: string, fn: () => T | PromiseLike<T>): Promise<T> =>
  store.run({ brandId }, async () => await fn());

/** Runs `fn` across every brand: for work on the installation (brands, staff, sign-in). */
export const withoutBrand = <T>(fn: () => T | PromiseLike<T>): Promise<T> =>
  store.run({ brandId: null }, async () => await fn());
