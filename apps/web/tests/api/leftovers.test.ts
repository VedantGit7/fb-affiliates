/**
 * P2 step 2.1: Refferq's leftovers retired. The partner's Traders page replaces hand-submitted
 * leads, Program Settings keeps only what is applied, staff add partners by invitation (never a
 * password they can see), and the retired endpoints answer 410 with where to go instead.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { BASE_URL, uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';

const run = randomBytes(4).toString('hex');
const platform = `leftovers_${run}`;
const traderIds: string[] = [];

let partner: TestClient;
let affiliateId = '';
let otherAffiliateId = '';

async function trader(data: {
  affiliateId: string;
  externalId: string;
  promoCode?: string;
  signedUpAt: Date;
  firstPurchaseAt?: Date;
}) {
  const t = await prisma.trader.create({
    data: {
      platform,
      country: 'GB',
      attributionMethod: data.promoCode ? 'PROMO_CODE' : 'MANUAL',
      ...data,
    },
  });
  traderIds.push(t.id);
  return t;
}

async function event(
  t: { id: string; affiliateId: string | null },
  type: 'PURCHASE' | 'REFUND',
  cents: number,
) {
  await prisma.platformEvent.create({
    data: {
      source: platform,
      type,
      externalId: `${type}-${randomBytes(6).toString('hex')}`,
      traderId: t.id,
      affiliateId: t.affiliateId,
      occurredAt: new Date(),
      status: 'PROCESSED',
      netBaseCents: cents,
    },
  });
}

beforeAll(async () => {
  const me = await createTestUser({ role: 'AFFILIATE' });
  const other = await createTestUser({ role: 'AFFILIATE' });
  affiliateId = me.affiliate!.id;
  otherAffiliateId = other.affiliate!.id;
  partner = new TestClient();
  expect((await partner.signIn(me.email, me.password)).status).toBe(200);

  const day = (n: number) => new Date(Date.now() - n * 86_400_000);
  const buyer = await trader({
    affiliateId,
    externalId: `MT-${run}-BUYER`,
    promoCode: 'SAVE10',
    signedUpAt: day(5),
    firstPurchaseAt: day(4),
  });
  await event(buyer, 'PURCHASE', 10_000);
  await event(buyer, 'PURCHASE', 5_000);
  await event(buyer, 'REFUND', 2_000);
  await prisma.commission.create({
    data: {
      affiliateId,
      traderId: buyer.id,
      amountCents: 1_300,
      reversedCents: 200,
      rate: 0.1,
      status: 'READY',
    },
  });
  // Rejected commission is not counted
  await prisma.commission.create({
    data: { affiliateId, traderId: buyer.id, amountCents: 9_999, rate: 0.1, status: 'REJECTED' },
  });
  await trader({ affiliateId, externalId: `MT-${run}-NEW`, signedUpAt: day(1) });
  await trader({ affiliateId: otherAffiliateId, externalId: `MT-${run}-OTHER`, signedUpAt: day(2) });
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { source: platform } });
  await prisma.commission.deleteMany({ where: { traderId: { in: traderIds } } });
  await prisma.trader.deleteMany({ where: { id: { in: traderIds } } });
  await cleanup();
});

describe("the partner's traders (replaces hand-submitted leads)", () => {
  it('lists only their own traders, newest first, with purchases, net sales and commission', async () => {
    const res = await partner.request('/api/affiliate/traders');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    const ids = res.body.traders.map((t: { externalId: string }) => t.externalId);
    expect(ids).toEqual([`MT-${run}-NEW`, `MT-${run}-BUYER`]);
    expect(ids).not.toContain(`MT-${run}-OTHER`);
    expect(res.body.traders[1]).toMatchObject({
      via: 'promo',
      promoCode: 'SAVE10',
      purchases: 2,
      netSalesCents: 13_000,
      commissionCents: 1_100,
      country: 'GB',
    });
    expect(res.body.traders[0]).toMatchObject({ via: 'other', purchases: 0, firstPurchaseAt: null });
    // Traders are other people: no email or name
    expect(JSON.stringify(res.body)).not.toMatch(/email|emailHash/i);
  });

  it('filters by trader ID and to buyers', async () => {
    const q = await partner.request(`/api/affiliate/traders?q=${run}-buy`);
    expect(q.body.traders.map((t: { externalId: string }) => t.externalId)).toEqual([`MT-${run}-BUYER`]);
    const buyers = await partner.request('/api/affiliate/traders?buyers=1');
    expect(buyers.body.total).toBe(1);
  });

  it('is for partners only', async () => {
    expect((await new TestClient().request('/api/affiliate/traders')).status).toBe(401);
  });

  it('moves the old Referrals page to Traders', async () => {
    const res = await partner.request('/affiliate/referrals');
    expect([307, 308]).toContain(res.status);
    expect(res.headers.get('location')).toContain('/affiliate/traders');
  });

  it('reports the profile from traders and platform totals', async () => {
    const res = await partner.request('/api/affiliate/profile');
    expect(res.status).toBe(200);
    expect(res.body.currency).toBe('USD');
    expect(res.body.stats).toMatchObject({ traders: 2, buyers: 1 });
    expect(res.body.affiliate).not.toHaveProperty('balanceCents');
  });
});

describe('Program Settings', () => {
  it('keeps names, website and company, validated and audited', async () => {
    const { client, user } = await signInStaff('super_admin');
    const got = await client.request('/api/admin/settings');
    expect(got.status).toBe(200);
    expect(got.body.settings).not.toHaveProperty('currency');
    expect(got.body.settings).not.toHaveProperty('minPayoutCents');
    const before = got.body.settings;

    expect(
      (await client.request('/api/admin/settings', { method: 'PUT', json: { websiteUrl: 'nope' } })).status,
    ).toBe(400);
    expect(
      (await client.request('/api/admin/settings', { method: 'PUT', json: { minPayoutCents: 5 } })).status,
    ).toBe(400);

    const put = await client.request('/api/admin/settings', {
      method: 'PUT',
      json: { companyName: `Funded Beyond Ltd ${run}` },
    });
    expect(put.status).toBe(200);
    expect(put.body.settings.companyName).toBe(`Funded Beyond Ltd ${run}`);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'settings.program_updated', actorId: user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toEqual({ changed: ['companyName'] });

    await client.request('/api/admin/settings', { method: 'PUT', json: { companyName: before.companyName } });
    // Refferq's commission rules are gone
    expect((await client.request('/api/admin/settings', { json: { name: 'x' } })).status).toBe(410);
  });

  it('cannot be changed by an analyst', async () => {
    const { client } = await signInStaff('analyst');
    expect((await client.request('/api/admin/settings')).status).toBe(200);
    expect((await client.request('/api/admin/settings', { method: 'PUT', json: {} })).status).toBe(403);
  });
});

describe('adding a partner by hand', () => {
  it('invites them to choose a password; staff never see one', async () => {
    const { client } = await signInStaff('super_admin');
    const email = uniqueEmail('handmade');
    const since = new Date(Date.now() - 5_000);
    const res = await client.request('/api/admin/affiliates', { json: { name: 'Hand Made', email } });
    expect(res.status).toBe(201);
    trackUser(res.body.affiliate.userId);
    expect(res.body.invited).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);

    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      include: { accounts: true, affiliates: true },
    });
    expect(user).toMatchObject({ role: 'AFFILIATE', status: 'ACTIVE' });
    expect(user.accounts).toHaveLength(0); // no password until they choose one
    expect(user.affiliates[0]?.approvedAt).not.toBeNull();
    expect(
      await prisma.auditLog.count({ where: { action: 'partner.created', objectId: user.affiliates[0]!.id } }),
    ).toBe(1);

    const msg = await waitForEmail(email, since);
    expect(msg.Subject).toMatch(/partner account is ready/i);
    const link = await linkFromEmail(msg, '/reset-password/');
    const landing = await fetch(link.replace(/^https?:\/\/[^/]+/, BASE_URL), { redirect: 'manual' });
    const target = new URL(landing.headers.get('location') ?? '', BASE_URL);
    expect(target.searchParams.get('invite')).toBe('partner');
    const token = target.searchParams.get('token');

    const c = new TestClient();
    const password = 'hand-made-partner-1';
    expect(
      (await c.request('/api/auth/reset-password', { json: { newPassword: password, token } })).status,
    ).toBe(200);
    expect((await c.signIn(email, password)).status).toBe(200);
    // A partner staff added accepts the agreement before anything else (ONB-2)
    const gated = await c.request('/api/affiliate/profile');
    expect(gated.status).toBe(403);
    expect(gated.body.code).toBe('AGREEMENT_REQUIRED');
    const comp = await c.request('/api/affiliate/compliance');
    expect(comp.status).toBe(200);
    expect(comp.body.agreementsDue.length).toBeGreaterThan(0);
    expect(
      (
        await c.request('/api/affiliate/compliance/agreements', {
          json: { versionIds: comp.body.agreementsDue },
        })
      ).status,
    ).toBe(200);
    expect((await c.request('/api/affiliate/profile')).status).toBe(200);

    // The same email cannot be added twice
    expect((await client.request('/api/admin/affiliates', { json: { name: 'Again', email } })).status).toBe(
      409,
    );
  });
});

describe('retired endpoints answer 410 with where to go instead', () => {
  it.each([
    ['GET', '/api/admin/referrals'],
    ['POST', '/api/admin/referrals'],
    ['PATCH', '/api/admin/referrals/x'],
    ['GET', '/api/admin/analytics'],
    ['GET', '/api/admin/programs'],
    ['POST', '/api/admin/programs'],
    ['GET', '/api/admin/integration'],
    ['POST', '/api/admin/integration/generate-key'],
    ['GET', '/api/admin/settings/integration'],
    ['GET', '/api/admin/transactions'],
    ['GET', '/api/admin/refunds'],
  ])('%s %s (staff)', async (method, path) => {
    const { client } = await signInStaff('super_admin');
    const res = await client.request(path, { method, ...(method === 'GET' ? {} : { json: {} }) });
    expect(res.status).toBe(410);
    expect(res.body).toMatchObject({ code: 'GONE' });
    expect(res.body.instead).toBeTruthy();
  });

  it.each([
    ['GET', '/api/affiliate/referrals'],
    ['POST', '/api/affiliate/referrals'],
    ['GET', '/api/affiliate/payouts'],
  ])('%s %s (partner)', async (method, path) => {
    const res = await partner.request(path, { method, ...(method === 'GET' ? {} : { json: {} }) });
    expect(res.status).toBe(410);
    expect(res.body.instead).toBeTruthy();
  });

  it("still checks permissions first (an analyst can't learn about write endpoints)", async () => {
    const { client } = await signInStaff('analyst');
    expect((await client.request('/api/admin/programs', { json: {} })).status).toBe(403);
    expect((await client.request('/api/admin/integration/generate-key', { json: {} })).status).toBe(403);
  });

  it("retires Refferq's OpenAPI file", async () => {
    const res = await new TestClient().request('/api/docs');
    expect(res.status).toBe(410);
    expect(res.body.instead).toMatch(/openapi\.json/);
  });
});
