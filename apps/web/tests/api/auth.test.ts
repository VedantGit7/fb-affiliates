/**
 * Auth integration tests against the running app (TEST_BASE_URL) and its database.
 * Covers SPEC SEC-3, SEC-4, SEC-8 and the Phase 0 auth items.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, setPartnerStatus, signupFields, trackUser } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { TestClient } from '../helpers/http';
import { codeFromSubject, noEmail, waitForEmail } from '../helpers/mailpit';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

afterAll(cleanup);

const since = () => new Date(Date.now() - 5_000);

describe('registration', () => {
  it('creates a pending application that cannot sign in until approved', async () => {
    const c = new TestClient();
    const email = uniqueEmail('applicant');
    const password = 'applicant-password-1';
    const reg = await c.request('/api/auth/register', {
      json: { name: 'Ada Applicant', email, password, ...(await signupFields()) },
    });
    expect(reg.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      include: { affiliates: true, accounts: true },
    });
    trackUser(user.id);
    expect(user.status).toBe('PENDING');
    expect(user.role).toBe('AFFILIATE');
    expect(user.affiliates).toHaveLength(1);
    expect(user.accounts[0]?.password?.startsWith('$argon2id$')).toBe(true);

    const blocked = await c.signIn(email, password);
    expect(blocked.status).toBe(403);
    expect(blocked.body.message).toMatch(/awaiting approval/i);

    await setPartnerStatus(user.id, 'ACTIVE');
    const ok = await c.signIn(email, password);
    expect(ok.status).toBe(200);
    const me = await c.request('/api/auth/me');
    expect(me.body.user.role).toBe('AFFILIATE');
  });

  it('rejects weak passwords and never allows self-registration as admin', async () => {
    const c = new TestClient();
    const weak = await c.request('/api/auth/register', {
      json: { name: 'Weak', email: uniqueEmail('weak'), password: 'short' },
    });
    expect(weak.status).toBe(400);

    const email = uniqueEmail('wannabe-admin');
    await c.request('/api/auth/register', {
      json: {
        name: 'Mallory',
        email,
        password: 'long-enough-pass',
        role: 'ADMIN',
        ...(await signupFields()),
      },
    });
    const u = await prisma.user.findUniqueOrThrow({ where: { email } });
    trackUser(u.id);
    expect(u.role).toBe('AFFILIATE');
  });

  it('does not reveal whether an email is already registered', async () => {
    const { email } = await createTestUser({ role: 'AFFILIATE' });
    const res = await new TestClient().request('/api/auth/register', {
      json: { name: 'Dup', email, password: 'another-password-1', ...(await signupFields()) },
    });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Application received');
  });

  it('disables Better Auth public sign-up (it would skip the affiliate profile)', async () => {
    const res = await new TestClient().request('/api/auth/sign-up/email', {
      json: { name: 'X', email: uniqueEmail('direct'), password: 'direct-signup-1' },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe('password sign-in and access control', () => {
  it('rejects a wrong password', async () => {
    const { email } = await createTestUser({ role: 'AFFILIATE' });
    const res = await new TestClient().signIn(email, 'not-the-password');
    expect(res.status).toBe(401);
  });

  it('keeps affiliates out of admin APIs and anonymous users out of everything private', async () => {
    const { email, password } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient();
    expect((await c.signIn(email, password)).status).toBe(200);
    expect((await c.request('/api/affiliate/profile')).status).toBe(200);
    expect((await c.request('/api/admin/dashboard')).status).toBe(403);
    expect((await new TestClient().request('/api/affiliate/profile')).status).toBe(401);
  });

  it('is not fooled by an address that looks like a picture', async () => {
    const spoof = {
      'x-user-id': 'someone',
      'x-user-role': 'ADMIN',
      'x-user-staff-role': 'super_admin',
      'x-user-permissions': 'affiliates.view',
    };
    for (const ext of ['png', 'js', 'css', 'svg'])
      expect(
        (await new TestClient().request(`/api/admin/affiliates/x.${ext}`, { headers: spoof })).status,
        ext,
      ).toBe(401);
  });

  it('ignores spoofed identity headers', async () => {
    const spoof = { 'x-user-id': 'someone', 'x-user-role': 'ADMIN' };
    expect(
      (await new TestClient().request('/api/test/email', { method: 'POST', headers: spoof })).status,
    ).toBe(401);
    expect((await new TestClient().request('/api/auth/me', { headers: spoof })).status).toBe(401);
  });

  it('ends access immediately when a user is suspended', async () => {
    const { user, email, password } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient();
    await c.signIn(email, password);
    await setPartnerStatus(user.id, 'SUSPENDED');
    expect((await c.request('/api/affiliate/profile')).status).toBe(403);
  });

  it('signs out', async () => {
    const { email, password } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient();
    await c.signIn(email, password);
    const out = await c.request('/api/auth/logout', { method: 'POST' });
    expect(out.headers.getSetCookie().find((x) => x.includes('session_token'))).toMatch(/Max-Age=0/i);
    expect((await c.request('/api/auth/me')).status).toBe(401);
  });

  it('a late request of an ended session does not clear the cookie of a newer one', async () => {
    const { user, email, password } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient();
    await c.signIn(email, password);
    await prisma.session.deleteMany({ where: { userId: user.id } });
    for (const path of ['/api/auth/me', '/api/affiliate/dashboard', '/affiliate']) {
      const late = await c.request(path);
      expect([401, 307]).toContain(late.status);
      expect(late.headers.getSetCookie(), path).toEqual([]);
    }
  });

  it('renews the session and its cookie once a day while in use', async () => {
    const { user, email, password } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient();
    await c.signIn(email, password);
    expect((await c.request('/api/auth/me')).headers.getSetCookie()).toEqual([]);
    const soon = new Date(Date.now() + 3 * 86_400_000);
    await prisma.session.updateMany({ where: { userId: user.id }, data: { expiresAt: soon } });
    const used = await c.request('/api/auth/me');
    expect(used.status).toBe(200);
    expect(used.headers.getSetCookie().find((x) => x.includes('session_token'))).toMatch(/Max-Age=604800/i);
    const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });
    expect(session.expiresAt.getTime()).toBeGreaterThan(soon.getTime());
  });

  it('stores the session cookie as httpOnly', async () => {
    const { email, password } = await createTestUser({ role: 'AFFILIATE' });
    const res = await new TestClient().signIn(email, password);
    const cookie = res.headers.getSetCookie().find((c) => c.includes('session_token'));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });
});

describe('staff two-factor authentication', () => {
  it('blocks staff until 2FA is on, then requires a TOTP code at every sign-in', async () => {
    const { email, password } = await createTestUser({ role: 'ADMIN' });
    const c = new TestClient();
    expect((await c.signIn(email, password)).status).toBe(200);

    const blocked = await c.request('/api/admin/dashboard');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('TWO_FACTOR_REQUIRED');
    const page = await c.request('/admin');
    expect(page.status).toBe(307);
    expect(page.headers.get('location')).toContain('/account/security?required=1');

    const enable = await c.request('/api/auth/two-factor/enable', { json: { password } });
    expect(enable.status).toBe(200);
    expect(enable.body.backupCodes).toHaveLength(10);
    const secret = secretFromOtpauthUri(enable.body.totpURI);
    const verify = await c.request('/api/auth/two-factor/verify-totp', { json: { code: totp(secret) } });
    expect(verify.status).toBe(200);
    expect((await c.request('/api/admin/dashboard')).status).toBe(200);

    // A fresh sign-in now needs the second factor
    const c2 = new TestClient();
    const first = await c2.signIn(email, password);
    expect(first.body.twoFactorRedirect).toBe(true);
    expect((await c2.request('/api/admin/dashboard')).status).toBe(401);
    const wrong = await c2.request('/api/auth/two-factor/verify-totp', { json: { code: '000000' } });
    expect(wrong.status).toBe(401);
    const second = await c2.request('/api/auth/two-factor/verify-totp', { json: { code: totp(secret) } });
    expect(second.status).toBe(200);
    expect((await c2.request('/api/admin/dashboard')).status).toBe(200);

    // A backup code works once
    const backup = enable.body.backupCodes[0] as string;
    const c3 = new TestClient();
    await c3.signIn(email, password);
    expect(
      (await c3.request('/api/auth/two-factor/verify-backup-code', { json: { code: backup } })).status,
    ).toBe(200);
    const c4 = new TestClient();
    await c4.signIn(email, password);
    expect(
      (await c4.request('/api/auth/two-factor/verify-backup-code', { json: { code: backup } })).status,
    ).toBe(401);
  });
});

describe('email code sign-in', () => {
  it('signs an affiliate in with a code sent over SMTP', async () => {
    const { user, email } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient();
    const t = since();
    expect(
      (await c.request('/api/auth/email-otp/send-verification-otp', { json: { email, type: 'sign-in' } }))
        .status,
    ).toBe(200);
    const msg = await waitForEmail(email, t);
    // Logged against the account (history, data export, erasure), without the code
    const logged = await prisma.emailMessage.findFirst({ where: { kind: 'sign_in_code', toEmail: email } });
    expect(logged?.userId).toBe(user.id);
    expect(JSON.stringify(logged?.data ?? {})).not.toContain(codeFromSubject(msg.Subject));
    const wrong = await c.request('/api/auth/sign-in/email-otp', { json: { email, otp: '000000' } });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    const ok = await c.request('/api/auth/sign-in/email-otp', {
      json: { email, otp: codeFromSubject(msg.Subject) },
    });
    expect(ok.status).toBe(200);
    expect((await c.request('/api/auth/me')).body.user.email).toBe(email);
  });

  it('never sends codes to staff and refuses code sign-in for them (would skip 2FA)', async () => {
    const { email } = await createTestUser({ role: 'ADMIN' });
    const c = new TestClient();
    const t = since();
    const send = await c.request('/api/auth/email-otp/send-verification-otp', {
      json: { email, type: 'sign-in' },
    });
    expect(send.status).toBe(200); // same answer as for anyone else
    expect(await noEmail(email, t)).toBe(true);
    const attempt = await c.request('/api/auth/sign-in/email-otp', { json: { email, otp: '123456' } });
    expect(attempt.status).toBe(403);
  });

  it('does not send codes to unknown emails', async () => {
    const email = uniqueEmail('nobody');
    const t = since();
    const res = await new TestClient().request('/api/auth/email-otp/send-verification-otp', {
      json: { email, type: 'sign-in' },
    });
    expect(res.status).toBe(200);
    expect(await noEmail(email, t)).toBe(true);
  });
});

describe('rate limiting', () => {
  it('limits password attempts per client', async () => {
    const { email } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await c.signIn(email, `wrong-${i}`)).status);
    expect(statuses).toContain(429);
  });
});
