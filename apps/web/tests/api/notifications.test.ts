/**
 * Notifications and integrations against the running app (step 2.12): in-app notifications with
 * read state and choices (COMM-3, PRT-16), staff notices by permission and data scope, email
 * wording per language (COMM-1 editor), web push devices (BEY-16) and outgoing webhooks (API-4).
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { deliverDueWebhooks } from '@fb/ingest';
import { notifyStaff, queueEmail } from '@fb/mail';
import { verifyPostbackSignature } from '@fb/shared/postbacks';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { RECEIVER_HOST, RECEIVER_LISTEN } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
const run = randomBytes(3).toString('hex');
const endpoints: string[] = [];
const kinds = ['payment_on_hold', 'payment_sent'];

async function partner(status: 'ACTIVE' | 'PENDING' = 'ACTIVE') {
  const p = await createTestUser({ role: 'AFFILIATE', prefix: `nt-${run}`, status });
  const client = new TestClient();
  if (status === 'ACTIVE') expect((await client.signIn(p.email, p.password)).status).toBe(200);
  return { ...p, id: p.affiliate?.id as string, client };
}

async function email(
  p: Awaited<ReturnType<typeof partner>>,
  kind: string,
  data: Record<string, unknown> = {},
) {
  return queueEmail(prisma, {
    kind,
    to: p.email,
    userId: p.user.id,
    affiliateId: p.id,
    data: { amountCents: 125_000, currency: 'USD', reason: 'Held for a check', ...data },
    dedupeKey: `${kind}:${run}:${randomBytes(4).toString('hex')}`,
  });
}

// ── Funded Beyond's own system, receiving webhooks ──
interface Hit {
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}
let server: Server;
let receiver = '';
let hits: Hit[] = [];
let answers: number[] = [];

beforeAll(async () => {
  [admin, analyst] = await Promise.all([signInStaff('super_admin'), signInStaff('analyst')]);
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      hits.push({ url: `${receiver}${req.url}`, headers: req.headers, body });
      res.writeHead(answers.shift() ?? 200).end('ok');
    });
  });
  await new Promise<void>((r) => server.listen(0, RECEIVER_LISTEN, r));
  receiver = `http://${RECEIVER_HOST}:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  hits = [];
  answers = [];
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await prisma.webhookDelivery.deleteMany({ where: { endpointId: { in: endpoints } } });
  await prisma.webhookEndpoint.deleteMany({ where: { id: { in: endpoints } } });
  await prisma.emailTemplate.deleteMany({ where: { brandId: DEFAULT_BRAND_ID, kind: { in: kinds } } });
  await cleanup();
});

describe('in-app notifications (COMM-3, PRT-16)', () => {
  it('an email to a partner shows under their bell, and can be marked read', async () => {
    const p = await partner();
    const other = await partner();
    await email(p, 'payment_on_hold');
    const list = await p.client.request('/api/notifications');
    expect(list.status).toBe(200);
    expect(list.body.unread).toBe(1);
    const [n] = list.body.items;
    expect(n).toMatchObject({
      kind: 'payment_on_hold',
      url: '/affiliate/payouts',
      read: false,
      body: 'Held for a check',
    });
    expect(n.title).toMatch(/on hold/i);

    // Another person cannot see or mark it
    expect((await other.client.request('/api/notifications')).body.items).toHaveLength(0);
    await other.client.request('/api/notifications/read', { json: { ids: [n.id] } });
    expect((await p.client.request('/api/notifications')).body.unread).toBe(1);

    const latest = await p.client.request('/api/notifications/latest');
    expect(latest.body.notification.id).toBe(n.id);
    expect((await p.client.request('/api/notifications/read', { json: { ids: [n.id] } })).body.marked).toBe(
      1,
    );
    expect((await p.client.request('/api/notifications')).body.unread).toBe(0);
    expect((await p.client.request('/api/notifications/latest')).body.notification).toBeNull();
    expect((await p.client.request('/api/notifications/read', { json: {} })).status).toBe(400);
  });

  it('needs a session', async () => {
    expect((await new TestClient().request('/api/notifications')).status).toBe(401);
  });

  it('follows the person’s choices; required categories stay on', async () => {
    const p = await partner();
    const s = await p.client.request('/api/notifications/settings');
    expect(s.body.audience).toBe('partner');
    expect(s.body.categories.map((c: { key: string }) => c.key)).toContain('new_commission');
    expect(s.body.categories.map((c: { key: string }) => c.key)).not.toContain('applications');
    const saved = await p.client.request('/api/notifications/settings', {
      method: 'PUT',
      json: {
        locale: 'es',
        categories: [
          { key: 'new_commission', inApp: false },
          { key: 'account', inApp: false, push: false },
          { key: 'applications', inApp: true },
        ],
      },
    });
    expect(saved.status).toBe(200);
    const cat = (k: string) => saved.body.categories.find((c: { key: string }) => c.key === k);
    expect(cat('new_commission')).toMatchObject({ inApp: false, push: false });
    expect(cat('account')).toMatchObject({ inApp: true, push: false, required: true });
    expect(saved.body.locale).toBe('es');
    expect(
      (await p.client.request('/api/notifications/settings', { method: 'PUT', json: { locale: 'xx' } }))
        .status,
    ).toBe(400);

    await email(p, 'new_commission', { at: new Date().toISOString() });
    await email(p, 'payment_sent');
    const items = (await p.client.request('/api/notifications')).body.items;
    expect(items.map((i: { kind: string }) => i.kind)).toEqual(['payment_sent']);
  });
});

describe('staff notices by permission and data scope', () => {
  it('reaches staff who hold the permission and can see the partner', async () => {
    const p = await partner();
    const manager = await signInStaff('affiliate_manager');
    await prisma.user.update({ where: { id: manager.user.id }, data: { dataScope: 'ASSIGNED' } });
    const key = `test-notice:${run}`;
    const notice = {
      permission: 'affiliates.view' as const,
      affiliateId: p.id,
      category: 'applications' as const,
      kind: 'staff.test',
      title: 'Something about a partner',
      url: `/admin/partners/${p.id}`,
    };
    await notifyStaff(prisma, { ...notice, dedupeKey: key });
    const got = async (s: Staff) =>
      (await s.client.request('/api/notifications')).body.items.filter(
        (i: { kind: string }) => i.kind === 'staff.test',
      );
    expect(await got(admin)).toHaveLength(1);
    expect(await got(manager)).toHaveLength(0); // not their partner
    await prisma.affiliate.update({ where: { id: p.id }, data: { managerId: manager.user.id } });
    await notifyStaff(prisma, { ...notice, dedupeKey: `${key}:2` });
    expect(await got(manager)).toHaveLength(1);
    // The same key twice makes one
    await notifyStaff(prisma, { ...notice, dedupeKey: `${key}:2` });
    expect(await got(manager)).toHaveLength(1);
    const s = await manager.client.request('/api/notifications/settings');
    expect(s.body.audience).toBe('staff');
    expect(s.body.categories.map((c: { key: string }) => c.key)).toContain('fraud');
  });

  it('a new application notifies staff who approve partners', async () => {
    const c = new TestClient();
    const { signupFields } = await import('../helpers/db');
    const { uniqueEmail } = await import('../helpers/env');
    const emailAddress = uniqueEmail(`nt-apply-${run}`);
    const reg = await c.request('/api/auth/register', {
      json: {
        name: `Applicant ${run}`,
        email: emailAddress,
        password: `P-${randomBytes(9).toString('base64url')}`,
        ...(await signupFields()),
      },
    });
    expect(reg.status).toBe(200);
    const u = await prisma.user.findUniqueOrThrow({
      where: { email: emailAddress },
      include: { affiliates: true },
    });
    const { trackUser } = await import('../helpers/db');
    trackUser(u.id);
    const items = (await admin.client.request('/api/notifications')).body.items;
    const n = items.find(
      (i: { kind: string; url: string }) =>
        i.kind === 'staff.application' && i.url.includes(u.affiliates[0]?.id as string),
    );
    if (u.status === 'PENDING') expect(n?.title).toContain(`Applicant ${run}`);
  });
});

describe('email wording per language (COMM-1 editor)', () => {
  it('saves, previews, uses the recipient’s language and resets', async () => {
    const url = '/api/admin/emails/templates/payment_on_hold';
    const info = await admin.client.request(url);
    expect(info.status).toBe(200);
    expect(info.body.placeholders).toContain('amount');
    expect(info.body.placeholders).toContain('firstName');
    expect(info.body.builtIn.subject).toBeTruthy();

    expect(
      (await admin.client.request(url, { method: 'PUT', json: { locale: 'es', subject: 'Hola {nope}' } }))
        .status,
    ).toBe(400);
    expect(
      (await analyst.client.request(url, { method: 'PUT', json: { locale: 'es', subject: 'x' } })).status,
    ).toBe(403);
    const put = await admin.client.request(url, {
      method: 'PUT',
      json: {
        locale: 'es',
        subject: 'Pago retenido: {amount}',
        body: 'Hola {firstName}.\n\nLo revisamos pronto.',
      },
    });
    expect(put.status).toBe(200);
    expect((await admin.client.request(url)).body.overrides.map((o: { locale: string }) => o.locale)).toEqual(
      ['es'],
    );
    const preview = await admin.client.request('/api/admin/emails/preview?kind=payment_on_hold&locale=es');
    expect(preview.body.subject).toBe('Pago retenido: $1,250.00');
    const draft = await admin.client.request('/api/admin/emails/preview', {
      json: { kind: 'payment_on_hold', heading: 'Un momento' },
    });
    expect(draft.body.html).toContain('Un momento');

    // A partner who chose Spanish gets it; English falls back to the built-in text
    const es = await partner();
    await prisma.user.update({ where: { id: es.user.id }, data: { locale: 'es' } });
    const en = await partner();
    const idEs = await email(es, 'payment_on_hold', { amountCents: 2_000 });
    const idEn = await email(en, 'payment_on_hold', { amountCents: 2_000 });
    const m = await prisma.emailMessage.findMany({ where: { id: { in: [idEs, idEn] as string[] } } });
    expect(m.find((x) => x.id === idEs)).toMatchObject({ locale: 'es', subject: 'Pago retenido: $20.00' });
    expect(m.find((x) => x.id === idEn)?.subject).toBe(info.body.builtIn.subject);
    // The recipient's name is added for {firstName}
    expect((m.find((x) => x.id === idEs)?.data as { name?: string } | undefined)?.name).toBe(
      'Test AFFILIATE',
    );
    // The in-app notice uses the same wording
    expect((await es.client.request('/api/notifications')).body.items[0].title).toBe('Pago retenido: $20.00');

    const reset = await admin.client.request(`${url}?locale=es`, { method: 'DELETE' });
    expect(reset.body.reset).toBe(true);
    expect((await admin.client.request(url)).body.overrides).toEqual([]);
    expect((await admin.client.request('/api/admin/emails/templates/nope')).status).toBe(404);
  });
});

describe('web push devices (BEY-16)', () => {
  const endpoint = `https://fcm.googleapis.com/fcm/send/test-${run}`;
  const keys = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };

  it('saves this browser, refuses other hosts, moves a device to whoever signs in, removes it', async () => {
    const p = await partner();
    const q = await partner();
    const s = await p.client.request('/api/notifications/settings');
    expect(s.body.push.available).toBe(true);
    expect(s.body.push.publicKey).toMatch(/^[A-Za-z0-9_-]{80,90}$/);

    expect(
      (
        await p.client.request('/api/notifications/push', {
          json: { endpoint: 'https://evil.example/x', keys },
        })
      ).status,
    ).toBe(422);
    const made = await p.client.request('/api/notifications/push', { json: { endpoint, keys } });
    expect(made.status).toBe(201);
    expect((await p.client.request('/api/notifications/settings')).body.push.devices).toHaveLength(1);

    // A notification for someone with a device is marked for push
    await email(p, 'payment_sent');
    const n = await prisma.notification.findFirstOrThrow({
      where: { userId: p.user.id, kind: 'payment_sent' },
    });
    expect(n.pushPending).toBe(true);

    // The same browser, another person: it moves
    expect((await q.client.request('/api/notifications/push', { json: { endpoint, keys } })).status).toBe(
      201,
    );
    expect((await p.client.request('/api/notifications/settings')).body.push.devices).toHaveLength(0);
    const dev = (await q.client.request('/api/notifications/settings')).body.push.devices[0];
    expect(
      (await p.client.request('/api/notifications/push', { method: 'DELETE', json: { id: dev.id } })).body
        .removed,
    ).toBe(0);
    expect(
      (await q.client.request('/api/notifications/push', { method: 'DELETE', json: { id: dev.id } })).body
        .removed,
    ).toBe(1);
  });
});

describe('outgoing webhooks (API-4)', () => {
  async function create(events: string[]) {
    const res = await admin.client.request('/api/admin/webhooks', {
      json: { name: `CRM ${run}`, url: `${receiver}/hooks`, events },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    endpoints.push(res.body.webhook.id);
    return { id: res.body.webhook.id as string, secret: res.body.secret as string };
  }

  it('adds one with a secret shown once, checks input and permissions', async () => {
    const bad = await admin.client.request('/api/admin/webhooks', {
      json: { name: 'x', url: 'ftp://example.com/x', events: ['payment.sent'] },
    });
    expect(bad.status).toBe(400);
    expect(
      (
        await admin.client.request('/api/admin/webhooks', {
          json: { name: 'x', url: `${receiver}/x`, events: ['nope'] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await analyst.client.request('/api/admin/webhooks', {
          json: { name: 'x', url: `${receiver}/x`, events: ['payment.sent'] },
        })
      ).status,
    ).toBe(403);
    const w = await create(['partner.approved', 'payment.sent']);
    expect(w.secret).toMatch(/^whsec_/);
    const list = await admin.client.request('/api/admin/webhooks');
    expect(JSON.stringify(list.body)).not.toContain(w.secret);
    expect(list.body.events.length).toBeGreaterThan(10);
  });

  it('sends a signed test, queues real events, retries, resends, rotates and deletes', async () => {
    const w = await create(['partner.approved', 'partner.suspended']);
    const test = await admin.client.request(`/api/admin/webhooks/${w.id}/test`, {
      json: { type: 'partner.suspended' },
    });
    expect(test.body.result.status).toBe('SENT');
    expect(hits).toHaveLength(1);
    const hit = hits[0] as Hit;
    expect(hit.headers['x-fb-event']).toBe('partner.suspended');
    expect(hit.headers['user-agent']).toMatch(/FundedBeyond-Webhooks/);
    expect(
      verifyPostbackSignature(w.secret, String(hit.headers['x-fb-signature']), {
        method: 'POST',
        url: hit.url,
        body: hit.body,
      }),
    ).toBe(true);
    expect(JSON.parse(hit.body)).toMatchObject({ type: 'partner.suspended', data: { status: 'SUSPENDED' } });

    // Approving a partner queues partner.approved; the worker sends it
    const p = await partner('PENDING');
    const approve = await admin.client.request(`/api/admin/affiliates/${p.id}`, {
      method: 'PATCH',
      json: { status: 'ACTIVE' },
    });
    expect(approve.status, JSON.stringify(approve.body)).toBe(200);
    const queued = await prisma.webhookDelivery.findFirstOrThrow({
      where: { endpointId: w.id, isTest: false },
    });
    expect(queued).toMatchObject({ eventType: 'partner.approved', status: 'PENDING' });
    expect(JSON.parse(queued.body).data).toMatchObject({
      partner_id: p.id,
      status: 'ACTIVE',
      previous_status: 'PENDING',
    });

    hits = [];
    answers = [503];
    let r = await deliverDueWebhooks(prisma, { endpointIds: [w.id], allowPrivateNetworks: true });
    expect(r).toMatchObject({ retrying: 1 });
    expect(hits[0]?.headers['x-fb-delivery']).toBe(queued.id);

    // A 4xx ends it; "Resend" tries again with the same delivery ID
    await prisma.webhookDelivery.update({ where: { id: queued.id }, data: { nextAttemptAt: new Date() } });
    answers = [400];
    r = await deliverDueWebhooks(prisma, { endpointIds: [w.id], allowPrivateNetworks: true });
    expect(r).toMatchObject({ failed: 1 });
    const log = await admin.client.request(`/api/admin/webhooks/deliveries?endpointId=${w.id}&status=FAILED`);
    expect(log.body.deliveries[0]).toMatchObject({ id: queued.id, attempts: 2, responseCode: 400 });
    // Staff who manage integrations hear about it
    const notices = (await admin.client.request('/api/notifications')).body.items;
    expect(notices.some((n: { kind: string }) => n.kind === 'staff.webhook_failing')).toBe(true);

    hits = [];
    const resent = await admin.client.request(`/api/admin/webhooks/deliveries/${queued.id}`, {
      method: 'POST',
    });
    expect(resent.body.result.status).toBe('SENT');
    expect(hits[0]?.headers['x-fb-delivery']).toBe(queued.id);
    expect(
      (await admin.client.request(`/api/admin/webhooks/deliveries/${queued.id}`, { method: 'POST' })).status,
    ).toBe(409);

    // Paused: waiting deliveries are skipped
    await admin.client.request(`/api/admin/webhooks/${w.id}`, { method: 'PATCH', json: { isActive: false } });
    expect(
      (
        await admin.client.request(`/api/admin/affiliates/${p.id}`, {
          method: 'PATCH',
          json: { status: 'SUSPENDED', reason: 'Test' },
        })
      ).status,
    ).toBe(200);
    expect(
      await prisma.webhookDelivery.count({
        where: { endpointId: w.id, eventType: 'partner.suspended', isTest: false },
      }),
    ).toBe(0);

    const rotated = await admin.client.request(`/api/admin/webhooks/${w.id}`, {
      method: 'PATCH',
      json: { rotateSecret: true },
    });
    expect(rotated.body.secret).toMatch(/^whsec_/);
    expect(rotated.body.secret).not.toBe(w.secret);
    expect((await admin.client.request(`/api/admin/webhooks/${w.id}`, { method: 'DELETE' })).status).toBe(
      200,
    );
    // The log stays
    expect(await prisma.webhookDelivery.count({ where: { id: queued.id } })).toBe(1);
    await prisma.webhookDelivery.deleteMany({ where: { id: queued.id } });
  });
});
