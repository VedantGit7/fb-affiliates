/**
 * Stripe's webhooks (EVT-8) and the TradeLocker connector (MTR-8) together, against their
 * simulators and the real database: sign-ups and trades from TradeLocker, purchases from Stripe,
 * one trader. Everything runs in-process, as in connector.test.ts.
 */
import { randomBytes } from 'node:crypto';
import { createApp as createApi } from '@fb/api/app';
import { createPrismaClient, type Prisma } from '@fb/db';
import { encryptCredentials } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStripeSimulator, SIM_STRIPE_WEBHOOK_SECRET } from '../src/simulator/stripe';
import { createTradeLockerSimulator, SIM_TRADELOCKER_API_KEY } from '../src/simulator/tradelocker';
import { syncConnector } from '../src/sync';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const api = createApi({ prisma, log: quiet });
const stripe = createStripeSimulator({
  fetch: ((url: string, init?: RequestInit) => api.request(url, init)) as typeof fetch,
});
const tl = createTradeLockerSimulator();
const tlFetch = ((url: string | URL, init?: RequestInit) => tl.app.request(url, init)) as typeof fetch;
const connectors: string[] = [];
const users: string[] = [];
let affiliateId = '';
let planId = '';
let staffId = '';
let stripeId = '';
let tlId = '';

// biome-ignore lint/suspicious/noExplicitAny: simulator JSON
async function post(
  app: { request: typeof stripe.app.request },
  path: string,
  body: unknown = {},
): Promise<any> {
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status >= 400) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}
async function connector(
  platform: string,
  credentials: Record<string, string>,
  settings: Prisma.InputJsonObject,
  baseUrl: string | null = null,
) {
  const c = await prisma.connector.create({
    data: {
      platform,
      name: `${platform} ${run}`,
      environment: 'SIMULATOR',
      status: 'ACTIVE',
      settings,
      baseUrl,
    },
  });
  connectors.push(c.id);
  await prisma.connector.update({
    where: { id: c.id },
    data: { credentialsEncrypted: encryptCredentials(c.id, credentials) },
  });
  return c.id;
}
const event = (type: 'PURCHASE' | 'REFUND' | 'CHARGEBACK' | 'SIGNUP' | 'RESET', externalId: string) =>
  prisma.platformEvent.findFirstOrThrow({
    where: { type, externalId, connectorId: { in: connectors } },
    include: { trader: true, commissions: true },
  });
const notices = () =>
  prisma.notification.findMany({ where: { userId: staffId }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `src.${run}@fb.test`, name: 'Sources test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  const staff = await prisma.user.create({
    data: {
      email: `src.staff.${run}@fb.test`,
      name: 'Sources staff',
      role: 'ADMIN',
      staffRole: 'super_admin',
      status: 'ACTIVE',
    },
  });
  staffId = staff.id;
  users.push(user.id, staff.id);
  affiliateId = (
    await prisma.affiliate.create({
      data: {
        status: user.status,
        userId: user.id,
        referralCode: `SRC${run.toUpperCase()}`,
        payoutDetails: {},
        trustLevel: 'TRUSTED',
      },
    })
  ).id;
  // 10% of everything, so every sale has a commission for its refund to take back
  planId = (
    await prisma.commissionPlan.create({
      data: {
        name: `src ${run}`,
        type: 'REVSHARE',
        revSharePercent: 10,
        revShareScope: 'ALL_PURCHASES',
      },
    })
  ).id;
  await prisma.planAssignment.create({
    data: { planId, affiliateId, effectiveFrom: new Date(Date.now() - 86_400_000) },
  });
  tlId = await connector(
    'tradelocker',
    { apiKey: SIM_TRADELOCKER_API_KEY },
    { client: { retryBaseMs: 1, pageSize: 2 }, accountTypes: ['LIVE', 'DEMO'] },
    'http://tl.test',
  );
  stripeId = await connector(
    'stripe',
    { webhookSecret: SIM_STRIPE_WEBHOOK_SECRET },
    { traderPlatform: 'tradelocker' },
  );
  await post(stripe.app, '/_sim/config', { webhookUrl: `http://api.test/webhooks/stripe/${stripeId}` });
});

afterAll(async () => {
  const ids = (
    await prisma.platformEvent.findMany({
      where: { connectorId: { in: connectors } },
      select: { traderId: true },
    })
  ).flatMap((e) => (e.traderId ? [e.traderId] : []));
  await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
  await prisma.trader.deleteMany({ where: { id: { in: ids } } });
  await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
  await prisma.notification.deleteMany({
    where: { OR: connectors.map((c) => ({ dedupeKey: { startsWith: `connector:${c}:` } })) },
  });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.commission.deleteMany({ where: { affiliateId } });
  await prisma.planAssignment.deleteMany({ where: { planId } });
  await prisma.commissionPlan.deleteMany({ where: { id: planId } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('TradeLocker and Stripe as one source', () => {
  let traderId = '';

  it('takes sign-ups and closed trades from TradeLocker, and is safe to repeat', async () => {
    const click = await prisma.click.create({
      data: { affiliateId, createdAt: new Date(Date.now() - 600_000) },
    });
    const jane = await post(tl.app, '/_sim/users', {
      email: `jane.${run}@example.com`,
      comment: `fbp_cid=${click.id}`,
    });
    traderId = jane.id;
    for (let i = 0; i < 4; i++) await post(tl.app, '/_sim/users', { email: `o${i}.${run}@example.com` });
    const live = await post(tl.app, '/_sim/accounts', { userId: jane.id });
    const demo = await post(tl.app, '/_sim/accounts', { userId: jane.id, type: 'DEMO' });
    await post(tl.app, '/_sim/positions', { accountId: live.accountId, lots: 0.5 });
    await post(tl.app, '/_sim/positions', { accountId: demo.accountId, lots: 1, profit: -20 });
    await post(tl.app, '/_sim/faults', { status: 429, count: 2 }); // over its rate limit: retried

    const first = await syncConnector(prisma, tlId, 'INCREMENTAL', 'test', { fetch: tlFetch, log: quiet });
    expect(first).toMatchObject({
      status: 'SUCCEEDED',
      counts: { events: { created: 5 }, trades: { created: 2 } },
    });
    const signup = await event('SIGNUP', jane.id);
    expect(signup).toMatchObject({
      source: 'tradelocker',
      status: 'PROCESSED',
      affiliateId,
      trader: { platform: 'tradelocker', externalId: jane.id, affiliateId, attributionMethod: 'COOKIE' },
    });
    const days = await prisma.tradingDay.findMany({ where: { traderId: signup.traderId as string } });
    expect(days.reduce((s, d) => s + Number(d.lotsHundredths), 0)).toBe(150);

    const again = await syncConnector(prisma, tlId, 'FULL', 'test', { fetch: tlFetch, log: quiet });
    expect(again.counts).toMatchObject({
      events: { created: 0, duplicate: 5 },
      trades: { created: 0, updated: 2 },
    });
  });

  it('gives a Stripe purchase to the TradeLocker trader and their partner', async () => {
    const { session, delivery } = await post(stripe.app, '/_sim/sessions', {
      trader_id: traderId,
      amount: 29_900,
      metadata: { product_id: `p-${run}` },
    });
    expect(delivery.status).toBe(200);
    const p = await event('PURCHASE', session.payment_intent);
    expect(p).toMatchObject({
      source: 'stripe',
      status: 'PROCESSED',
      affiliateId,
      amountCents: 29_900,
      isFirstPurchase: true,
      traderPlatform: 'tradelocker',
      trader: { platform: 'tradelocker', externalId: traderId },
    });
    expect(JSON.stringify(p.payload)).not.toMatch(/Test Street|Sim Trader|sim\.trader@/);

    // Stripe sends events more than once
    const again = await post(stripe.app, `/_sim/sessions/${session.id}/paid`);
    expect(JSON.parse(again.delivery.body).results).toMatchObject([{ duplicate: true }]);
  });

  it('reverses the partner’s commission after a refund that does not name the trader', async () => {
    for (const metadata of [{}, { type: 'reset' }] as Record<string, string>[]) {
      const { session } = await post(stripe.app, '/_sim/sessions', { trader_id: traderId, metadata });
      const type = metadata.type ? 'RESET' : 'PURCHASE';
      const sale = await event(type, session.payment_intent);
      const { refund } = await post(stripe.app, '/_sim/refunds', {
        payment_intent: session.payment_intent,
        status: 'pending',
      });
      expect(await prisma.platformEvent.count({ where: { externalId: refund.id } })).toBe(0);
      await post(stripe.app, `/_sim/refunds/${refund.id}`, { status: 'succeeded' });
      expect(await event('REFUND', refund.id), type).toMatchObject({
        status: 'PROCESSED',
        affiliateId,
        traderId: sale.traderId,
        traderExternalId: traderId,
        amountCents: 9_900,
      });
      const left = await prisma.commission.findMany({ where: { eventId: sale.id } });
      expect(sale.commissions, type).toMatchObject([{ kind: 'REVSHARE', amountCents: 990 }]);
      for (const c of left) expect(c.reversedCents, `${type} ${c.kind}`).toBe(c.amountCents);
    }
  });

  it('takes a dispute when the money goes, and tells staff when it comes back', async () => {
    const { session } = await post(stripe.app, '/_sim/sessions', { trader_id: traderId });
    const inquiry = await post(stripe.app, '/_sim/disputes', {
      payment_intent: session.payment_intent,
      inquiry: true,
    });
    expect(await prisma.platformEvent.count({ where: { externalId: inquiry.dispute.id } })).toBe(0);
    const { dispute } = await post(stripe.app, '/_sim/disputes', { payment_intent: session.payment_intent });
    expect(await event('CHARGEBACK', dispute.id)).toMatchObject({ status: 'PROCESSED', amountCents: 9_900 });
    await post(stripe.app, `/_sim/disputes/${dispute.id}/won`);
    const mine = (await notices()).filter((n) => n.dedupeKey?.includes(`:reinstated:${dispute.id}:`));
    expect(mine).toMatchObject([{ kind: 'staff.data_source', url: '/admin/integrations' }]);
  });

  it('holds a refund that arrives before its purchase', async () => {
    const early = await post(stripe.app, '/_sim/refunds', { payment_intent: `pi_never_${run}`, amount: 100 });
    expect(await event('REFUND', early.refund.id)).toMatchObject({
      status: 'RECEIVED',
      traderExternalId: null,
      error: `waiting for purchase pi_never_${run}`,
    });
  });

  it('shows staff a payment without a trader ID, until one comes in properly', async () => {
    const bad = await post(stripe.app, '/_sim/sessions', {});
    expect(bad.delivery.status).toBe(200); // sending it again would not help
    const at = () => prisma.connector.findUniqueOrThrow({ where: { id: stripeId } });
    expect((await at()).lastError).toMatch(/without a trader ID/);
    expect((await notices()).some((n) => n.body?.includes(bad.session.payment_intent))).toBe(true);
    await post(stripe.app, '/_sim/sessions', { trader_id: traderId });
    expect((await at()).lastError).toBeNull();
  });

  it('refuses live payments on a simulator connector, and a wrong secret', async () => {
    await post(stripe.app, '/_sim/config', { livemode: true });
    const live = await post(stripe.app, '/_sim/sessions', { trader_id: traderId });
    expect(live.delivery.status).toBe(409); // Stripe keeps it and sends it again
    await post(stripe.app, '/_sim/config', { livemode: false, webhookSecret: 'whsec_other' });
    const wrong = await post(stripe.app, '/_sim/sessions', { trader_id: traderId });
    expect(wrong.delivery.status).toBe(401);
    await post(stripe.app, '/_sim/config', { webhookSecret: SIM_STRIPE_WEBHOOK_SECRET });
  });
});
