/**
 * Refer a friend through the Match-Trader simulator (RAF-1 to RAF-3), in a brand of its own: the
 * signed value travels through the registration, the reward's code reaches the platform and works
 * there once, and a refund switches it off.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@fb/db';
import { encryptCredentials, friendLinkKey, friendWidgetView, pushFriendCodes } from '@fb/ingest';
import { signFriendLink } from '@fb/shared/friend-tokens';
import { EXAMPLE_RULES } from '@fb/shared/friends';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSimulator } from '../src/simulator/app';
import { syncConnector } from '../src/sync';
import { tick, type WorkerConfig } from '../src/worker';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const brandId = `cf${run}`;
const TOKEN = 'sim-test-token';
const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const sim = createSimulator({ token: TOKEN });
const simFetch = ((url: string | URL | Request, init?: RequestInit) =>
  sim.app.request(url, init)) as typeof fetch;
let connectorId = '';

// biome-ignore lint/suspicious/noExplicitAny: simulator JSON
async function simPost(path: string, body: unknown = {}): Promise<any> {
  const res = await sim.app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status >= 400) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}
const sync = () => syncConnector(prisma, connectorId, 'INCREMENTAL', 'test', { fetch: simFetch, log: quiet });
const worker: WorkerConfig = {
  syncIntervalMinutes: 60,
  fullSyncHourUtc: null,
  fxSource: null,
  staleRunMinutes: 60,
  paymentCycles: false,
  postbacks: false,
  connectorIds: [],
  stats: false,
  emails: false,
};
const codes = async () =>
  (await (
    await sim.app.request('/v1/prop/discount-codes', { headers: { authorization: `Bearer ${TOKEN}` } })
  ).json()) as { code: string; type: string; value: number; active: boolean }[];

beforeAll(async () => {
  await prisma.brand.create({ data: { id: brandId, name: `Friends ${run}` } });
  await prisma.friendProgram.create({
    data: { brandId, enabled: true, settings: { approval: 'AUTO' } },
  });
  await prisma.friendRulesVersion.create({
    data: {
      brandId,
      version: 1,
      effectiveFrom: new Date('2020-01-01'),
      rules: { ...EXAMPLE_RULES, waitDays: 0, welcomePercent: 5 } as object,
    },
  });
  const c = await prisma.connector.create({
    data: {
      brandId,
      platform: 'match_trader',
      name: `friends ${run}`,
      environment: 'SIMULATOR',
      baseUrl: 'http://sim.test',
      status: 'ACTIVE',
      settings: { client: { retryBaseMs: 1 } },
    },
  });
  connectorId = c.id;
  await prisma.connector.update({
    where: { id: c.id },
    data: { credentialsEncrypted: encryptCredentials(c.id, { apiToken: TOKEN, webhookSecret: 'x' }) },
  });
});
afterAll(async () => {
  await prisma.friendReward.deleteMany({ where: { brandId } });
  await prisma.platformEvent.deleteMany({ where: { brandId } });
  await prisma.trader.deleteMany({ where: { brandId } });
  await prisma.connector.deleteMany({ where: { brandId } });
  await prisma.product.deleteMany({ where: { brandId } });
  await prisma.friendRulesVersion.deleteMany({ where: { brandId } });
  await prisma.friendProgram.deleteMany({ where: { brandId } });
  // The worker's integrity check may have looked at the brand while the test ran
  await prisma.integrityCheck.deleteMany({ where: { brandId } });
  await prisma.brand.delete({ where: { id: brandId } });
  await prisma.$disconnect();
});

describe('refer a friend on the trading platform', () => {
  it('goes from the link to a code that works once, and back after a refund', async () => {
    const anna = await simPost('/_sim/accounts', { email: `anna.${run}@example.com` });
    await simPost('/_sim/orders', { accountUuid: anna.uuid, offerUuid: 'offer-10k-2step' });
    await sync();
    const view = async () => (await friendWidgetView(prisma, { brandId, traderExternalId: anna.uuid })).view;
    const { code } = await view();
    const member = await prisma.friendMember.findFirstOrThrow({ where: { brandId, code } });
    const friends = { memberIds: [member.id] };

    // The trader's own code gives the welcome discount once the platform has it
    expect((await view()).welcomePercent).toBeNull();
    await tick(prisma, { ...worker, friends, connectorIds: [connectorId] }, { fetch: simFetch, log: quiet });
    expect(await codes()).toContainEqual(expect.objectContaining({ code, value: 5, active: true }));
    expect((await view()).welcomePercent).toBe(5);

    // The friend registers with the signed value in the address, as the hand-off passes it
    const friendToken = signFriendLink(
      code,
      new Date(Date.now() - 60_000),
      await friendLinkKey(prisma, brandId),
    );
    const ben = await simPost('/_sim/accounts', {
      email: `ben.${run}@example.com`,
      source: `lang=en&fbp_friend=${friendToken}`,
    });
    const order = await simPost('/_sim/orders', { accountUuid: ben.uuid, offerUuid: 'offer-10k-2step' });
    await sync();
    expect((await view()).friends).toMatchObject([{ number: 1, state: 'bought' }]);

    const round = () =>
      tick(prisma, { ...worker, friends, connectorIds: [connectorId] }, { fetch: simFetch, log: quiet });
    await round();
    const rewards = await prisma.friendReward.findMany({ where: { brandId }, include: { code: true } });
    expect(rewards.map((r) => r.status)).toEqual(['GIVEN', 'GIVEN']);
    const mine = rewards.find((r) => r.side === 'REFERRER')?.code?.code as string;
    expect(await codes()).toContainEqual(
      expect.objectContaining({ code: mine, type: 'PERCENTAGE', value: 20, active: true }),
    );
    expect((await view()).rewards).toMatchObject([{ state: 'given', code: mine, codeUsed: false }]);

    // Another round changes nothing
    expect((await round()).friends).toEqual({ due: 0, given: 0, pushed: 0, failed: 0 });

    const next = await simPost('/_sim/orders', {
      accountUuid: anna.uuid,
      offerUuid: 'offer-10k-2step',
      discountCode: mine,
    });
    expect(next.discountAmount).toBe(19.8);
    await sync();
    expect((await view()).rewards).toMatchObject([{ codeUsed: true }]);

    await simPost(`/_sim/orders/${order.uuid}/refund`, {});
    await sync();
    expect((await view()).rewards).toMatchObject([{ state: 'taken_back', code: null }]);
    await round();
    expect((await codes()).find((c) => c.code === mine)?.active).toBe(false);
    expect((await view()).friends).toMatchObject([{ state: 'refunded' }]);
  });

  it('shows why a reward waits when the platform does not answer, and gives it later', async () => {
    const trader = await prisma.trader.create({
      data: { brandId, platform: 'match_trader', externalId: `w-${run}`, firstPurchaseAt: new Date() },
    });
    const { view } = await friendWidgetView(prisma, { brandId, traderExternalId: trader.externalId });
    const member = await prisma.friendMember.findFirstOrThrow({ where: { brandId, code: view.code } });
    const only = { memberIds: [member.id], connectorIds: [connectorId] };
    const down = (() => Promise.reject(new Error('platform is down'))) as unknown as typeof fetch;
    expect(await pushFriendCodes(prisma, { ...only, fetch: down })).toMatchObject({ failed: 1 });
    // Not again at once, but after a while
    expect(await pushFriendCodes(prisma, { ...only, fetch: simFetch })).toMatchObject({ pushed: 0 });
    const later = new Date(Date.now() + 60 * 60_000);
    expect(await pushFriendCodes(prisma, { ...only, fetch: simFetch, now: later })).toMatchObject({
      pushed: 1,
    });

    // Rules without a welcome discount switch the codes off
    await prisma.friendRulesVersion.create({
      data: { brandId, version: 2, effectiveFrom: new Date('2020-01-01'), rules: EXAMPLE_RULES as object },
    });
    expect(
      await pushFriendCodes(prisma, { ...only, fetch: simFetch, now: new Date(later.getTime() + 1000) }),
    ).toMatchObject({
      pushed: 1,
    });
    expect((await codes()).find((c) => c.code === view.code)?.active).toBe(false);
  });
});
