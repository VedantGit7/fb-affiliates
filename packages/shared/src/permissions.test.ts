import { describe, expect, it } from 'vitest';
import {
  AFFILIATE_ROLES,
  ALL_AFFILIATE_PERMISSIONS,
  ALL_STAFF_PERMISSIONS,
  CAMPAIGN_LIMITED,
  type CustomStaffRole,
  customRoleProblem,
  hasPermission,
  isAffiliatePermission,
  isStaffPermission,
  isStaffRole,
  MEMBER_DEFAULT,
  MEMBER_GRANTABLE,
  memberPermissions,
  ownerPermissions,
  permissionsOf,
  type RoleDefinition,
  resolvePermissions,
  resolveStaffPermissions,
  roleRequires2fa,
  STAFF_ROLES,
} from './permissions';

describe('permission catalogue', () => {
  it('uses area.action names, with no overlap between staff and affiliate permissions', () => {
    for (const p of [...ALL_STAFF_PERMISSIONS, ...ALL_AFFILIATE_PERMISSIONS]) {
      expect(p).toMatch(/^[a-z_]+(\.[a-z_]+)+$/);
    }
    for (const p of ALL_STAFF_PERMISSIONS) expect(isAffiliatePermission(p)).toBe(false);
    for (const p of ALL_AFFILIATE_PERMISSIONS) expect(isStaffPermission(p)).toBe(false);
  });

  it('keeps staff and affiliate roles apart (ROL-2)', () => {
    for (const role of Object.values(STAFF_ROLES)) {
      for (const p of permissionsOf(role.key)) expect(isStaffPermission(p)).toBe(true);
    }
    for (const role of Object.values(AFFILIATE_ROLES)) {
      for (const p of permissionsOf(role.key)) expect(isAffiliatePermission(p)).toBe(true);
    }
  });

  it('every staff role can use the back office and must have 2FA (ROL-5)', () => {
    for (const role of Object.values(STAFF_ROLES)) {
      expect(hasPermission(role.key, 'account.self')).toBe(true);
      expect(roleRequires2fa(role.key)).toBe(true);
    }
  });

  it('only the super admin can manage staff or settings', () => {
    const withStaff = Object.values(STAFF_ROLES).filter((r) => hasPermission(r.key, 'staff.manage'));
    const withSettings = Object.values(STAFF_ROLES).filter((r) => hasPermission(r.key, 'settings.manage'));
    expect(withStaff.map((r) => r.key)).toEqual(['super_admin']);
    expect(withSettings.map((r) => r.key)).toEqual(['super_admin']);
  });

  it('super admin has every staff permission', () => {
    expect(permissionsOf('super_admin').size).toBe(ALL_STAFF_PERMISSIONS.length);
  });

  it('analyst can look, export and ask the AI but never change anything', () => {
    const analyst = permissionsOf('analyst');
    for (const p of analyst) {
      // Asking the AI about a report reads, like a report; it changes nothing (AI-2)
      expect(p === 'account.self' || p === 'reports.export' || p === 'ai.ask' || p.endsWith('.view')).toBe(
        true,
      );
    }
    expect(analyst.has('payouts.view')).toBe(true);
    expect(analyst.has('payouts.approve')).toBe(false);
    expect(analyst.has('staff.view')).toBe(false); // excluded
  });

  it('separates duties: finance pays but does not manage affiliates; managers cannot pay', () => {
    expect(hasPermission('finance', 'payouts.execute')).toBe(true);
    expect(hasPermission('finance', 'affiliates.approve')).toBe(false);
    expect(hasPermission('finance', 'referrals.view')).toBe(true);
    expect(hasPermission('finance', 'referrals.manage')).toBe(false);
    expect(hasPermission('finance', 'settings.manage')).toBe(false);
    expect(hasPermission('affiliate_manager', 'payouts.approve')).toBe(false);
    expect(hasPermission('affiliate_manager', 'payouts.execute')).toBe(false);
    expect(hasPermission('marketing', 'commissions.view')).toBe(false);
    expect(hasPermission('risk', 'fraud.review')).toBe(true);
  });

  it('affiliate owner includes everything a sub-user has, plus money and team', () => {
    const owner = permissionsOf('affiliate_owner');
    for (const p of permissionsOf('affiliate_sub_user')) expect(owner.has(p)).toBe(true);
    expect(owner.size).toBe(ALL_AFFILIATE_PERMISSIONS.length);
    expect(hasPermission('affiliate_sub_user', 'portal.payouts.request')).toBe(false);
    expect(hasPermission('affiliate_sub_user', 'portal.users.manage')).toBe(false);
  });

  it('unknown or missing roles grant nothing', () => {
    expect(permissionsOf('ADMIN').size).toBe(0);
    expect(permissionsOf(null).size).toBe(0);
    expect(permissionsOf('__proto__').size).toBe(0);
    expect(isStaffRole('__proto__')).toBe(false);
    expect(isStaffRole('finance')).toBe(true);
  });
});

describe('resolvePermissions', () => {
  const base = { kind: 'staff', label: 'x', description: 'x', requires2fa: true } as const;

  it('merges included roles, then applies excludes', () => {
    const roles: Record<string, RoleDefinition> = {
      a: { ...base, key: 'a', permissions: ['payouts.view', 'payouts.approve'] },
      b: { ...base, key: 'b', permissions: ['reports.view'], includes: ['a'], excludes: ['payouts.approve'] },
    };
    expect([...resolvePermissions('b', roles)].sort()).toEqual(['payouts.view', 'reports.view']);
  });

  it('rejects include cycles, unknown includes and cross-kind includes', () => {
    expect(() =>
      resolvePermissions('a', {
        a: { ...base, key: 'a', permissions: [], includes: ['b'] },
        b: { ...base, key: 'b', permissions: [], includes: ['a'] },
      }),
    ).toThrow(/cycle/);
    expect(() =>
      resolvePermissions('a', { a: { ...base, key: 'a', permissions: [], includes: ['nope'] } }),
    ).toThrow(/unknown role/);
    expect(() =>
      resolvePermissions('a', {
        a: { ...base, key: 'a', permissions: [], includes: ['p'] },
        p: { ...base, kind: 'affiliate', key: 'p', permissions: ['portal.dashboard.view'] },
      }),
    ).toThrow(/cannot include/);
  });
});

describe('custom staff roles (ROL-1 editor)', () => {
  const role = (r: Partial<CustomStaffRole> & { key: string }): CustomStaffRole => ({
    label: r.key,
    permissions: [],
    includes: [],
    excludes: [],
    ...r,
  });

  it('includes built-in and custom roles and removes excluded permissions', () => {
    const support = role({
      key: 'support',
      includes: ['analyst'],
      excludes: ['reports.export'],
      permissions: ['affiliates.login_as'],
    });
    const lead = role({ key: 'support_lead', includes: ['support'], permissions: ['affiliates.manage'] });
    const p = resolveStaffPermissions('support_lead', [support, lead]);
    expect(p.has('payouts.view')).toBe(true); // from analyst
    expect(p.has('affiliates.login_as')).toBe(true);
    expect(p.has('affiliates.manage')).toBe(true);
    expect(p.has('reports.export')).toBe(false); // excluded below
    expect(p.has('staff.view')).toBe(false); // analyst excludes it
    expect(resolveStaffPermissions('super_admin', []).size).toBe(ALL_STAFF_PERMISSIONS.length);
    expect(resolveStaffPermissions('nobody', [support]).size).toBe(0);
  });

  it('refuses bad keys, unknown permissions, missing includes and cycles', () => {
    expect(customRoleProblem(role({ key: 'Bad Key', permissions: ['audit.view'] }), [])).toMatch(/key/);
    expect(customRoleProblem(role({ key: 'finance', permissions: ['audit.view'] }), [])).toMatch(/built-in/);
    expect(customRoleProblem(role({ key: 'x1', permissions: ['portal.links.manage'] }), [])).toMatch(
      /Unknown permission/,
    );
    expect(customRoleProblem(role({ key: 'x1', includes: ['ghost'] }), [])).toMatch(/Unknown role/);
    const a = role({ key: 'role_a', includes: ['role_b'], permissions: ['audit.view'] });
    const b = role({ key: 'role_b', includes: ['role_a'], permissions: ['audit.view'] });
    expect(customRoleProblem(b, [a])).toMatch(/circle/);
    expect(customRoleProblem(role({ key: 'empty' }), [])).toMatch(/no permissions/);
    expect(customRoleProblem(role({ key: 'ok_role', includes: ['finance'] }), [])).toBeNull();
  });

  it('a broken stored role grants nothing instead of failing', () => {
    const a = role({ key: 'role_a', includes: ['role_b'], permissions: ['audit.view'] });
    const b = role({ key: 'role_b', includes: ['role_a'], permissions: ['audit.view'] });
    expect(resolveStaffPermissions('role_a', [a, b]).size).toBe(0);
  });
});

describe('partner team members (PRT-13)', () => {
  it('members never get money or account permissions', () => {
    const owner = ownerPermissions();
    for (const p of [
      'portal.payouts.request',
      'portal.payout_methods.manage',
      'portal.profile.manage',
      'portal.users.manage',
      'portal.compliance.manage',
    ] as const) {
      expect(owner.has(p)).toBe(true);
      expect(MEMBER_GRANTABLE.includes(p)).toBe(false);
      expect(memberPermissions([p], true).has(p)).toBe(false);
    }
    for (const p of MEMBER_DEFAULT) expect(MEMBER_GRANTABLE.includes(p)).toBe(true);
  });

  it('a member limited to some campaigns keeps only links, creatives and reports', () => {
    const limited = memberPermissions(MEMBER_GRANTABLE, false);
    expect([...limited].sort()).toEqual([...CAMPAIGN_LIMITED].sort());
    expect(memberPermissions(MEMBER_GRANTABLE, true).size).toBe(MEMBER_GRANTABLE.length);
  });
});
