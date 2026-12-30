/**
 * Access and accounts against the running app (step 2.10): the roles editor (ROL-1), staff data
 * scope (ROL-3), signing in as a partner (ADM-6), signing people out (ADM-11) and partner team
 * members with their own permissions and campaigns (PRT-13).
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanup,
  createTestApiKey,
  createTestUser,
  prisma,
  setPartnerStatus,
  trackUser,
} from '../helpers/db';
import { BASE_URL, uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';

const roleKeys: string[] = [];
afterAll(async () => {
  await prisma.user.updateMany({ where: { staffRole: { in: roleKeys } }, data: { staffRole: null } });
  await prisma.staffRole.deleteMany({ where: { key: { in: roleKeys } } });
  await cleanup();
});

const since = () => new Date(Date.now() - 5_000);
const key = (p: string) => {
  const k = `t_${p}_${randomBytes(3).toString('hex')}`;
  roleKeys.push(k);
  return k;
};

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;

async function partner(country = 'DE') {
  const p = await createTestUser({ role: 'AFFILIATE' });
  await prisma.affiliate.update({ where: { id: p.affiliate!.id }, data: { country } });
  const client = new TestClient();
  expect((await client.signIn(p.email, p.password)).status).toBe(200);
  return { ...p, id: p.affiliate!.id, client };
}

beforeAll(async () => {
  [admin, analyst] = await Promise.all([signInStaff('super_admin'), signInStaff('analyst')]);
});

describe('roles editor (ROL-1)', () => {
  it('builds a role from another, leaving out a permission, and enforces it', async () => {
    const k = key('viewer');
    const made = await admin.client.request('/api/admin/team/roles', {
      json: {
        key: k,
        label: 'Viewer without payments',
        description: 'Analyst, but no payments',
        permissions: [],
        includes: ['analyst'],
        excludes: ['payouts.view'],
      },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const list = await admin.client.request('/api/admin/team/roles');
    const role = list.body.roles.find((r: { key: string }) => r.key === k);
    expect(role.permissions).toContain('affiliates.view');
    expect(role.permissions).not.toContain('payouts.view');
    expect(await prisma.auditLog.count({ where: { action: 'staff.role_created', objectId: k } })).toBe(1);

    const holder = await signInStaff(k);
    expect((await holder.client.request('/api/admin/dashboard')).status).toBe(200);
    const pay = await holder.client.request('/api/admin/payments');
    expect(pay.status).toBe(403);
    expect(pay.body.permission).toBe('payouts.view');
    const me = await holder.client.request('/api/auth/me');
    expect(me.body.user.staffRoleLabel).toBe('Viewer without payments');

    // A role that is held cannot be deleted
    expect((await admin.client.request(`/api/admin/team/roles/${k}`, { method: 'DELETE' })).status).toBe(409);
  });

  it('refuses a circle of roles, unknown permissions and changes by people without staff.manage', async () => {
    const a = key('a');
    const b = key('b');
    expect(
      (
        await admin.client.request('/api/admin/team/roles', {
          json: { key: a, label: 'A', permissions: ['dashboard.view'], includes: [], excludes: [] },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await admin.client.request('/api/admin/team/roles', {
          json: { key: b, label: 'B', permissions: [], includes: [a], excludes: [] },
        })
      ).status,
    ).toBe(201);
    const circle = await admin.client.request(`/api/admin/team/roles/${a}`, {
      method: 'PATCH',
      json: { key: a, label: 'A', permissions: ['dashboard.view'], includes: [b], excludes: [] },
    });
    expect(circle.status).toBe(400);
    expect(circle.body.error).toMatch(/circle/i);
    const unknown = await admin.client.request('/api/admin/team/roles', {
      json: { key: key('x'), label: 'X', permissions: ['nope.nothing'], includes: [], excludes: [] },
    });
    expect(unknown.status).toBe(400);
    const denied = await analyst.client.request('/api/admin/team/roles', {
      json: { key: key('y'), label: 'Y', permissions: ['dashboard.view'], includes: [], excludes: [] },
    });
    expect(denied.status).toBe(403);
    // B includes A, so A cannot go while B exists
    expect((await admin.client.request(`/api/admin/team/roles/${a}`, { method: 'DELETE' })).status).toBe(409);
    expect((await admin.client.request(`/api/admin/team/roles/${b}`, { method: 'DELETE' })).status).toBe(200);
    expect((await admin.client.request(`/api/admin/team/roles/${a}`, { method: 'DELETE' })).status).toBe(200);
  });

  it('will not change a built-in role', async () => {
    const res = await admin.client.request('/api/admin/team/roles/analyst', {
      method: 'PATCH',
      json: { key: 'analyst', label: 'Mine', permissions: [], includes: [], excludes: [] },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe('data scope (ROL-3)', () => {
  let manager: Staff;
  let colleague: Staff;
  let mine: Awaited<ReturnType<typeof partner>>;
  let theirs: Awaited<ReturnType<typeof partner>>;
  let nobodys: Awaited<ReturnType<typeof partner>>;
  const team = `T-${randomBytes(3).toString('hex')}`;

  beforeAll(async () => {
    [manager, colleague] = await Promise.all([
      signInStaff('affiliate_manager'),
      signInStaff('affiliate_manager'),
    ]);
    [mine, theirs, nobodys] = await Promise.all([partner('BR'), partner('DE'), partner('BR')]);
    await prisma.affiliate.update({ where: { id: mine.id }, data: { managerId: manager.user.id } });
    await prisma.affiliate.update({ where: { id: theirs.id }, data: { managerId: colleague.user.id } });
    for (const s of [manager, colleague])
      expect(
        (
          await admin.client.request('/api/admin/team', {
            method: 'PATCH',
            json: { id: s.user.id, staffTeam: team, dataScope: 'ASSIGNED' },
          })
        ).status,
      ).toBe(200);
  });

  const listed = async (s: Staff) => {
    const res = await s.client.request('/api/admin/affiliates?pageSize=200&sort=createdAt&dir=desc');
    expect(res.status).toBe(200);
    return new Set((res.body.rows ?? res.body.affiliates ?? []).map((r: { id: string }) => r.id));
  };

  it('assigned only: their own partners, and nothing else is found', async () => {
    const ids = await listed(manager);
    expect(ids.has(mine.id)).toBe(true);
    expect(ids.has(theirs.id)).toBe(false);
    expect(ids.has(nobodys.id)).toBe(false);
    expect((await manager.client.request(`/api/admin/affiliates/${mine.id}`)).status).toBe(200);
    expect((await manager.client.request(`/api/admin/affiliates/${theirs.id}`)).status).toBe(404);
    expect((await manager.client.request(`/api/admin/affiliates/${theirs.id}/access`)).status).toBe(404);
    // Lists filtered by a partner outside the scope come back empty
    const c = await manager.client.request(`/api/admin/commissions?affiliateId=${theirs.id}`);
    expect(c.status).toBe(200);
    expect(c.body.commissions ?? c.body.rows ?? []).toHaveLength(0);
    // Batch actions refuse partners outside the scope
    const batch = await manager.client.request('/api/admin/affiliates/batch', {
      json: { action: 'addTag', affiliateIds: [mine.id, theirs.id], tag: 'x' },
    });
    expect(batch.status).toBe(404);
  });

  it('team: the partners of everyone in the same team', async () => {
    await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: manager.user.id, dataScope: 'TEAM' },
    });
    const ids = await listed(manager);
    expect(ids.has(mine.id)).toBe(true);
    expect(ids.has(theirs.id)).toBe(true);
    expect(ids.has(nobodys.id)).toBe(false);
  });

  it('countries narrow any scope', async () => {
    await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: manager.user.id, dataScope: 'ALL', scopeCountries: ['BR'] },
    });
    const ids = await listed(manager);
    expect(ids.has(mine.id)).toBe(true);
    expect(ids.has(nobodys.id)).toBe(true);
    expect(ids.has(theirs.id)).toBe(false);
  });

  it('programme-wide work needs every partner', async () => {
    const res = await manager.client.request('/api/admin/plans/simulate', { json: {} });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('DATA_SCOPE');
    await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: manager.user.id, dataScope: 'ALL', scopeCountries: [] },
    });
    expect((await listed(manager)).has(theirs.id)).toBe(true);
  });

  it('staff cannot change their own scope', async () => {
    const res = await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: admin.user.id, dataScope: 'ASSIGNED' },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe('sign in as a partner (ADM-6)', () => {
  it('read-only: sees the portal, changes nothing, and it is audited', async () => {
    const p = await partner();
    const manager = await signInStaff('affiliate_manager');
    const start = await manager.client.request('/api/auth/impersonation/start', {
      json: { affiliateId: p.id, readOnly: true },
    });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const me = await manager.client.request('/api/auth/me');
    expect(me.body.user.id).toBe(p.user.id);
    expect(me.body.user.impersonation).toMatchObject({ readOnly: true });
    expect((await manager.client.request('/api/affiliate/dashboard')).status).toBe(200);
    const write = await manager.client.request('/api/affiliate/campaigns', { json: { key: 'nope' } });
    expect(write.status).toBe(403);
    expect(write.body.code).toBe('IMPERSONATION');
    // The back office is out of reach while signed in as the partner
    expect((await manager.client.request('/api/admin/dashboard')).status).toBe(403);
    expect(
      await prisma.auditLog.count({
        where: { action: 'partner.login_as_started', actorId: manager.user.id, objectId: p.id },
      }),
    ).toBe(1);

    const stop = await manager.client.request('/api/auth/impersonation/stop', { json: {} });
    expect(stop.status).toBe(200);
    expect(stop.body.backTo).toContain(p.id);
    expect((await manager.client.request('/api/auth/me')).body.user.id).toBe(manager.user.id);
    expect((await manager.client.request('/api/admin/dashboard')).status).toBe(200);
    expect(
      await prisma.auditLog.count({ where: { action: 'partner.login_as_ended', actorId: manager.user.id } }),
    ).toBe(1);
  });

  it('full access: can work, every change is logged under the staff member, money stays closed', async () => {
    const p = await partner();
    const start = await admin.client.request('/api/auth/impersonation/start', {
      json: { affiliateId: p.id, readOnly: false },
    });
    expect(start.status).toBe(200);
    const made = await admin.client.request('/api/affiliate/campaigns', {
      json: { key: `imp-${randomBytes(2).toString('hex')}`, name: 'By staff' },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(
      await prisma.auditLog.count({
        where: { action: 'partner.login_as_change', actorId: admin.user.id, objectId: p.user.id },
      }),
    ).toBeGreaterThanOrEqual(1);
    for (const path of [
      '/api/affiliate/payout-accounts',
      '/api/affiliate/payment-request',
      '/api/affiliate/team',
    ])
      expect((await admin.client.request(path, { json: {} })).body.code, path).toBe('IMPERSONATION');
    expect((await admin.client.request('/api/auth/impersonation/stop', { json: {} })).status).toBe(200);
  });

  it('needs the permission, the partner in scope and an active partner', async () => {
    const p = await partner();
    const res = await analyst.client.request('/api/auth/impersonation/start', {
      json: { affiliateId: p.id, readOnly: true },
    });
    expect(res.status).toBe(403);
    const manager = await signInStaff('affiliate_manager');
    // Read-only only: affiliate managers do not have full access
    expect(
      (
        await manager.client.request('/api/auth/impersonation/start', {
          json: { affiliateId: p.id, readOnly: false },
        })
      ).status,
    ).toBe(403);
    await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: manager.user.id, dataScope: 'ASSIGNED' },
    });
    expect(
      (
        await manager.client.request('/api/auth/impersonation/start', {
          json: { affiliateId: p.id, readOnly: true },
        })
      ).status,
    ).toBeGreaterThanOrEqual(403);
    await setPartnerStatus(p.user.id, 'SUSPENDED');
    expect(
      (
        await admin.client.request('/api/auth/impersonation/start', {
          json: { affiliateId: p.id, readOnly: true },
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
  });
});

describe('sign people out (ADM-11)', () => {
  it('ends a partner’s sessions and turns off their API tokens', async () => {
    const p = await partner();
    const { id: keyId } = await createTestApiKey(p.user.id);
    expect((await p.client.request('/api/auth/me')).status).toBe(200);
    const access = await admin.client.request(`/api/admin/affiliates/${p.id}/access`);
    expect(access.body.people[0]).toMatchObject({ owner: true, apiKeys: 1 });
    expect(access.body.people[0].sessions).toBeGreaterThanOrEqual(1);
    const out = await admin.client.request(`/api/admin/affiliates/${p.id}/access`, { method: 'DELETE' });
    expect(out.status).toBe(200);
    expect(out.body.apiKeys).toBe(1);
    expect((await p.client.request('/api/auth/me')).status).toBe(401);
    expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: keyId } })).isActive).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: 'partner.signed_out', objectId: p.id } })).toBe(1);
  });

  it('ends a staff member’s sessions', async () => {
    const other = await signInStaff('analyst');
    const res = await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: other.user.id, signOut: true },
    });
    expect(res.status).toBe(200);
    expect((await other.client.request('/api/admin/dashboard')).status).toBe(401);
    expect(
      await prisma.auditLog.count({ where: { action: 'staff.signed_out', objectId: other.user.id } }),
    ).toBe(1);
  });
});

describe('partner team members (PRT-13)', () => {
  it('invites a member limited to a campaign, who sees and does only that', async () => {
    const owner = await partner();
    const [c1, c2] = await Promise.all(
      ['one', 'two'].map((k) =>
        prisma.campaign.create({
          data: { affiliateId: owner.id, key: `${k}-${randomBytes(2).toString('hex')}`, name: k },
        }),
      ),
    );
    const email = uniqueEmail('member');
    const t0 = since();
    const invited = await owner.client.request('/api/affiliate/team', {
      json: {
        name: 'Team Member',
        email,
        permissions: ['portal.links.manage', 'portal.reports.view', 'portal.payouts.view'],
        allCampaigns: false,
        campaignIds: [c1.id],
      },
    });
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    trackUser(invited.body.member.user.id);
    expect(invited.body.member.invitePending).toBe(true);

    const msg = await waitForEmail(email, t0);
    expect(msg.Subject).toMatch(/invited/i);
    // The link works for the invitation hours (Partners → Invited), not a reset link's hour (6.69)
    const { inviteLinkHours } = await prisma.brand.findUniqueOrThrow({
      where: { id: DEFAULT_BRAND_ID },
      select: { inviteLinkHours: true },
    });
    const [stretched] = await prisma.verification.findMany({
      where: { value: invited.body.member.user.id, identifier: { startsWith: 'reset-password:' } },
    });
    expect(Math.abs(stretched.expiresAt.getTime() - Date.now() - inviteLinkHours * 3_600_000)).toBeLessThan(
      5 * 60_000,
    );
    const link = await linkFromEmail(msg, '/reset-password/');
    const landing = await fetch(link.replace(/^https?:\/\/[^/]+/, BASE_URL), { redirect: 'manual' });
    const target = new URL(landing.headers.get('location') ?? '', BASE_URL);
    expect(target.searchParams.get('invite')).toBe('team');
    const member = new TestClient();
    const password = `member-${randomBytes(6).toString('hex')}`;
    expect(
      (
        await member.request('/api/auth/reset-password', {
          json: { newPassword: password, token: target.searchParams.get('token') },
        })
      ).status,
    ).toBe(200);
    expect((await member.signIn(email, password)).status).toBe(200);

    const me = await member.request('/api/auth/me');
    expect(me.body.user.hasAffiliate).toBe(true);
    expect(me.body.user.teamMemberOf).toBeTruthy();
    // Payouts cannot be given to someone limited to some campaigns
    expect(me.body.user.portalPermissions.sort()).toEqual(['portal.links.manage', 'portal.reports.view']);

    expect((await member.request('/api/affiliate/balance')).status).toBe(403);
    expect((await member.request('/api/affiliate/team')).status).toBe(403);
    expect((await member.request('/api/affiliate/profile')).status).toBe(403);
    const links = await member.request('/api/affiliate/links');
    expect(links.status).toBe(200);
    expect(links.body.campaigns.map((c: { id: string }) => c.id)).toEqual([c1.id]);
    expect((await member.request('/api/affiliate/links', { json: { campaign: c2.key } })).status).toBe(403);
    expect((await member.request('/api/affiliate/links', { json: { campaign: c1.key } })).status).toBe(201);
    expect((await member.request('/api/affiliate/campaigns', { json: { key: 'new-one' } })).status).toBe(403);
    expect((await member.request(`/api/affiliate/links/analytics?campaign=${c2.id}`)).status).toBe(403);
    const options = await member.request('/api/affiliate/reports/options');
    expect(options.body.campaigns.map((c: { id: string }) => c.id)).toEqual([c1.id]);

    // Suspending signs them out at once; removing closes their sign-in
    const id = invited.body.member.id;
    expect(
      (
        await owner.client.request(`/api/affiliate/team/${id}`, {
          method: 'PATCH',
          json: { status: 'SUSPENDED' },
        })
      ).status,
    ).toBe(200);
    expect((await member.request('/api/auth/me')).status).toBe(401);
    expect((await owner.client.request(`/api/affiliate/team/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await prisma.affiliateMember.count({ where: { id } })).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { action: { startsWith: 'partner.team_member' }, objectId: owner.id },
      }),
    ).toBe(3);
  });

  it('refuses an email with an account, another partner’s campaign, and members managing the team', async () => {
    const owner = await partner();
    const other = await partner();
    const taken = await owner.client.request('/api/affiliate/team', {
      json: { name: 'Taken', email: other.email, permissions: ['portal.links.manage'] },
    });
    expect(taken.status).toBe(409);
    const foreign = await prisma.campaign.create({
      data: { affiliateId: other.id, key: 'theirs', name: 'theirs' },
    });
    const bad = await owner.client.request('/api/affiliate/team', {
      json: {
        name: 'X',
        email: uniqueEmail('x'),
        permissions: ['portal.links.manage'],
        allCampaigns: false,
        campaignIds: [foreign.id],
      },
    });
    expect(bad.status).toBe(400);
    // Money and account permissions cannot be given at all
    const money = await owner.client.request('/api/affiliate/team', {
      json: { name: 'Y', email: uniqueEmail('y'), permissions: ['portal.payout_methods.manage'] },
    });
    expect(money.status).toBe(400);
  });
});
