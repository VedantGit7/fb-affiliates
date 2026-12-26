/**
 * The brand of a request or job (ROL-4). A database query runs when it is awaited, not when it is
 * made, so the helpers must await it while their brand is current.
 */
import { describe, expect, it } from 'vitest';
import { brandInContext, withBrand, withoutBrand } from './brand-context';

/** Like a Prisma query: does nothing until awaited, then notes the brand current at that moment */
const lazyQuery = (): PromiseLike<string | null> => ({
  // biome-ignore lint/suspicious/noThenProperty: a stand-in for Prisma's lazy query
  then: (ok, bad) => Promise.resolve(brandInContext()).then(ok, bad),
});

describe('brand context', () => {
  it('runs a lazy query in the brand given', async () => {
    expect(await withBrand('b2', lazyQuery)).toBe('b2');
    expect(await withBrand('b2', () => withoutBrand(lazyQuery))).toBeNull();
    expect(await withoutBrand(() => withBrand('b3', lazyQuery))).toBe('b3');
  });
  it('leaves the brand of the caller as it was', async () => {
    await withBrand('outer', async () => {
      await withoutBrand(lazyQuery);
      expect(brandInContext()).toBe('outer');
    });
    expect(brandInContext()).toBeNull();
  });
});
