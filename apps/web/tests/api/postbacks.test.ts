/**
 * Postbacks through the running app (SPEC API-2, API-3): a partner adds one, gets its signing
 * secret once, tests it against a local server standing in for their tracker, pauses it, turns on
 * debug mode and resends a failed call. Partners cannot touch each other's postbacks. Staff see
 * every postback and call, pause and resend with integrations.manage, and decide whether a
 * partner's postbacks carry sale amounts (affiliates.manage).
 *
 * Needs POSTBACKS_ALLOW_PRIVATE_NETWORKS=true in the app's environment (local.env) so the app may
 * call the local server.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { deliverDuePostbacks, ingestEvent } from '@fb/ingest';
import { verifyPostbackSignature } from '@fb/shared/postbacks';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { RECEIVER_HOST, RECEIVER_LISTEN } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
let finance: Staff;
const partner = new TestClient();
const other = new TestClient();
let affiliate: { id: string; referralCode: string };
let otherAffiliate: { id: string; referralCode: string };
const run = randomBytes(3).toString('hex');
const source = `pbw_${run}`;

interface Hit {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}
let server: Server;
let base = '';
let hits: Hit[] = [];
let answers: number[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      hits.push({ method: req.method ?? '', url: `${base}${req.url}`, headers: req.headers, body });
      const status = answers.shift() ?? 200;
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(status === 200 ? 'received' : 'nope');
    });
  });
  await new Promise<void>((r) => server.listen(0, RECEIVER_LISTEN, r));
  base = `http://${RECEIVER_HOST}:${(server.address() as AddressInfo).port}`;

  [admin, analyst, finance] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('analyst'),
    signInStaff('finance'),
  ]);
  for (const [client, prefix] of [
    [partner, 'pbw'],
    [other, 'pbw2'],
  ] as const) {
    const made = await createTestUser({ role: 'AFFILIATE', prefix });
    if (!made.affiliate) throw new Error('no affiliate');
    if (client === partner) affiliate = made.affiliate;
    else otherAffiliate = made.affiliate;
    expect((await client.signIn(made.email, made.password)).status).toBe(200);
  }
});

beforeEach(() => {
  hits = [];
  answers = [];
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup(); // users → affiliates → postbacks and deliveries
});

const url = (q = 'cid={click_id}&e={event}&p={commission}&a={amount}') => `${base}/pb?${q}`;
let postbackId = '';
let secret = '';

describe('portal', () => {
  it('explains the options and starts empty', async () => {
    const r = await partner.request('/api/affiliate/postbacks');
    expect(r.status).toBe(200);
    expect(r.body.postbacks).toEqual([]);
    expect(r.body.deliveries).toEqual([]);
    expect(r.body.triggers.map((t: { key: string }) => t.key)).toEqual([
      'SIGNUP',
      'FIRST_PURCHASE',
      'PURCHASE',
      'REFUND',
    ]);
    expect(r.body.macros.find((m: { name: string }) => m.name === 'amount')).toMatchObject({ hidden: true });
    expect(r.body.amountsShared).toBe(false);
  });

  it('checks the URL and campaigns before saving', async () => {
    const bad = await partner.request('/api/affiliate/postbacks', {
      json: { trigger: 'SIGNUP', urlTemplate: `${base}/pb?x={nope}` },
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ error: 'Unknown macro: {nope}', field: 'urlTemplate' });

    const host = await partner.request('/api/affiliate/postbacks', {
      json: { trigger: 'SIGNUP', urlTemplate: 'https://{s1}.example.com/pb' },
    });
    expect(host.status).toBe(400);

    const theirs = await prisma.campaign.create({
      data: { affiliateId: otherAffiliate.id, key: 'x', name: 'X' },
    });
    const foreign = await partner.request('/api/affiliate/postbacks', {
      json: { trigger: 'SIGNUP', urlTemplate: url(), campaignIds: [theirs.id] },
    });
    expect(foreign.status).toBe(400);
    expect(foreign.body.field).toBe('campaignIds');
  });

  it('adds a postback and shows its secret once', async () => {
    const r = await partner.request('/api/affiliate/postbacks', {
      json: { trigger: 'FIRST_PURCHASE', urlTemplate: url() },
    });
    expect(r.status).toBe(201);
    expect(r.body.secret).toMatch(/^pbs_[A-Za-z0-9_-]{43}$/);
    expect(r.body.postback).toMatchObject({ trigger: 'FIRST_PURCHASE', method: 'GET', isActive: true });
    expect(r.body.postback).not.toHaveProperty('secretEnc');
    postbackId = r.body.postback.id;
    secret = r.body.secret;
    const row = await prisma.postback.findUniqueOrThrow({ where: { id: postbackId } });
    expect(row.secretEnc).not.toContain(secret.slice(4));

    const list = await partner.request('/api/affiliate/postbacks');
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(list.body.postbacks).toHaveLength(1);
  });

  it('sends a signed test and logs it', async () => {
    const r = await partner.request(`/api/affiliate/postbacks/${postbackId}`, { json: { action: 'test' } });
    expect(r.status).toBe(200);
    expect(r.body.result).toMatchObject({ status: 'SENT', responseCode: 200 });
    expect(hits).toHaveLength(1);
    const hit = hits[0] as Hit;
    expect(hit.headers['x-fb-test']).toBe('1');
    expect(Object.fromEntries(new URL(hit.url).searchParams)).toMatchObject({
      cid: 'test-click-id',
      e: 'first_purchase',
      p: '15.00',
      a: '',
    });
    expect(
      verifyPostbackSignature(secret, hit.headers['x-fb-signature'] as string, {
        method: 'GET',
        url: hit.url,
      }),
    ).toBe(true);

    const log = await partner.request('/api/affiliate/postbacks');
    expect(log.body.deliveries[0]).toMatchObject({ isTest: true, status: 'SENT', responseCode: 200 });
  });

  it('replaces the secret: calls are signed with the new one', async () => {
    const r = await partner.request(`/api/affiliate/postbacks/${postbackId}`, {
      json: { action: 'rotate-secret' },
    });
    expect(r.status).toBe(200);
    expect(r.body.secret).not.toBe(secret);
    await partner.request(`/api/affiliate/postbacks/${postbackId}`, { json: { action: 'test' } });
    const hit = hits[0] as Hit;
    const req = { method: 'GET', url: hit.url };
    expect(verifyPostbackSignature(secret, hit.headers['x-fb-signature'] as string, req)).toBe(false);
    expect(verifyPostbackSignature(r.body.secret, hit.headers['x-fb-signature'] as string, req)).toBe(true);
    secret = r.body.secret;
  });

  it('keeps partners apart', async () => {
    for (const [path, init] of [
      [`/api/affiliate/postbacks/${postbackId}`, { method: 'PATCH', json: { isActive: false } }],
      [`/api/affiliate/postbacks/${postbackId}`, { method: 'DELETE' }],
      [`/api/affiliate/postbacks/${postbackId}`, { json: { action: 'test' } }],
      [`/api/affiliate/postbacks/${postbackId}`, { json: { action: 'rotate-secret' } }],
    ] as const) {
      expect((await other.request(path, init)).status).toBe(404);
    }
    const delivery = await prisma.postbackDelivery.findFirstOrThrow({ where: { postbackId } });
    expect(
      (await other.request(`/api/affiliate/postbacks/deliveries/${delivery.id}`, { method: 'POST' })).status,
    ).toBe(404);
    expect((await other.request('/api/affiliate/postbacks')).body.postbacks).toEqual([]);
    // Staff and anonymous callers do not use the portal API
    expect((await admin.client.request('/api/affiliate/postbacks')).status).toBe(403);
    expect((await new TestClient().request('/api/affiliate/postbacks')).status).toBe(401);
  });

  it('fires on a real first purchase; a failed call can be resent', async () => {
    const click = await prisma.click.create({ data: { affiliateId: affiliate.id, createdAt: new Date() } });
    const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
    const trader = { externalId: `tr-${run}` };
    await ingestEvent(
      prisma,
      {
        type: 'SIGNUP',
        externalId: `su-${run}`,
        occurredAt: new Date(),
        trader,
        attribution: { clickId: click.id },
        raw: {},
      },
      ctx,
    );
    const buy = await ingestEvent(
      prisma,
      {
        type: 'PURCHASE',
        externalId: `o-${run}`,
        occurredAt: new Date(),
        trader,
        amountCents: 50_000,
        currency: 'USD',
        raw: {},
      },
      ctx,
    );
    expect(buy.status).toBe('PROCESSED');

    answers = [400];
    expect(
      await deliverDuePostbacks(prisma, { allowPrivateNetworks: true, affiliateIds: [affiliate.id] }),
    ).toMatchObject({
      failed: 1,
    });
    const log = await partner.request('/api/affiliate/postbacks?status=FAILED');
    expect(log.body.deliveries).toHaveLength(1);
    const failed = log.body.deliveries[0];
    expect(failed).toMatchObject({ isTest: false, status: 'FAILED', responseCode: 400, error: 'HTTP 400' });
    expect(Object.fromEntries(new URL(failed.url).searchParams)).toMatchObject({
      cid: click.id,
      e: 'first_purchase',
    });

    const resent = await partner.request(`/api/affiliate/postbacks/deliveries/${failed.id}`, {
      method: 'POST',
    });
    expect(resent.status).toBe(200);
    expect(resent.body.result).toMatchObject({ status: 'SENT', responseCode: 200 });
    expect(
      (await partner.request(`/api/affiliate/postbacks/deliveries/${failed.id}`, { method: 'POST' })).status,
    ).toBe(409);
  });

  it('pauses and turns on debug mode', async () => {
    const r = await partner.request(`/api/affiliate/postbacks/${postbackId}`, {
      method: 'PATCH',
      json: { isActive: false, debug: true },
    });
    expect(r.status).toBe(200);
    expect(r.body.postback.isActive).toBe(false);
    expect(new Date(r.body.postback.debugUntil).getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    // A paused postback can still be tested; debug mode keeps the answer
    await partner.request(`/api/affiliate/postbacks/${postbackId}`, { json: { action: 'test' } });
    const log = await partner.request('/api/affiliate/postbacks');
    expect(log.body.deliveries[0]).toMatchObject({ isTest: true, responseBody: 'received' });
  });
});

describe('back office', () => {
  it('lets staff with integrations.view see every postback and call', async () => {
    const r = await analyst.client.request(`/api/admin/postbacks?affiliateId=${affiliate.id}&test=include`);
    expect(r.status).toBe(200);
    expect(r.body.postbacks).toHaveLength(1);
    expect(r.body.postbacks[0].partner).toMatchObject({ id: affiliate.id, code: affiliate.referralCode });
    expect(r.body.deliveries.length).toBeGreaterThanOrEqual(4);
    expect(r.body.summary).toMatchObject({ active: 0, sent24h: 1 });
    const realOnly = await analyst.client.request(`/api/admin/postbacks?affiliateId=${affiliate.id}`);
    expect(realOnly.body.deliveries.every((d: { isTest: boolean }) => !d.isTest)).toBe(true);
    expect((await finance.client.request('/api/admin/postbacks')).status).toBe(403);
  });

  it('needs integrations.manage to pause or resend', async () => {
    const delivery = await prisma.postbackDelivery.findFirstOrThrow({ where: { postbackId, isTest: false } });
    await prisma.postbackDelivery.update({ where: { id: delivery.id }, data: { status: 'FAILED' } });
    expect(
      (
        await analyst.client.request(`/api/admin/postbacks/${postbackId}`, {
          method: 'PATCH',
          json: { isActive: true },
        })
      ).status,
    ).toBe(403);
    expect(
      (await analyst.client.request(`/api/admin/postbacks/deliveries/${delivery.id}`, { method: 'POST' }))
        .status,
    ).toBe(403);
    const on = await admin.client.request(`/api/admin/postbacks/${postbackId}`, {
      method: 'PATCH',
      json: { isActive: true },
    });
    expect(on.status).toBe(200);
    expect(on.body.postback.isActive).toBe(true);
    const resent = await admin.client.request(`/api/admin/postbacks/deliveries/${delivery.id}`, {
      method: 'POST',
    });
    expect(resent.body.result).toMatchObject({ status: 'SENT' });
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'POSTBACK_RESENT', objectId: delivery.id },
    });
    expect(audit).not.toBeNull();
  });

  it('shares sale amounts only when staff allow it', async () => {
    const path = `/api/admin/affiliates/${affiliate.id}/postback-settings`;
    expect((await finance.client.request(path, { method: 'PUT', json: { shareAmounts: true } })).status).toBe(
      403,
    );
    expect((await admin.client.request(path, { method: 'PUT', json: { shareAmounts: true } })).status).toBe(
      200,
    );
    const detail = await admin.client.request(`/api/admin/affiliates/${affiliate.id}`);
    expect(detail.body.postbacks).toEqual({ shareAmounts: true, active: 1, paused: 0 });

    const portal = await partner.request('/api/affiliate/postbacks');
    expect(portal.body.amountsShared).toBe(true);
    expect(portal.body.macros.find((m: { name: string }) => m.name === 'amount').hidden).toBe(false);
    await partner.request(`/api/affiliate/postbacks/${postbackId}`, { json: { action: 'test' } });
    expect(new URL((hits[0] as Hit).url).searchParams.get('a')).toBe('100.00');
  });

  it('keeps the log when a partner deletes a postback', async () => {
    const before = await prisma.postbackDelivery.count({ where: { affiliateId: affiliate.id } });
    expect(
      (await partner.request(`/api/affiliate/postbacks/${postbackId}`, { method: 'DELETE' })).status,
    ).toBe(200);
    expect(await prisma.postback.count({ where: { id: postbackId } })).toBe(0);
    expect(
      await prisma.postbackDelivery.count({ where: { affiliateId: affiliate.id, postbackId: null } }),
    ).toBe(before);
  });
});
