/**
 * Daily aggregates against the real database (SPEC REP-6, REP-7): events go in through the real
 * pipeline, the refresh sums them per day, and the totals must match the source rows.
 * Each run uses its own source, partners and product, in March 2026.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import { setMaster } from '@fb/engine';
import { type IngestContext, ingestEvent, reassignTrader } from '@fb/ingest';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aggregateTotals, reconcile, refreshDailyStats, STATS_ID, statsFreshness } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `stats_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const MARCH = { from: '2026-03-01', to: '2026-03-15' };
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
const users: string[] = [];
let a = { id: '', referralCode: '' };
let b = { id: '', referralCode: '' };
let productId = '';
let campaignId = '';
let staffId = '';
let master = { id: '', referralCode: '' };
let sub = { id: '', referralCode: '' };
let overridePlanId = '';

async function partner() {
  const user = await prisma.user.create({
    data: { email: `stats.${run}.${++n}@fb.test`, name: 'Stats test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  return prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `ST${randomBytes(4).toString('hex').toUpperCase()}`,
    },
    select: { id: true, referralCode: true },
  });
}

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type' | 'occurredAt'>) =>
  ingestEvent(prisma, { externalId: uid('ev'), trader: { externalId: 'none' }, raw: {}, ...e }, ctx, {
    now: new Date(e.occurredAt.getTime() + 3_600_000),
  });

const row = (day: string, affiliateId: string) =>
  prisma.dailyStat.findMany({ where: { day: new Date(`${day}T00:00:00Z`), affiliateId } });

beforeAll(async () => {
  a = await partner();
  b = await partner();
  const staff = await prisma.user.create({
    data: { email: `stats.staff.${run}@fb.test`, name: 'Staff', role: 'ADMIN', status: 'ACTIVE' },
  });
  users.push(staff.id);
  staffId = staff.id;
  productId = (
    await prisma.product.create({
      data: { externalId: uid('offer'), name: '50K challenge', priceCents: 10_000, accountSize: 50_000 },
    })
  ).id;
  campaignId = (
    await prisma.campaign.create({ data: { affiliateId: a.id, key: `spring${run}`, name: 'Spring' } })
  ).id;
  await prisma.product.update({ where: { id: productId }, data: { externalId: `offer-${run}` } });

  // Partner A: three clicks on 1 March (one a bot, one a repeat), a trader from the first
  const first = await prisma.click.create({
    data: { affiliateId: a.id, campaignId, s1: 'banner', country: 'GB', createdAt: at('2026-03-01', 9) },
  });
  await prisma.click.create({
    data: { affiliateId: a.id, campaignId, s1: 'banner', isUnique: false, createdAt: at('2026-03-01', 10) },
  });
  await prisma.click.create({ data: { affiliateId: a.id, isBot: true, createdAt: at('2026-03-01', 11) } });
  const trader = { externalId: uid('tr'), country: 'DE' };
  await ingest({ type: 'SIGNUP', trader, occurredAt: at('2026-03-01'), attribution: { clickId: first.id } });
  // A $100 challenge on 2 March (first purchase), a $50 reset on 3 March, the challenge refunded on 5 March
  await ingest({
    type: 'PURCHASE',
    trader,
    orderId: `ord-${run}`,
    occurredAt: at('2026-03-02'),
    amountCents: 10_000,
    currency: 'USD',
    product: { externalId: `offer-${run}` },
  });
  await ingest({ type: 'RESET', trader, occurredAt: at('2026-03-03'), amountCents: 5_000, currency: 'USD' });
  await ingest({ type: 'REFUND', trader, orderId: `ord-${run}`, occurredAt: at('2026-03-05') });

  // A sub-affiliate's $200 sale on 6 March, half refunded on 7 March: their master's plan pays
  // 10% of the sub's commission as an override (MT-2)
  master = await partner();
  sub = await partner();
  await prisma.$transaction((tx) => setMaster(tx, { affiliateId: sub.id, masterId: master.id }));
  overridePlanId = (
    await prisma.commissionPlan.create({
      data: {
        name: `Overrides ${run}`,
        type: 'REVSHARE',
        revSharePercent: 20,
        revShareScope: 'ALL_PURCHASES',
        overrides: { basis: 'COMMISSION', levels: ['10'] },
      },
    })
  ).id;
  await prisma.planAssignment.createMany({
    data: [master.id, sub.id].map((affiliateId) => ({
      planId: overridePlanId,
      affiliateId,
      effectiveFrom: at('2026-01-01'),
    })),
  });
  const subTrader = { externalId: uid('tr') };
  await ingest({
    type: 'SIGNUP',
    trader: subTrader,
    occurredAt: at('2026-03-06', 9),
    attribution: { referralCode: sub.referralCode },
  });
  await ingest({
    type: 'PURCHASE',
    trader: subTrader,
    orderId: `sub-${run}`,
    occurredAt: at('2026-03-06'),
    amountCents: 20_000,
    currency: 'USD',
  });
  await ingest({
    type: 'REFUND',
    trader: subTrader,
    orderId: `sub-${run}`,
    occurredAt: at('2026-03-07'),
    amountCents: 10_000,
  });

  await refreshDailyStats(prisma, { range: MARCH });
});

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: [a.id, b.id, master.id, sub.id] } } }),
  ]);
  await prisma.planAssignment.deleteMany({ where: { planId: overridePlanId } });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.affiliate.deleteMany({ where: { id: { in: [a.id, b.id, master.id, sub.id] } } });
  await prisma.commissionPlan.deleteMany({ where: { id: overridePlanId } });
  await prisma.product.deleteMany({ where: { id: productId } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } }); // system emails (COMM-1)
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('daily totals', () => {
  it('match the source rows, measure by measure', async () => {
    const check = await reconcile(prisma, { ...MARCH, affiliateId: a.id });
    expect(check.differences).toEqual({});
    expect(check.aggregate).toMatchObject({
      clicks: 2,
      uniqueClicks: 1,
      botClicks: 1,
      signups: 1,
      firstPurchases: 1,
      purchases: 2,
      resets: 1,
      revenueCents: 15_000,
      refunds: 1,
      refundCents: 10_000,
    });
    expect(check.aggregate.earnedCents).toBeGreaterThan(0);
    expect(check.aggregate.reversedCents).toBe(check.aggregate.earnedCents);
  });

  it('count a master’s overrides on their own, apart from the commission kinds (MT-2)', async () => {
    const m = await reconcile(prisma, { ...MARCH, affiliateId: master.id });
    expect(m.differences).toEqual({});
    // The sub earned 20% of $200 = $40; the master 10% of that, half reversed with the refund
    expect(m.aggregate).toMatchObject({ overrideCents: 400, earnedCents: 400, reversedCents: 200 });
    expect(m.aggregate).toMatchObject({ cpaCents: 0, revshareCents: 0, revenueCents: 0, signups: 0 });
    const s = await reconcile(prisma, { ...MARCH, affiliateId: sub.id });
    expect(s.differences).toEqual({});
    expect(s.aggregate).toMatchObject({ overrideCents: 0, revshareCents: 4_000, earnedCents: 4_000 });
  });

  it('keep the campaign, sub-ID, country and product of each row', async () => {
    const [clicks] = await Promise.all([row('2026-03-01', a.id)]);
    expect(clicks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ campaignId, s1: 'banner', country: 'GB', clicks: 1, uniqueClicks: 1 }),
        expect.objectContaining({ campaignId, s1: 'banner', country: '', clicks: 1, uniqueClicks: 0 }),
        expect.objectContaining({ campaignId: '', s1: '', botClicks: 1, clicks: 0 }),
        // The sign-up takes the trader's country and the click's campaign and sub-ID
        expect.objectContaining({ campaignId, s1: 'banner', country: 'DE', signups: 1 }),
      ]),
    );
    const sale = await row('2026-03-02', a.id);
    expect(sale).toEqual([
      expect.objectContaining({
        campaignId,
        s1: 'banner',
        country: 'DE',
        productId,
        purchases: 1,
        firstPurchases: 1,
        revenueCents: 10_000n,
        commissionCents: expect.any(BigInt),
      }),
    ]);
    const refund = await row('2026-03-05', a.id);
    expect(refund[0]).toMatchObject({ refunds: 1, refundCents: 10_000n, productId });
  });

  it('record when the data is as of', async () => {
    const f = await statsFreshness(prisma);
    expect(f.asOf).toBeInstanceOf(Date);
    expect(f.lastError).toBeNull();
  });
});

describe('refresh', () => {
  it('rebuilds the days whose rows changed since the last refresh', async () => {
    // A click now; no range given, so only the changed days are rebuilt
    const click = await prisma.click.create({ data: { affiliateId: a.id, s1: 'today' } });
    const r = await refreshDailyStats(prisma);
    expect(r.full).toBe(false);
    const today = click.createdAt.toISOString().slice(0, 10);
    const rows = await row(today, a.id);
    expect(rows).toEqual([expect.objectContaining({ s1: 'today', clicks: 1 })]);
  });

  it('moves the sign-up to the new partner after a reassignment, without the old campaign', async () => {
    // Partner A's trader (1 March), not the sub-partner's (6 March): without an order, Postgres may return either
    const trader = await prisma.trader.findFirstOrThrow({
      where: { platform: source },
      orderBy: { signedUpAt: 'asc' },
    });
    expect(
      (await reassignTrader(prisma, { traderId: trader.id, toAffiliateId: b.id, reason: 'Test', staffId }))
        .ok,
    ).toBe(true);
    await refreshDailyStats(prisma);
    expect((await aggregateTotals(prisma, { ...MARCH, affiliateId: a.id })).signups).toBe(0);
    const moved = await row('2026-03-01', b.id);
    expect(moved).toEqual([expect.objectContaining({ signups: 1, campaignId: '', s1: '', country: 'DE' })]);
    // Sales already credited to A stay with A
    expect((await aggregateTotals(prisma, { ...MARCH, affiliateId: a.id })).revenueCents).toBe(15_000);
    expect((await reconcile(prisma, { ...MARCH, affiliateId: b.id })).ok).toBe(true);
  });

  it('gives the same totals when two refreshes run at once', async () => {
    await Promise.all([
      refreshDailyStats(prisma, { range: MARCH }),
      refreshDailyStats(prisma, { range: MARCH }),
    ]);
    expect((await reconcile(prisma, { ...MARCH, affiliateId: a.id })).ok).toBe(true);
  });

  it('skips instead of waiting when asked, while another refresh holds the lock', async () => {
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fb.daily_stats'))`;
      await new Promise((r) => setTimeout(r, 500));
    });
    await new Promise((r) => setTimeout(r, 100));
    const r = await refreshDailyStats(prisma, { wait: false });
    await holder;
    expect(r.skipped).toBe(true);
  });

  it('builds every day when nothing was built yet', async () => {
    await prisma.statsState.update({ where: { id: STATS_ID }, data: { asOf: null } });
    const r = await refreshDailyStats(prisma);
    expect(r.full).toBe(true);
    expect((await reconcile(prisma, { ...MARCH, affiliateId: a.id })).ok).toBe(true);
    expect((await statsFreshness(prisma)).lastFullAt).toBeInstanceOf(Date);
  });

  it('removes a deleted partner’s totals with the partner', async () => {
    const c = await partner();
    await prisma.click.create({ data: { affiliateId: c.id, createdAt: at('2026-03-04') } });
    await refreshDailyStats(prisma, { range: MARCH });
    expect(await prisma.dailyStat.count({ where: { affiliateId: c.id } })).toBe(1);
    await prisma.affiliate.delete({ where: { id: c.id } });
    expect(await prisma.dailyStat.count({ where: { affiliateId: c.id } })).toBe(0);
  });
});
