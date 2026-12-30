/**
 * The custom-role cache (6.69): a read that started before a role changed must not be kept after
 * the change, or a new role has no permissions for up to 30 seconds.
 */
import { describe, expect, it, vi } from 'vitest';

const reads: ((rows: unknown[]) => void)[] = [];
const findMany = vi.fn(() => new Promise<unknown[]>((ok) => reads.push(ok)));
vi.mock('@/lib/prisma', () => ({ prisma: { staffRole: { findMany } } }));
const { customRoles, forgetCustomRoles } = await import('./access');

const role = (key: string) => ({
  key,
  label: key,
  description: null,
  permissions: [],
  includes: [],
  excludes: [],
});

describe('custom role cache', () => {
  it('does not keep a read that a change overtook', async () => {
    const early = customRoles();
    // A role is made while that read is under way
    forgetCustomRoles();
    reads.shift()?.([role('old')]);
    expect(await early).toEqual([role('old')]);
    // The next call reads again and sees the new role
    const next = customRoles();
    reads.shift()?.([role('old'), role('new')]);
    expect((await next).map((r) => r.key)).toEqual(['old', 'new']);
    // That one is kept
    expect((await customRoles()).map((r) => r.key)).toEqual(['old', 'new']);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
