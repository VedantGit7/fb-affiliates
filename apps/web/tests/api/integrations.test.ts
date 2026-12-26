/**
 * Integrations admin against the running app and API (SPEC MTR-7, EVT-10): connectors, write-only
 * credentials, the signing secret shown once and accepted by the Events API, "Sync now", the
 * event log and permissions.
 */
import { randomBytes } from 'node:crypto';
import { signEventsRequest } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, prisma } from '../helpers/db';
import { API_URL } from '../helpers/env';
import { signInStaff } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
let marketing: Staff;
const run = randomBytes(3).toString('hex');
const connectors: string[] = [];

beforeAll(async () => {
  [admin, analyst, marketing] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('analyst'),
    signInStaff('marketing'),
  ]);
});

afterAll(async () => {
  const traderIds = (
    await prisma.platformEvent.findMany({
      where: { connectorId: { in: connectors } },
      select: { traderId: true },
    })
  )
    .map((e) => e.traderId)
    .filter((x): x is string => !!x);
  await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
  await prisma.trader.deleteMany({ where: { id: { in: traderIds } } });
  await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
  await cleanup();
});

describe('connectors', () => {
  it('creates an Events API connector, shows its secret once, and the API accepts it', async () => {
    const created = await admin.client.request('/api/admin/integrations', {
      json: { platform: 'events_api', name: `Website ${run}`, environment: 'SANDBOX' },
    });
    expect(created.status).toBe(201);
    const id = created.body.connector.id;
    connectors.push(id);
    const secret: string = created.body.signingSecret;
    expect(secret).toMatch(/^fbsk_/);
    expect(created.body.connector).toMatchObject({
      status: 'PAUSED',
      credentialsSet: ['signingSecret'],
      eventsUrl: `${API_URL}/v1/events`,
    });

    // Never returned again
    const list = await admin.client.request('/api/admin/integrations');
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(list.body.platforms.map((p: { key: string }) => p.key)).toEqual(
      expect.arrayContaining(['match_trader', 'events_api']),
    );

    const send = (body: string, key = secret) =>
      fetch(`${API_URL}/v1/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-fb-connector': id,
          'x-fb-signature': signEventsRequest(body, key),
        },
        body,
      });
    const body = JSON.stringify({
      events: [
        {
          type: 'SIGNUP',
          id: `su-${run}`,
          occurred_at: new Date().toISOString(),
          trader: { id: `tr-${run}` },
        },
      ],
    });
    expect((await send(body)).status).toBe(403); // paused

    expect(
      (
        await admin.client.request(`/api/admin/integrations/${id}`, {
          method: 'PATCH',
          json: { status: 'ACTIVE' },
        })
      ).status,
    ).toBe(200);
    const ok = await send(body);
    expect(ok.status).toBe(200);
    expect((await ok.json()).results[0]).toMatchObject({ status: 'UNATTRIBUTED', duplicate: false });

    // Rotating replaces the secret: the old one stops working
    const rotated = await admin.client.request(`/api/admin/integrations/${id}`, {
      method: 'PATCH',
      json: { rotateSigningSecret: true },
    });
    expect(rotated.body.signingSecret).toMatch(/^fbsk_/);
    expect((await send(body)).status).toBe(401);
    expect((await send(body, rotated.body.signingSecret)).status).toBe(200);

    // The audit log names what changed, never the values
    const audit = await prisma.auditLog.findMany({ where: { objectId: id }, orderBy: { createdAt: 'asc' } });
    expect(audit.map((a) => a.action)).toEqual(['connector.create', 'connector.update', 'connector.update']);
    expect(JSON.stringify(audit)).not.toContain(rotated.body.signingSecret);
  });

  it('keeps credentials write-only and checks them before activating', async () => {
    const created = await admin.client.request('/api/admin/integrations', {
      json: {
        platform: 'match_trader',
        name: `MT ${run}`,
        environment: 'SIMULATOR',
        baseUrl: 'http://127.0.0.1:4010',
      },
    });
    const id = created.body.connector.id;
    connectors.push(id);
    expect(created.body.signingSecret).toBeNull();

    const early = await admin.client.request(`/api/admin/integrations/${id}`, {
      method: 'PATCH',
      json: { status: 'ACTIVE' },
    });
    expect(early.status).toBe(400);
    expect(early.body.error).toMatch(/apiToken, webhookSecret/);

    const token = `tok-${randomBytes(8).toString('hex')}`;
    const set = await admin.client.request(`/api/admin/integrations/${id}`, {
      method: 'PATCH',
      json: {
        credentials: { apiToken: token, webhookSecret: 'whsec' },
        status: 'ACTIVE',
        settings: { registration: { hosts: ['register.example.com'], params: { cid: '{click_id}' } } },
      },
    });
    expect(set.status).toBe(200);
    expect(set.body.connector.credentialsSet).toEqual(['apiToken', 'webhookSecret']);
    expect(JSON.stringify(set.body)).not.toContain(token);
    const row = await prisma.connector.findUniqueOrThrow({ where: { id } });
    expect(row.credentialsEncrypted).not.toContain(token);

    const bad = await admin.client.request(`/api/admin/integrations/${id}`, {
      method: 'PATCH',
      json: { settings: { registration: { hosts: ['https://x.com/path'], params: {} } } },
    });
    expect(bad.status).toBe(400);
    expect(
      (
        await admin.client.request(`/api/admin/integrations/${id}`, {
          method: 'PATCH',
          json: { credentials: { nope: 'x' } },
        })
      ).status,
    ).toBe(400);

    // "Sync now" queues one run; a second click while it waits is refused
    const sync = await admin.client.request(`/api/admin/integrations/${id}/sync`, { json: { kind: 'FULL' } });
    expect(sync.status).toBe(202);
    expect((await admin.client.request(`/api/admin/integrations/${id}/sync`, { json: {} })).status).toBe(409);
    const runs = await admin.client.request(`/api/admin/integrations/${id}/runs`);
    expect(runs.body.runs[0]).toMatchObject({ kind: 'FULL', status: 'QUEUED', triggeredBy: admin.user.id });
  });
});

describe('event log', () => {
  it('filters events and shows one with its payload', async () => {
    const list = await admin.client.request(`/api/admin/events?q=tr-${run}`);
    expect(list.status).toBe(200);
    expect(list.body.events).toHaveLength(1);
    expect(list.body.events[0]).toMatchObject({ type: 'SIGNUP', status: 'UNATTRIBUTED' });
    const one = await admin.client.request(`/api/admin/events/${list.body.events[0].id}`);
    expect(one.body.event.payload.raw).toMatchObject({ id: `su-${run}` });
    expect((await admin.client.request('/api/admin/events?status=NOPE')).status).toBe(400);

    const retry = await admin.client.request(`/api/admin/events/${list.body.events[0].id}/retry`, {
      json: {},
    });
    expect(retry.status).toBe(200);
    expect(retry.body.result.status).toBe('UNATTRIBUTED');
  });

  it('follows the permissions: analysts read, marketing sees nothing', async () => {
    expect((await analyst.client.request('/api/admin/integrations')).status).toBe(200);
    expect((await analyst.client.request('/api/admin/events')).status).toBe(200);
    const create = await analyst.client.request('/api/admin/integrations', {
      json: { platform: 'events_api', name: 'x', environment: 'LIVE' },
    });
    expect(create.status).toBe(403);
    expect((await marketing.client.request('/api/admin/integrations')).status).toBe(403);
    expect((await marketing.client.request('/api/admin/events')).status).toBe(403);
  });
});

describe('payment providers and other platforms (EVT-8, MTR-8)', () => {
  const create = async (platform: string, baseUrl?: string) => {
    const res = await admin.client.request('/api/admin/integrations', {
      json: { platform, name: `${platform} ${run}`, environment: 'SIMULATOR', baseUrl },
    });
    expect(res.status).toBe(201);
    connectors.push(res.body.connector.id);
    return res.body.connector;
  };
  const patch = (id: string, json: unknown) =>
    admin.client.request(`/api/admin/integrations/${id}`, { method: 'PATCH', json });

  it('activates Stripe only once staff say whose trader IDs it sends', async () => {
    const c = await create('stripe');
    expect(c).toMatchObject({
      webhookUrl: `${API_URL}/webhooks/stripe/${c.id}`,
      hasSync: false,
      credentialFields: ['webhookSecret'],
    });
    expect(c.webhookEvents).toContain('checkout.session.completed');

    const credentials = { webhookSecret: `whsec_${run}` };
    const early = await patch(c.id, { credentials, status: 'ACTIVE' });
    expect(early.status).toBe(400);
    expect(early.body.error).toMatch(/whose trader IDs/);
    // Stripe has no traders of its own
    expect((await patch(c.id, { settings: { traderPlatform: 'stripe' } })).status).toBe(400);

    const ok = await patch(c.id, {
      credentials,
      status: 'ACTIVE',
      settings: { traderPlatform: 'tradelocker', purchaseFrom: 'payment_intent' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.connector).toMatchObject({ status: 'ACTIVE', credentialsSet: ['webhookSecret'] });
    expect(ok.body.connector.webhookEvents).toContain('payment_intent.succeeded');
    expect(JSON.stringify(ok.body)).not.toContain(credentials.webhookSecret);
  });

  it('sets up TradeLocker with its key, address and kinds of account', async () => {
    const c = await create('tradelocker');
    expect((await patch(c.id, { status: 'ACTIVE' })).body.error).toMatch(/Set apiKey/);
    const noUrl = await patch(c.id, { credentials: { apiKey: 'k' }, status: 'ACTIVE' });
    expect(noUrl.body.error).toMatch(/base URL/);
    expect((await patch(c.id, { settings: { accountTypes: ['PAPER'] } })).status).toBe(400);
    const ok = await patch(c.id, {
      credentials: { apiKey: 'k' },
      baseUrl: 'http://127.0.0.1:1',
      settings: { accountTypes: ['LIVE', 'DEMO'] },
    });
    expect(ok.body.connector).toMatchObject({
      hasSync: true,
      webhookUrl: null,
      settings: { accountTypes: ['LIVE', 'DEMO'] },
    });
  });
});
