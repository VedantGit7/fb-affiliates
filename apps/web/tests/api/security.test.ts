/**
 * Step 1.10 against the running app: system emails (COMM-1), the audit log (SEC-5), browser
 * security headers and cross-site checks (SEC-4), secrets never sent to the browser (SEC-1, SEC-2),
 * rate limits (SEC-6), personal data export and erasure (SEC-7) and retired legacy endpoints.
 */
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { waitForEmail } from '../helpers/mailpit';

afterAll(cleanup);

describe('browser security (SEC-4)', () => {
  it('sends a CSP with a fresh nonce on every page, and the fixed headers', async () => {
    const a = await new TestClient().request('/login');
    const b = await new TestClient().request('/login');
    expect(a.status).toBe(200);
    const csp = a.headers.get('content-security-policy') ?? '';
    const nonce = csp.match(/'nonce-([^']+)'/)?.[1];
    expect(nonce).toBeTruthy();
    expect(b.headers.get('content-security-policy')).not.toBe(csp);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    // Next puts the nonce on its own scripts
    expect(a.body).toContain(`nonce="${nonce}"`);
    expect(a.headers.get('x-content-type-options')).toBe('nosniff');
    expect(a.headers.get('x-frame-options')).toBe('DENY');
    expect(a.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(a.headers.get('x-powered-by')).toBeNull();
  });

  it('runs its checks on every page, even one whose name ends like a picture (step 5.2)', async () => {
    // Before 5.2 /partners/x.png and /advertiser/x.png skipped the proxy, so a client-sent brand
    // header reached the page. The proxy's CSP, or its sign-in redirect, shows that it ran (and
    // removed the spoofed headers).
    const spoof = { 'x-fb-brand': 'someone-elses-brand', 'x-user-id': 'someone', 'x-user-role': 'ADMIN' };
    for (const path of ['/partners/x.png', '/login.css'])
      expect(
        (await new TestClient().request(path, { headers: spoof })).headers.get('content-security-policy') ??
          '',
        path,
      ).toMatch(/'nonce-/);
    for (const path of ['/advertiser/x.png', '/affiliate/x.js', '/admin/x.svg']) {
      const res = await new TestClient().request(path, { headers: spoof });
      expect(res.status, path).toBe(307);
      expect(res.headers.get('location'), path).toMatch(/^\/login\?next=/);
    }
    // The files in public/ are still served as they are
    const logo = await new TestClient().request('/brand/fundedbeyond-mark-white-registered.svg');
    expect(logo.status).toBe(200);
  });

  it('refuses data-changing API calls from another site (CSRF)', async () => {
    const { client } = await signInStaff();
    const evil = await client.request('/api/admin/emails/test', {
      json: { kind: 'payment_sent' },
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.status).toBe(403);
    expect(evil.body.code).toBe('CROSS_SITE');
    const viaFetchMeta = await client.request('/api/admin/emails/test', {
      json: { kind: 'payment_sent' },
      headers: { origin: '', 'sec-fetch-site': 'cross-site' },
    });
    expect(viaFetchMeta.status).toBe(403);
    // Reading is not affected
    expect(
      (await client.request('/api/admin/emails', { headers: { origin: 'https://evil.example' } })).status,
    ).toBe(200);
  });

  it('keeps session cookies httpOnly and SameSite', async () => {
    const { email, password } = await createTestUser({ role: 'AFFILIATE' });
    const res = await fetch(new URL('/api/auth/sign-in/email', BASE_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ email, password }),
    });
    const session = res.headers.getSetCookie().find((c) => /session_token=/.test(c)) ?? '';
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Lax/i);
  });
});

describe('system emails (COMM-1)', () => {
  it('lists every system email with a preview, and the email log', async () => {
    const { client } = await signInStaff();
    const res = await client.request('/api/admin/emails');
    expect(res.status).toBe(200);
    const keys = res.body.templates.map((t: { key: string }) => t.key);
    expect(keys).toEqual(
      expect.arrayContaining(['partner_approved', 'payment_sent', 'new_commission', 'sign_in_code']),
    );
    expect(res.body.templates.find((t: { key: string }) => t.key === 'new_commission').canTurnOff).toBe(true);
    expect(Array.isArray(res.body.messages)).toBe(true);

    const preview = await client.request('/api/admin/emails/preview?kind=payment_on_hold');
    expect(preview.status).toBe(200);
    expect(preview.body.html).toContain('<!doctype html>');
    expect((await client.request('/api/admin/emails/preview?kind=nope')).status).toBe(404);
  });

  it('sends a test email to the staff member only, and limits how often', async () => {
    const { client, email } = await signInStaff();
    const t = new Date();
    const first = await client.request('/api/admin/emails/test', { json: { kind: 'payment_sent' } });
    expect(first.status).toBe(200);
    expect(first.body.to).toBe(email);
    const msg = await waitForEmail(email, t);
    expect(msg.Subject).toMatch(/^\[Test\] /);
    // An address in the body is ignored: it always goes to the signed-in staff member
    const statuses = [];
    for (let i = 0; i < 5; i++)
      statuses.push(
        (
          await client.request('/api/admin/emails/test', {
            json: { kind: 'payment_sent', to: 'x@example.com' },
          })
        ).status,
      );
    expect(statuses).toEqual([200, 200, 200, 200, 429]);
    const audit = await prisma.auditLog.count({
      where: { action: 'email.test_sent', objectId: 'payment_sent' },
    });
    expect(audit).toBeGreaterThanOrEqual(5);
  });

  it('emails partners about status changes and sends failed emails again', async () => {
    const { client } = await signInStaff();
    const { affiliate, email } = await createTestUser({ role: 'AFFILIATE', status: 'PENDING' });
    const id = affiliate?.id as string;
    const t = new Date();
    expect(
      (await client.request(`/api/admin/affiliates/${id}`, { method: 'PATCH', json: { status: 'ACTIVE' } }))
        .status,
    ).toBe(200);
    const msg = await waitForEmail(email, t);
    expect(msg.Subject).toMatch(/welcome/i);
    const row = await prisma.emailMessage.findFirstOrThrow({
      where: { affiliateId: id, kind: 'partner_approved' },
    });
    expect(row.status).toBe('SENT');

    // Not failed: cannot be sent again; failed: sent again at once
    expect((await client.request(`/api/admin/emails/${row.id}`, { method: 'POST' })).status).toBe(409);
    await prisma.emailMessage.update({ where: { id: row.id }, data: { status: 'FAILED', error: 'test' } });
    const again = await client.request(`/api/admin/emails/${row.id}`, { method: 'POST' });
    expect(again.status).toBe(200);
    expect(again.body.result.status).toBe('SENT');

    // The partner page's Emails tab reads the same log
    const activity = await client.request(`/api/admin/affiliates/${id}/activity`);
    expect(activity.body.emails.some((e: { kind: string }) => e.kind === 'partner_approved')).toBe(true);
  });

  it('retired the old editable templates', async () => {
    const { client } = await signInStaff();
    for (const method of ['POST', 'PUT', 'DELETE'])
      expect((await client.request('/api/admin/emails', { method, json: {} })).status).toBe(410);
  });
});

describe('audit log (SEC-5)', () => {
  it('records staff actions with who, where and a redacted body; filters and exports', async () => {
    const { client, user } = await signInStaff();
    const name = `Audit group ${Date.now()}`;
    const made = await client.request('/api/admin/partner-groups', {
      json: { name, description: 'x', password: 'not-for-the-log' },
    });
    expect(made.status).toBeLessThan(300);
    const list = await client.request(`/api/admin/audit?actor=${user.id}&action=partner_group.create`);
    expect(list.status).toBe(200);
    const entry = list.body.entries[0];
    expect(entry).toMatchObject({ action: 'partner_group.create', actor: { id: user.id } });
    expect(entry.ipPrefix).toMatch(/\.0\/24$/);
    expect(entry.payload.name).toBe(name);
    expect(entry.payload.password).toBe('[hidden]');
    await prisma.partnerGroup.deleteMany({ where: { name } });

    const csv = await client.request(`/api/admin/audit?actor=${user.id}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(csv.body).toContain('partner_group.create');
    expect(await prisma.auditLog.count({ where: { actorId: user.id, action: 'export.audit_log' } })).toBe(1);
  });

  it('cannot be changed or deleted', async () => {
    const row = await prisma.auditLog.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { action: 'x' } })).rejects.toThrow();
    await expect(prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow();
  });

  it('is only for roles with audit.view', async () => {
    const { client } = await signInStaff('analyst');
    expect((await client.request('/api/admin/audit')).status).toBe(403);
  });
});

/** Walks a JSON value and returns every key path whose value looks like an exposed secret. */
function exposedSecrets(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => exposedSecrets(v, `${path}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => {
    const p = path ? `${path}.${k}` : k;
    const secretKey =
      /^(password|passwordHash|keyHash|secret|signingSecret|webhookSecret|apiToken|token|accessToken|refreshToken|backupCodes|detailsEncrypted|credentialsEncrypted|apiKey)$/i.test(
        k,
      );
    if (secretKey && typeof v === 'string' && v.length > 0 && !/[…•]|\*{3}|^\[hidden\]$/.test(v)) return [p];
    return exposedSecrets(v, p);
  });
}

describe('no secrets in responses (SEC-1, SEC-2)', () => {
  it('back-office pages never return secret values', async () => {
    const { client } = await signInStaff();
    const paths = [
      '/api/admin/dashboard',
      '/api/admin/affiliates',
      '/api/admin/team',
      '/api/admin/api-keys',
      '/api/admin/webhooks',
      '/api/admin/integrations',
      '/api/admin/postbacks',
      '/api/admin/emails',
      '/api/admin/audit',
      '/api/admin/payments',
      '/api/auth/me',
    ];
    for (const path of paths) {
      const res = await client.request(path);
      expect(res.status, path).toBeLessThan(500);
      expect(exposedSecrets(res.body), path).toEqual([]);
    }
  });
});

describe('rate limits (SEC-6)', () => {
  it('limits applications per address', async () => {
    const c = new TestClient();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await c.request('/api/auth/register', { json: {} })).status);
    expect(statuses.slice(0, 5).every((s) => s === 400)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('keeps only a shortened address on sessions (SEC-7)', async () => {
    const { user, email, password } = await createTestUser({ role: 'AFFILIATE' });
    const c = new TestClient('198.51.100.77');
    expect((await c.signIn(email, password)).status).toBe(200);
    const s = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });
    expect(s.ipAddress).toBe('198.51.100.0/24');
  });
});

describe('personal data (SEC-7)', () => {
  it('lets the partner and privacy staff download it; only privacy staff can erase', async () => {
    const { client } = await signInStaff();
    const partner = await createTestUser({ role: 'AFFILIATE' });
    const id = partner.affiliate?.id as string;
    await prisma.affiliate.update({
      where: { id },
      data: { phone: '+44 20 7946 0000', companyName: 'Acme Ltd' },
    });

    const mine = new TestClient();
    await mine.signIn(partner.email, partner.password);
    const own = await mine.request('/api/affiliate/privacy');
    expect(own.status).toBe(200);
    expect(own.body.account.email).toBe(partner.email);
    expect(own.body.profile.phone).toBe('+44 20 7946 0000');

    const staffCopy = await client.request(`/api/admin/affiliates/${id}/privacy`);
    expect(staffCopy.status).toBe(200);
    expect(staffCopy.headers.get('content-disposition')).toContain('attachment');

    const manager = await signInStaff('affiliate_manager');
    expect((await manager.client.request(`/api/admin/affiliates/${id}/privacy`)).status).toBe(403);

    // An active account must be closed first; the referral code confirms
    const code = partner.affiliate?.referralCode as string;
    const erase = (confirm: string) =>
      client.request(`/api/admin/affiliates/${id}/privacy`, { method: 'DELETE', json: { confirm } });
    expect((await erase(code)).status).toBe(409);
    await client.request(`/api/admin/affiliates/${id}`, {
      method: 'PATCH',
      json: { status: 'TERMINATED', reason: 'Data erasure request' },
    });
    expect((await erase('WRONG')).status).toBe(400);
    expect((await erase(code)).status).toBe(200);

    const u = await prisma.user.findUniqueOrThrow({ where: { id: partner.user.id } });
    expect(u.email).toMatch(/@erased\.invalid$/);
    expect(u.name).toBe('Erased partner');
    const a = await prisma.affiliate.findUniqueOrThrow({ where: { id } });
    expect([a.phone, a.companyName]).toEqual([null, null]);
    expect(await prisma.account.count({ where: { userId: partner.user.id } })).toBe(0);
    expect(await prisma.emailMessage.count({ where: { affiliateId: id, toEmail: partner.email } })).toBe(0);
    expect((await new TestClient().signIn(partner.email, partner.password)).status).not.toBe(200);
    expect(await prisma.auditLog.count({ where: { objectId: id, action: 'privacy.partner_erased' } })).toBe(
      1,
    );
  });

  it('erases a trader’s personal data and keeps their purchases', async () => {
    const { client } = await signInStaff();
    const ext = `privacy-${Date.now()}`;
    const trader = await prisma.trader.create({
      data: {
        platform: 'privacy_test',
        externalId: ext,
        country: 'DE',
        emailHash: createHash('sha256').update('t@example.com').digest('hex'),
      },
    });
    const ev = await prisma.platformEvent.create({
      data: {
        source: 'privacy_test',
        type: 'SIGNUP',
        externalId: ext,
        traderId: trader.id,
        occurredAt: new Date(),
        payload: { email: 't@example.com', name: 'Tess Trader' },
      },
    });
    try {
      const res = await client.request(`/api/admin/traders/${trader.id}/privacy`, { method: 'DELETE' });
      expect(res.status).toBe(200);
      const t = await prisma.trader.findUniqueOrThrow({ where: { id: trader.id } });
      expect([t.emailHash, t.country]).toEqual([null, null]);
      expect((await prisma.platformEvent.findUniqueOrThrow({ where: { id: ev.id } })).payload).toEqual({
        erased: true,
      });
    } finally {
      await prisma.platformEvent.deleteMany({ where: { source: 'privacy_test' } });
      await prisma.trader.deleteMany({ where: { platform: 'privacy_test' } });
    }
  });
});

describe('retired legacy writes', () => {
  it('answers 410 for Refferq transaction and refund writes', async () => {
    const { client } = await signInStaff();
    for (const [path, method] of [
      ['/api/admin/transactions', 'POST'],
      ['/api/admin/transactions', 'PUT'],
      ['/api/admin/transactions', 'DELETE'],
      ['/api/admin/refunds', 'POST'],
    ])
      expect((await client.request(path, { method, json: {} })).status, `${method} ${path}`).toBe(410);
  });
});
