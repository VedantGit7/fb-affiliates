/**
 * Outgoing webhooks from platform events (SPEC API-4) against the real database and a local HTTP
 * server standing in for Funded Beyond's CRM: a sign-up, a commission and a refund queue one
 * delivery each for the endpoints that take them; old events (an import) send nothing; the worker
 * signs and sends them.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import type { CanonicalEvent } from '@fb/platforms';
import { verifyPostbackSignature } from '@fb/shared/postbacks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deliverDueWebhooks,
  encryptWebhookSecret,
  type IngestContext,
  ingestEvent,
  queueWebhook,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `wh_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const plans: string[] = [];
const endpoints: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
const at = new Date();

let server: Server;
let base = '';
const hits: { url: string; headers: IncomingMessage['headers']; body: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      hits.push({ url: `${base}${req.url}`, headers: req.headers, body });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await prisma.webhookDelivery.deleteMany({ where: { endpointId: { in: endpoints } } });
  await prisma.webhookEndpoint.deleteMany({ where: { id: { in: endpoints } } });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { affiliate: { userId: { in: users } } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

async function makeAffiliate() {
  const user = await prisma.user.create({
    data: { email: `wh.${run}.${++n}@fb.test`, name: 'Webhook test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `WH${randomBytes(4).toString('hex').toUpperCase()}`,
    },
  });
  const plan = await prisma.commissionPlan.create({
    data: {
      name: uid('plan'),
      type: 'REVSHARE',
      revSharePercent: '10',
      revShareScope: 'ALL_PURCHASES',
      holdDays: 14,
    },
  });
  plans.push(plan.id);
  await prisma.planAssignment.create({
    data: { planId: plan.id, affiliateId: a.id, effectiveFrom: new Date('2026-01-01') },
  });
  return a;
}

async function makeEndpoint(events: string[]) {
  const secret = `whsec_${randomBytes(16).toString('hex')}`;
  const e = await prisma.webhookEndpoint.create({
    data: { name: uid('crm'), url: `${base}/hook`, events, secretEnc: 'pending' },
  });
  endpoints.push(e.id);
  await prisma.webhookEndpoint.update({
    where: { id: e.id },
    data: { secretEnc: encryptWebhookSecret(e.id, secret) },
  });
  return { id: e.id, secret };
}

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type'>, occurredAt = at) =>
  ingestEvent(
    prisma,
    { externalId: uid('ev'), occurredAt, trader: { externalId: uid('tr') }, raw: {}, ...e },
    ctx,
    {
      now: new Date(at.getTime() + 60_000),
    },
  );

describe('webhooks from platform events', () => {
  it('queues a sign-up, a commission and a reversal, once each, for the endpoints that take them', async () => {
    const a = await makeAffiliate();
    const all = await makeEndpoint(['trader.signed_up', 'commission.created', 'commission.reversed']);
    const onlyCommissions = await makeEndpoint(['commission.created']);
    const paused = await makeEndpoint(['commission.created']);
    await prisma.webhookEndpoint.update({ where: { id: paused.id }, data: { isActive: false } });

    const click = await prisma.click.create({
      data: { affiliateId: a.id, createdAt: new Date(at.getTime() - 3_600_000) },
    });
    const trader = { externalId: uid('tr') };
    expect((await ingest({ type: 'SIGNUP', trader, attribution: { clickId: click.id } })).status).toBe(
      'PROCESSED',
    );
    const buy = await ingest({
      type: 'PURCHASE',
      trader,
      amountCents: 20_000,
      currency: 'USD',
      orderId: uid('order'),
    });
    expect(buy.status).toBe('PROCESSED');
    const purchase = await prisma.platformEvent.findUniqueOrThrow({ where: { id: buy.eventId } });
    await ingest({
      type: 'REFUND',
      trader,
      amountCents: 20_000,
      currency: 'USD',
      orderId: purchase.orderId ?? undefined,
      occurredAt: new Date(at.getTime() + 1000),
    });

    const of = (endpointId: string) =>
      prisma.webhookDelivery.findMany({ where: { endpointId }, orderBy: { createdAt: 'asc' } });
    const d = await of(all.id);
    expect(d.map((x) => x.eventType).sort()).toEqual([
      'commission.created',
      'commission.reversed',
      'trader.signed_up',
    ]);
    const signup = JSON.parse(d.find((x) => x.eventType === 'trader.signed_up')?.body as string);
    expect(signup.data).toMatchObject({
      trader_id: trader.externalId,
      partner_id: a.id,
      referral_code: a.referralCode,
    });
    const commission = JSON.parse(d.find((x) => x.eventType === 'commission.created')?.body as string);
    expect(commission.data).toMatchObject({
      partner_id: a.id,
      amount_cents: 2000,
      currency: 'USD',
      tier_level: 0,
    });
    const reversed = JSON.parse(d.find((x) => x.eventType === 'commission.reversed')?.body as string);
    expect(reversed.data).toMatchObject({ commission_id: commission.data.commission_id, reason: 'REFUND' });
    expect((await of(onlyCommissions.id)).map((x) => x.eventType)).toEqual(['commission.created']);
    expect(await of(paused.id)).toHaveLength(0);
    // The same event body for every endpoint (one event ID)
    expect(JSON.parse((await of(onlyCommissions.id))[0]?.body as string).id).toBe(commission.id);

    // Queued twice under the same key: one delivery
    const createdKey = d.find((x) => x.eventType === 'commission.created')?.eventKey as string;
    expect(await queueWebhook(prisma, 'commission.created', createdKey, {})).toBe(0);

    // The worker signs and sends them
    const r = await deliverDueWebhooks(prisma, {
      endpointIds: [all.id],
      allowPrivateNetworks: true,
      now: new Date(at.getTime() + 120_000),
    });
    expect(r.sent).toBe(3);
    for (const h of hits) {
      expect(
        verifyPostbackSignature(all.secret, String(h.headers['x-fb-signature']), {
          method: 'POST',
          url: h.url,
          body: h.body,
        }),
      ).toBe(true);
      expect(h.headers['content-type']).toBe('application/json');
    }
  });

  it('sends nothing for old events (a history import)', async () => {
    const a = await makeAffiliate();
    const e = await makeEndpoint(['trader.signed_up', 'commission.created']);
    const click = await prisma.click.create({
      data: { affiliateId: a.id, createdAt: new Date('2026-01-02') },
    });
    const trader = { externalId: uid('tr') };
    await ingest({ type: 'SIGNUP', trader, attribution: { clickId: click.id } }, new Date('2026-01-03'));
    await ingest({ type: 'PURCHASE', trader, amountCents: 10_000, currency: 'USD' }, new Date('2026-01-04'));
    expect(await prisma.webhookDelivery.count({ where: { endpointId: e.id } })).toBe(0);
  });
});
