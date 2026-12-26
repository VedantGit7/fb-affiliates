import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStaffPermission } from '@fb/shared/permissions';
import { describe, expect, it } from 'vitest';
import { ADMIN_PAGE_PERMISSIONS, adminPagePermission } from './admin-access';
import {
  PERMISSIONS_HEADER,
  requirePermission,
  STAFF_ROLE_HEADER,
  staffContext,
  USER_ID_HEADER,
} from './permissions';

const appDir = fileURLToPath(new URL('../app', import.meta.url));

function walk(dir: string, name: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name), name) : e.name === name ? [join(dir, e.name)] : [],
  );
}

function req(headers: Record<string, string>) {
  return new Request('http://localhost/api/admin/x', { headers });
}

describe('requirePermission', () => {
  it('answers 401 without a verified user and 403 without the permission', async () => {
    expect(requirePermission(req({}), 'payouts.view')?.status).toBe(401);
    const forbidden = requirePermission(
      req({ [USER_ID_HEADER]: 'u1', [STAFF_ROLE_HEADER]: 'analyst', [PERMISSIONS_HEADER]: 'payouts.view' }),
      'payouts.approve',
    );
    expect(forbidden?.status).toBe(403);
    expect(await forbidden?.json()).toMatchObject({ code: 'FORBIDDEN', permission: 'payouts.approve' });
    expect(
      requirePermission(
        req({
          [USER_ID_HEADER]: 'u1',
          [STAFF_ROLE_HEADER]: 'finance',
          [PERMISSIONS_HEADER]: 'payouts.view,payouts.approve',
        }),
        'payouts.approve',
      ),
    ).toBeNull();
    // The role name alone grants nothing: only the permissions the proxy resolved
    expect(
      requirePermission(req({ [USER_ID_HEADER]: 'u1', [STAFF_ROLE_HEADER]: 'super_admin' }), 'payouts.view')
        ?.status,
    ).toBe(403);
  });

  it('staffContext needs both a user and a staff role', () => {
    expect(staffContext(req({ [USER_ID_HEADER]: 'u1', [STAFF_ROLE_HEADER]: 'support_lead' }))).toEqual({
      userId: 'u1',
      staffRole: 'support_lead',
    });
    expect(staffContext(req({ [USER_ID_HEADER]: 'u1' }))).toBeNull();
  });
});

describe('every admin API handler checks a permission first (SEC-8)', () => {
  const routes = walk(join(appDir, 'api', 'admin'), 'route.ts');

  it('finds the admin routes', () => {
    expect(routes.length).toBeGreaterThan(30);
  });

  for (const file of routes) {
    it(relative(appDir, file).replaceAll('\\', '/'), () => {
      const src = readFileSync(file, 'utf8');
      // Handlers, and the inner handlers that withAudit(...) wraps (handlePOST, ...)
      const handlers = [
        ...src.matchAll(/(?:export async function|async function handle) ?(GET|POST|PUT|PATCH|DELETE)\(/g),
        ...src.matchAll(/^(?:export )?(?:async )?function (retired)\(/gm),
      ];
      expect(handlers.length).toBeGreaterThan(0);
      for (const h of handlers) {
        // The first statement of the handler body must be the permission check
        const body = src.slice(src.indexOf('{', src.indexOf(')', h.index + h[0].length)) + 1);
        const first = body.trimStart().split('\n')[0];
        expect(first, `${h[1]} must start with requirePermission`).toMatch(
          /^const denied = requirePermission\(\w+, '([a-z_.]+)'\);$/,
        );
        const perm = first.match(/'([a-z_.]+)'/)?.[1] ?? '';
        expect(isStaffPermission(perm), `${perm} is not in the catalogue`).toBe(true);
      }
    });
  }
});

describe('admin pages', () => {
  it('every back-office page has a permission', () => {
    const pages = walk(join(appDir, 'admin'), 'page.tsx').map(
      (f) =>
        `/${relative(appDir, f)
          .replaceAll('\\', '/')
          .replace(/\/?page\.tsx$/, '')}`,
    );
    expect(pages.length).toBeGreaterThan(10);
    for (const page of pages) expect(adminPagePermission(page), page).not.toBeNull();
    for (const perm of Object.values(ADMIN_PAGE_PERMISSIONS)) expect(isStaffPermission(perm)).toBe(true);
  });

  it('matches the longest prefix on whole path segments', () => {
    expect(adminPagePermission('/admin')).toBe('dashboard.view');
    expect(adminPagePermission('/admin/partners/abc')).toBe('affiliates.view');
    expect(adminPagePermission('/admin/program-settings')).toBe('settings.view');
    expect(adminPagePermission('/admin/plans')).toBe('plans.view');
    expect(adminPagePermission('/admin/payouts/')).toBe('payouts.view');
    expect(adminPagePermission('/affiliate')).toBeNull();
  });
});
