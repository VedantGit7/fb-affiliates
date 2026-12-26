/**
 * Where staff may work from (ROL-6, step 3.11), against the running app. The list is written to the
 * database here, because the app only accepts it when it knows its proxies; the rules for saving
 * are tested on the function itself.
 */
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readStaffAccess, saveStaffAccess, staffMayUse } from '../../src/lib/staff-access';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { testIp } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const API = '/api/admin/staff-access';
type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let before: Prisma.JsonValue;

const set = (staffAccess: object) =>
  prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { staffAccess } });
const only = (...ips: string[]) =>
  set({ enabled: true, addresses: ips.map((cidr) => ({ cidr, note: 'test' })) });
const from = (ip: string) => new Headers({ 'x-forwarded-for': ip });

beforeAll(async () => {
  before = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).staffAccess;
  await set({});
  admin = await signInStaff('super_admin');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await set({});
});
afterAll(async () => {
  await set((before ?? {}) as object);
  await cleanup();
});

describe('saving the list', () => {
  it('is for those who manage staff, checks each address, and shows your own', async () => {
    const analyst = await signInStaff('analyst');
    const off = { enabled: false, addresses: [] };
    expect((await analyst.client.request(API, { method: 'PUT', json: off })).status).toBe(403);
    expect((await new TestClient().request(API)).status).toBe(401);
    const view = await admin.client.request(API);
    expect(view.body).toMatchObject({ enabled: false, addresses: [], yours: admin.client.ip });
    for (const cidr of ['office', '300.1.1.1', '0.0.0.0/0', '10.0.0.0/4', '::/0']) {
      const r = await admin.client.request(API, {
        method: 'PUT',
        json: { enabled: false, addresses: [{ cidr, note: '' }] },
      });
      expect(r.status, cidr).toBe(400);
      expect(r.body.error, cidr).toContain(cidr);
    }
    const ok = await admin.client.request(API, {
      method: 'PUT',
      json: { enabled: false, addresses: [{ cidr: '203.0.113.0/24', note: 'Office' }] },
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'staff_access.update', actorId: admin.user.id },
    });
    expect(audit?.payload).toMatchObject({ after: { addresses: [{ cidr: '203.0.113.0/24' }] } });
  });

  it('cannot lock out whoever saves it, nor rely on addresses that can be forged', async () => {
    const input = { enabled: true, addresses: [{ cidr: '203.0.113.0/24', note: 'Office' }] };
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('TRUSTED_IP_HEADERS', '');
    vi.stubEnv('TRUSTED_PROXIES', '');
    expect(await saveStaffAccess(input, from('203.0.113.9'))).toMatchObject({
      error: expect.stringContaining('TRUSTED_PROXIES'),
    });
    vi.stubEnv('TRUSTED_IP_HEADERS', 'x-forwarded-for');
    expect(await saveStaffAccess(input, from('198.51.100.7'))).toMatchObject({
      error: expect.stringContaining('198.51.100.7'),
    });
    expect(await saveStaffAccess(input, new Headers())).toMatchObject({
      error: expect.stringContaining('lock you out'),
    });
    expect((await readStaffAccess()).enabled).toBe(false);
    expect(await saveStaffAccess(input, from('203.0.113.9'))).toHaveProperty('before');
    expect(await staffMayUse(from('203.0.113.200'))).toBe(true);
    expect(await staffMayUse(from('198.51.100.7'))).toBe(false);
    expect(await staffMayUse(new Headers())).toBe(false);
  });

  it('the emergency switch lets everybody in; a list that cannot be read lets nobody in', async () => {
    await set({ enabled: true, addresses: 'broken' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await staffMayUse(from('203.0.113.9'))).toBe(false);
    vi.stubEnv('STAFF_IP_ALLOWLIST', 'off');
    expect(await staffMayUse(from('203.0.113.9'))).toBe(true);
    vi.restoreAllMocks();
  });
});

describe('while the list is on', () => {
  it('staff elsewhere cannot sign in, and it is on record; from the office they can', async () => {
    const { user, email, password } = await createTestUser({ role: 'ADMIN' });
    const away = new TestClient();
    const office = new TestClient();
    await only(office.ip);
    const refused = await away.signIn(email, password);
    expect([refused.status, refused.body.code]).toEqual([403, 'STAFF_ADDRESS']);
    expect(away.cookieHeader()).not.toContain('session_token');
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'auth.sign_in_refused_address', actorId: user.id },
    });
    expect(JSON.stringify(audit)).not.toContain(away.ip);
    // A wrong password says nothing about the list
    const wrong = await away.signIn(email, 'not-the-password');
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).not.toBe('STAFF_ADDRESS');
    expect((await office.signIn(email, password)).status).toBe(200);
  });

  it('a session taken elsewhere is no use there, except to sign out', async () => {
    const s = await signInStaff('super_admin');
    const office = s.client.ip;
    await only(office);
    expect((await s.client.request('/api/admin/dashboard')).status).toBe(200);
    s.client.ip = testIp();
    const r = await s.client.request('/api/admin/dashboard');
    expect([r.status, r.body.code]).toEqual([403, 'STAFF_ADDRESS']);
    const page = await s.client.request('/admin');
    expect(page.status).toBe(307);
    expect(page.headers.get('location')).toContain('/login?refused=address');
    // The page it lands on opens, without sending them round in circles
    const login = await s.client.request('/login?refused=address');
    expect(login.status).toBe(200);
    expect(login.body).toContain('approved addresses');
    for (const p of ['/api/auth/two-factor/disable', '/api/auth/update-user', '/api/auth/me'])
      expect(
        (await s.client.request(p, p.endsWith('me') ? {} : { json: { password: 'x', name: 'x' } })).status,
        p,
      ).toBe(403);
    expect((await s.client.request('/api/auth/sign-out', { json: {} })).status).toBe(200);
  });

  it('holds for staff signed in as a partner; partners themselves are not affected', async () => {
    const p = await createTestUser({ role: 'AFFILIATE' });
    const s = await signInStaff('super_admin');
    const start = await s.client.request('/api/auth/impersonation/start', {
      json: { affiliateId: p.affiliate?.id, readOnly: true },
    });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    await only(s.client.ip);
    expect((await s.client.request('/api/affiliate/dashboard')).status).toBe(200);
    s.client.ip = testIp();
    expect((await s.client.request('/api/affiliate/dashboard')).status).toBe(403);

    const c = new TestClient();
    expect((await c.signIn(p.email, p.password)).status).toBe(200);
    expect((await c.request('/api/affiliate/dashboard')).status).toBe(200);
  });

  it('staff API keys follow it, unless they have a list of their own', async () => {
    const make = async (allowedIps: string[]) => {
      const r = await admin.client.request('/api/admin/api-keys', {
        json: { name: 'staff-access test', scopes: ['reports:read'], allowedIps },
      });
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
      return r.body.key as string;
    };
    const server = testIp();
    const plain = await make([]);
    const own = await make([server]);
    expect(plain).toBeTruthy();
    const call = (key: string, ip: string) =>
      new TestClient(ip).request('/api/v1/admin/report-options', {
        headers: { authorization: `Bearer ${key}` },
      });
    expect((await call(plain, server)).status).toBe(200);
    await only(admin.client.ip);
    const refused = await call(plain, server);
    expect(refused.status).toBe(403);
    expect((await call(plain, admin.client.ip)).status).toBe(200);
    expect((await call(own, server)).status).toBe(200);
  });
});
