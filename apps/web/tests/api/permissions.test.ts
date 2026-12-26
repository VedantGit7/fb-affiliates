/**
 * Roles and permissions against the running app (SPEC ROL-1, ROL-2, ROL-5, SEC-8).
 * Each staff client below is a real account with 2FA on, signed in through Better Auth.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { BASE_URL, uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';

afterAll(cleanup);

const since = () => new Date(Date.now() - 5_000);

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let superAdmin: Staff;
let analyst: Staff;
let finance: Staff;
let marketing: Staff;

beforeAll(async () => {
  [superAdmin, analyst, finance, marketing] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('analyst'),
    signInStaff('finance'),
    signInStaff('marketing'),
  ]);
});

describe('API permissions', () => {
  it('lets an analyst read but not change anything', async () => {
    expect((await analyst.client.request('/api/admin/payments')).status).toBe(200);
    expect((await analyst.client.request('/api/admin/dashboard')).status).toBe(200);
    const create = await analyst.client.request('/api/admin/payouts', { json: { affiliateId: 'x' } });
    expect(create.status).toBe(403);
    expect(create.body).toMatchObject({ code: 'FORBIDDEN', permission: 'payouts.approve' });
    const settings = await analyst.client.request('/api/admin/settings', { method: 'PUT', json: {} });
    expect(settings.status).toBe(403);
  });

  it('separates duties between finance and marketing', async () => {
    expect((await finance.client.request('/api/admin/payments')).status).toBe(200);
    expect((await finance.client.request('/api/admin/settings', { method: 'PUT', json: {} })).status).toBe(
      403,
    );
    expect((await finance.client.request('/api/admin/resources', { json: {} })).status).toBe(403);
    // Marketing sees payments to sign them off at its stage, but cannot approve them (step 2.7)
    expect((await marketing.client.request('/api/admin/payments')).status).toBe(200);
    const approve = await marketing.client.request('/api/admin/payments', { json: { ids: ['x'] } });
    expect(approve.body).toMatchObject({ code: 'FORBIDDEN', permission: 'payouts.approve' });
    expect((await marketing.client.request('/api/admin/invoices')).status).toBe(403);
    expect((await marketing.client.request('/api/admin/coupons')).status).toBe(200);
    // Batch status changes need affiliates.approve as well as affiliates.manage
    const batch = await marketing.client.request('/api/admin/affiliates/batch', {
      json: { affiliateIds: ['x'], action: 'changeStatus', status: 'ACTIVE' },
    });
    expect(batch.status).toBe(403);
  });

  it('ignores a staff role header sent by the client', async () => {
    const spoof = await analyst.client.request('/api/admin/team', {
      json: { email: uniqueEmail('spoof'), name: 'Spoof', staffRole: 'super_admin' },
      headers: { 'x-user-staff-role': 'super_admin' },
    });
    expect(spoof.status).toBe(403);

    const { email, password } = await createTestUser({ role: 'AFFILIATE' });
    const affiliate = new TestClient();
    await affiliate.signIn(email, password);
    const res = await affiliate.request('/api/admin/dashboard', {
      headers: { 'x-user-role': 'ADMIN', 'x-user-staff-role': 'super_admin' },
    });
    expect(res.status).toBe(403);
  });

  it('refuses a staff account that has no role', async () => {
    const noRole = await signInStaff(null);
    const res = await noRole.client.request('/api/admin/dashboard');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NO_STAFF_ROLE');
  });

  it('reports the role and its permissions at /api/auth/me', async () => {
    const me = await analyst.client.request('/api/auth/me');
    expect(me.body.user.staffRole).toBe('analyst');
    expect(me.body.user.permissions).toContain('payouts.view');
    expect(me.body.user.permissions).not.toContain('payouts.approve');
  });
});

describe('back-office pages', () => {
  it('sends staff back to the dashboard from pages their role cannot open', async () => {
    const page = await marketing.client.request('/admin/invoices');
    expect(page.status).toBe(307);
    expect(page.headers.get('location')).toContain('/admin?denied=%2Fadmin%2Finvoices');
    expect((await marketing.client.request('/admin/coupons')).status).toBe(200);
    expect((await superAdmin.client.request('/admin/team')).status).toBe(200);
  });
});

describe('staff management', () => {
  it('invites a staff member who sets a password from the email, then must turn on 2FA', async () => {
    const email = uniqueEmail('invitee');
    const t = since();
    const invite = await superAdmin.client.request('/api/admin/team', {
      json: { email, name: 'New Finance', staffRole: 'finance' },
    });
    expect(invite.status).toBe(201);
    trackUser(invite.body.member.id);
    expect(invite.body.member).toMatchObject({ staffRole: 'finance', invitePending: true });

    const msg = await waitForEmail(email, t);
    expect(msg.Subject).toMatch(/invited/i);
    const link = await linkFromEmail(msg, '/reset-password/');

    // Following the link lands on the set-password page with a token
    const landing = await fetch(link.replace(/^https?:\/\/[^/]+/, BASE_URL), { redirect: 'manual' });
    const target = new URL(landing.headers.get('location') ?? '', BASE_URL);
    expect(target.pathname).toBe('/reset-password');
    expect(target.searchParams.get('invite')).toBe('1');
    const token = target.searchParams.get('token');
    expect(token).toBeTruthy();

    const c = new TestClient();
    const password = 'invited-staff-pass-1';
    expect(
      (await c.request('/api/auth/reset-password', { json: { newPassword: password, token } })).status,
    ).toBe(200);
    expect((await c.signIn(email, password)).status).toBe(200);
    expect((await c.request('/api/admin/payouts')).body.code).toBe('TWO_FACTOR_REQUIRED');

    const list = await superAdmin.client.request('/api/admin/team');
    expect(list.body.members.find((m: { email: string }) => m.email === email).invitePending).toBe(false);
  });

  it('only staff.manage can invite or change roles', async () => {
    const res = await analyst.client.request('/api/admin/team', {
      json: { email: uniqueEmail('nope'), name: 'Nope', staffRole: 'analyst' },
    });
    expect(res.status).toBe(403);
    expect((await analyst.client.request('/api/admin/team')).status).toBe(403); // analyst lacks staff.view
    const change = await finance.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: analyst.user.id, staffRole: 'super_admin' },
    });
    expect(change.status).toBe(403);
  });

  it('changes a role at once, and suspending signs the member out', async () => {
    const target = await signInStaff('analyst');
    const promote = await superAdmin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: target.user.id, staffRole: 'finance' },
    });
    expect(promote.status).toBe(200);
    expect(
      (await target.client.request('/api/admin/payouts', { json: { affiliateId: 'x' } })).status,
    ).not.toBe(403);

    const suspend = await superAdmin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: target.user.id, status: 'SUSPENDED' },
    });
    expect(suspend.status).toBe(200);
    expect((await target.client.request('/api/admin/dashboard')).status).toBe(401);
    expect(await prisma.session.count({ where: { userId: target.user.id } })).toBe(0);
  });

  it('refuses invalid roles, duplicate emails and changes to your own account', async () => {
    const bad = await superAdmin.client.request('/api/admin/team', {
      json: { email: uniqueEmail('bad'), name: 'Bad', staffRole: 'god' },
    });
    expect(bad.status).toBe(400);
    const dup = await superAdmin.client.request('/api/admin/team', {
      json: { email: analyst.email, name: 'Dup', staffRole: 'analyst' },
    });
    expect(dup.status).toBe(409);
    const self = await superAdmin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: superAdmin.user.id, status: 'SUSPENDED' },
    });
    expect(self.status).toBe(400);
  });
});
