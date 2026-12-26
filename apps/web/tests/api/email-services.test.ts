/**
 * Admin → Email services over HTTP (step 5.8): who may see and change them, the sign-in kept
 * write-only (never returned, never in the audit log), the order, and a test email through one
 * service: the local mail catcher (Mailpit) stands in for Brevo and the others.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { cleanup, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';
import { waitForEmail } from '../helpers/mailpit';

const created: string[] = [];
const SECRET = 'not-a-real-key-0123456789';
const mailpit = { host: '127.0.0.1', port: 1025, secure: false };

afterAll(async () => {
  await prisma.mailProvider.deleteMany({ where: { id: { in: created } } });
  await cleanup();
  await prisma.$disconnect();
});

describe('Email services', () => {
  it('is for staff: those who see emails see them, only settings managers change them', async () => {
    expect((await new TestClient().request('/api/admin/email-services')).status).toBe(401);
    const manager = await signInStaff('affiliate_manager');
    const list = await manager.client.request('/api/admin/email-services');
    expect(list.status).toBe(200);
    expect(list.body.presets.map((p: { key: string }) => p.key)).toEqual([
      'brevo',
      'mailjet',
      'smtp2go',
      'resend',
      'smtp',
    ]);
    const add = await manager.client.request('/api/admin/email-services', {
      json: { name: 'Nope', preset: 'smtp', ...mailpit },
    });
    expect(add.status).toBe(403);
  });

  it('keeps the sign-in write-only, puts services in order, and sends a test email through one', async () => {
    const admin = await signInStaff();
    const bad = await admin.client.request('/api/admin/email-services', {
      json: {
        name: 'Brevo',
        preset: 'brevo',
        host: 'https://smtp-relay.brevo.com',
        port: 587,
        secure: false,
      },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.field).toBe('host');

    const a = await admin.client.request('/api/admin/email-services', {
      json: {
        name: 'Catcher one',
        preset: 'smtp',
        ...mailpit,
        dailyLimit: 300,
        signIn: { user: 'someone', password: SECRET },
      },
    });
    expect(a.status).toBe(201);
    created.push(a.body.service.id);
    expect(a.body.service).toMatchObject({ enabled: false, hasSignIn: true, dailyLimit: 300 });
    expect(JSON.stringify(a.body)).not.toContain(SECRET);
    const row = await prisma.mailProvider.findUniqueOrThrow({ where: { id: a.body.service.id } });
    expect(row.credentialsEncrypted).toMatch(/^v1\./);
    expect(row.credentialsEncrypted).not.toContain(SECRET);

    const b = await admin.client.request('/api/admin/email-services', {
      json: { name: 'Catcher two', preset: 'smtp', ...mailpit },
    });
    created.push(b.body.service.id);

    // A real service is switched on only with its sign-in (a catcher on this machine needs none)
    const real = await admin.client.request('/api/admin/email-services', {
      json: { name: 'Real one', preset: 'mailjet', host: 'in-v3.mailjet.com', port: 587, secure: false },
    });
    created.push(real.body.service.id);
    const on = await admin.client.request(`/api/admin/email-services/${real.body.service.id}`, {
      method: 'PUT',
      json: { enabled: true },
    });
    expect(on.status).toBe(400);
    expect(on.body.error).toMatch(/sign-in/);
    await admin.client.request(`/api/admin/email-services/${real.body.service.id}`, { method: 'DELETE' });

    // The sign-in is removed (the mail catcher needs none), then a test email goes through it
    const cleared = await admin.client.request(`/api/admin/email-services/${a.body.service.id}`, {
      method: 'PUT',
      json: { clearSignIn: true },
    });
    expect(cleared.body.service.hasSignIn).toBe(false);
    const since = new Date();
    const test = await admin.client.request(`/api/admin/email-services/${a.body.service.id}/test`, {
      method: 'POST',
    });
    expect(test.status).toBe(200);
    const mail = await waitForEmail(admin.email, since);
    expect(mail.Subject).toBe('[Test] Catcher one sends your email');

    // Order: the second first
    const list = await admin.client.request('/api/admin/email-services');
    const mine = list.body.services
      .map((s: { id: string }) => s.id)
      .filter((id: string) => created.includes(id));
    expect(mine).toEqual([a.body.service.id, b.body.service.id]);
    const ids = list.body.services.map((s: { id: string }) => s.id);
    const reordered = [b.body.service.id, ...ids.filter((id: string) => id !== b.body.service.id)];
    expect(
      (
        await admin.client.request('/api/admin/email-services/order', {
          method: 'PUT',
          json: { ids: reordered },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await admin.client.request('/api/admin/email-services/order', {
          method: 'PUT',
          json: { ids: [ids[0]] },
        })
      ).status,
    ).toBe(400);
    const after = await admin.client.request('/api/admin/email-services');
    expect(after.body.services[0].id).toBe(b.body.service.id);
    expect(after.body.services.find((s: { id: string }) => s.id === a.body.service.id).sentToday).toBe(1);

    // Paused, then tried again at once
    await prisma.mailProvider.update({
      where: { id: a.body.service.id },
      data: { pausedUntil: new Date(Date.now() + 3600_000), pauseReason: 'The service failed' },
    });
    const resumed = await admin.client.request(`/api/admin/email-services/${a.body.service.id}`, {
      method: 'PUT',
      json: { resume: true, dailyLimit: null },
    });
    expect(resumed.body.service).toMatchObject({ pausedUntil: null, dailyLimit: null });

    // The audit log names what changed, never the sign-in
    const audit = await prisma.auditLog.findMany({
      where: { objectType: 'email_service', objectId: a.body.service.id },
    });
    expect(audit.map((r) => r.action)).toEqual(
      expect.arrayContaining(['email_service.created', 'email_service.updated', 'email_service.test_sent']),
    );
    expect(JSON.stringify(audit)).not.toContain(SECRET);

    expect(
      (await admin.client.request(`/api/admin/email-services/${b.body.service.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(204);
  });
});
