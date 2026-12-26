/**
 * Step 2.8 against the real database: trades and their daily totals (MTR-4), imported events
 * without commissions or notices (EVT-7), product IDs mapped by staff (MTR-7), trader moves
 * scheduled for a later day (TRK-13) and promo codes pushed to the platform (MTR-6).
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import type { CanonicalEvent, CanonicalTrade } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyDueReassignments,
  convertPendingTrades,
  encryptCredentials,
  type IngestContext,
  ingestEvent,
  pushPromoCodes,
  storeRates,
  storeTrades,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const platform = `tst_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source: platform, traderPlatform: platform };
const users: string[] = [];
const plans: string[] = [];
const products: string[] = [];
const coupons: string[] = [];
const connectors: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
const at = (s: string) => new Date(s.length === 10 ? `${s}T12:00:00Z` : s);

async function makeAffiliate(status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') {
  const user = await prisma.user.create({
    data: { email: `ops.${run}.${++n}@fb.test`, name: 'Data ops test', role: 'AFFILIATE', status },
  });
  users.push(user.id);
  return prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `OPS${randomBytes(4).toString('hex').toUpperCase()}`,
      payoutDetails: {},
    },
  });
}

function trade({
  trader,
  account,
  ...t
}: Omit<Partial<CanonicalTrade>, 'trader' | 'tradingAccount'> & {
  trader: string;
  account: string;
}): CanonicalTrade {
  return {
    externalId: uid('trade'),
    trader: { externalId: trader },
    tradingAccount: { externalId: account },
    symbol: 'EURUSD',
    side: 'BUY',
    lots: 1,
    notionalCents: 10_000_000,
    profitCents: 5_000,
    currency: 'USD',
    openedAt: at('2005-06-01T08:00:00Z'),
    closedAt: at('2005-06-01T09:00:00Z'),
    ...t,
  };
}

const ev = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type'>): CanonicalEvent => ({
  externalId: uid('ev'),
  occurredAt: at('2026-11-03'),
  trader: { externalId: uid('tr') },
  raw: {},
  ...e,
});

beforeAll(async () => {
  await storeRates(
    prisma,
    [{ currency: 'GBP', date: new Date('2005-06-01T00:00:00Z'), usdPerUnit: 1.5 }],
    'test',
  );
});

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliate: { userId: { in: users } } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source: platform } }); // commissions cascade
  await prisma.commission.deleteMany({ where: { affiliate: { userId: { in: users } } } });
  await prisma.trader.deleteMany({ where: { platform } }); // accounts, trades, days and moves cascade
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.product.deleteMany({ where: { id: { in: products } } });
  await prisma.coupon.deleteMany({ where: { id: { in: coupons } } });
  await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
  await prisma.fxRate.deleteMany({ where: { source: 'test' } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('trades (MTR-4)', () => {
  it('stores each trade once and sums the account’s day from them', async () => {
    const trader = uid('tr');
    const account = uid('acct');
    const t1 = trade({ trader, account, lots: 0.5, notionalCents: 5_000_000 });
    const t2 = trade({ trader, account, lots: 1.25, notionalCents: 12_500_000, profitCents: -2_000 });
    const first = await storeTrades(prisma, [t1, t2], { brandId: DEFAULT_BRAND_ID, platform });
    expect(first).toMatchObject({ fetched: 2, created: 2, updated: 0, waitingForRate: 0 });

    // Seen again (sync overlap): nothing new, the day is the same
    const again = await storeTrades(prisma, [t1, t2], { brandId: DEFAULT_BRAND_ID, platform });
    expect(again).toMatchObject({ created: 0, updated: 2 });
    const acct = await prisma.tradingAccount.findFirstOrThrow({ where: { platform, externalId: account } });
    const days = await prisma.tradingDay.findMany({ where: { tradingAccountId: acct.id } });
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({
      trades: 2,
      lotsHundredths: 175n,
      volumeCents: 17_500_000n,
      profitCents: 3_000n,
    });
    expect(days[0]?.day.toISOString().slice(0, 10)).toBe('2005-06-01');
  });

  it('moves a trade to its new day when its close time changes', async () => {
    const trader = uid('tr');
    const account = uid('acct');
    const t = trade({ trader, account });
    await storeTrades(prisma, [t], { brandId: DEFAULT_BRAND_ID, platform });
    await storeTrades(prisma, [{ ...t, closedAt: at('2005-06-02T10:00:00Z') }], {
      brandId: DEFAULT_BRAND_ID,
      platform,
    });
    const acct = await prisma.tradingAccount.findFirstOrThrow({ where: { platform, externalId: account } });
    const days = await prisma.tradingDay.findMany({ where: { tradingAccountId: acct.id } });
    expect(days.map((d) => d.day.toISOString().slice(0, 10))).toEqual(['2005-06-02']);
  });

  it('converts to the base currency, and waits for a rate it does not have yet', async () => {
    const trader = uid('tr');
    const account = uid('acct');
    const known = trade({ trader, account, currency: 'GBP', notionalCents: 1_000_000, profitCents: 100 });
    const later = trade({
      trader,
      account,
      currency: 'GBP',
      notionalCents: 2_000_000,
      profitCents: 0,
      openedAt: at('2005-09-15T08:00:00Z'),
      closedAt: at('2005-09-15T09:00:00Z'),
    });
    const r = await storeTrades(prisma, [known, later], { brandId: DEFAULT_BRAND_ID, platform });
    expect(r.waitingForRate).toBe(1);
    const acct = await prisma.tradingAccount.findFirstOrThrow({ where: { platform, externalId: account } });
    const day = (d: string) =>
      prisma.tradingDay.findUnique({
        where: { day_tradingAccountId: { day: new Date(`${d}T00:00:00Z`), tradingAccountId: acct.id } },
      });
    expect((await day('2005-06-01'))?.volumeCents).toBe(1_500_000n); // £10,000 × 1.5
    expect((await day('2005-09-15'))?.volumeCents).toBe(0n); // counted, not yet valued

    await storeRates(
      prisma,
      [{ currency: 'GBP', date: new Date('2005-09-15T00:00:00Z'), usdPerUnit: 1.2 }],
      'test',
    );
    expect(await convertPendingTrades(prisma)).toBeGreaterThanOrEqual(1);
    expect((await day('2005-09-15'))?.volumeCents).toBe(2_400_000n);
  });
});

describe('imported events (EVT-7)', () => {
  it('earns nothing and sends nothing when imported without commissions', async () => {
    const a = await makeAffiliate();
    const plan = await prisma.commissionPlan.create({
      data: {
        name: uid('plan'),
        type: 'HYBRID',
        cpaCents: 2_500,
        revSharePercent: 10,
        revShareScope: 'ALL_PURCHASES',
      },
    });
    plans.push(plan.id);
    await prisma.planAssignment.create({
      data: { planId: plan.id, affiliateId: a.id, effectiveFrom: at('2026-01-01') },
    });
    const trader = { externalId: uid('tr') };
    await ingestEvent(
      prisma,
      ev({ type: 'SIGNUP', trader, attribution: { referralCode: a.referralCode } }),
      ctx,
    );
    const emails = () => prisma.emailMessage.count({ where: { affiliateId: a.id } });
    const before = await emails();

    const quiet = await ingestEvent(
      prisma,
      ev({ type: 'PURCHASE', trader, amountCents: 10_000, currency: 'USD', orderId: uid('o') }),
      ctx,
      { options: { commissions: false, notify: false } },
    );
    expect(quiet.status).toBe('PROCESSED');
    expect(quiet.affiliateId).toBe(a.id);
    expect(await prisma.commission.count({ where: { eventId: quiet.eventId } })).toBe(0);
    expect(await emails()).toBe(before);

    // With commissions on but no notices: earns, still no email
    const paid = await ingestEvent(
      prisma,
      ev({ type: 'PURCHASE', trader, amountCents: 10_000, currency: 'USD', orderId: uid('o') }),
      ctx,
      { options: { commissions: true, notify: false } },
    );
    expect(await prisma.commission.count({ where: { eventId: paid.eventId } })).toBeGreaterThan(0);
    expect(await emails()).toBe(before);
  });
});

describe('product mapping (MTR-7)', () => {
  it('links an event to the product an unknown ID was mapped to', async () => {
    const alias = uid('old-offer');
    const p = await prisma.product.create({
      data: { externalId: uid('offer'), name: 'Mapped', priceCents: 9_900, aliases: [alias] },
    });
    products.push(p.id);
    const r = await ingestEvent(
      prisma,
      ev({
        type: 'PURCHASE',
        amountCents: 9_900,
        currency: 'USD',
        product: { externalId: alias },
        orderId: uid('o'),
      }),
      ctx,
    );
    const row = await prisma.platformEvent.findUniqueOrThrow({ where: { id: r.eventId } });
    expect(row.productId).toBe(p.id);
    expect(row.productExternalId).toBe(alias);
  });
});

describe('scheduled trader moves (TRK-13)', () => {
  it('applies a move on its day, and records one that cannot be applied', async () => {
    const from = await makeAffiliate();
    const to = await makeAffiliate();
    const gone = await makeAffiliate('SUSPENDED');
    const mk = (affiliateId: string) =>
      prisma.trader.create({
        data: {
          brandId: DEFAULT_BRAND_ID,
          platform,
          externalId: uid('tr'),
          affiliateId,
          attributionMethod: 'MANUAL',
        },
      });
    const t1 = await mk(from.id);
    const t2 = await mk(from.id);
    const now = new Date();
    const tomorrow = new Date(now.getTime() + 86_400_000);
    const s1 = await prisma.scheduledReassignment.create({
      data: { traderId: t1.id, toAffiliateId: to.id, effectiveAt: tomorrow, reason: 'Moved by test' },
    });
    const s2 = await prisma.scheduledReassignment.create({
      data: { traderId: t2.id, toAffiliateId: gone.id, effectiveAt: tomorrow, reason: 'Moved by test' },
    });

    await applyDueReassignments(prisma, { now });
    expect((await prisma.trader.findUniqueOrThrow({ where: { id: t1.id } })).affiliateId).toBe(from.id);

    await applyDueReassignments(prisma, { now: new Date(tomorrow.getTime() + 60_000) });
    expect((await prisma.trader.findUniqueOrThrow({ where: { id: t1.id } })).affiliateId).toBe(to.id);
    expect(
      (await prisma.scheduledReassignment.findUniqueOrThrow({ where: { id: s1.id } })).appliedAt,
    ).not.toBeNull();
    const log = await prisma.traderAttribution.findFirstOrThrow({ where: { traderId: t1.id } });
    expect(log).toMatchObject({ fromAffiliateId: from.id, toAffiliateId: to.id, reason: 'Moved by test' });
    expect(log.effectiveAt.getTime()).toBe(tomorrow.getTime());

    const failed = await prisma.scheduledReassignment.findUniqueOrThrow({ where: { id: s2.id } });
    expect(failed.appliedAt).toBeNull();
    expect(failed.error).toMatch(/active partner/);
    expect((await prisma.trader.findUniqueOrThrow({ where: { id: t2.id } })).affiliateId).toBe(from.id);
  });
});

describe('promo codes pushed to the platform (MTR-6)', () => {
  it('creates, updates, retries a failure and skips an inactive new code', async () => {
    const a = await makeAffiliate();
    const connector = await prisma.connector.create({
      data: {
        platform: 'match_trader',
        name: `Push ${run}`,
        environment: 'SIMULATOR',
        baseUrl: 'http://sim.test',
        status: 'ACTIVE',
      },
    });
    connectors.push(connector.id);
    await prisma.connector.update({
      where: { id: connector.id },
      data: { credentialsEncrypted: encryptCredentials(connector.id, { apiToken: 't', webhookSecret: 's' }) },
    });
    const calls: { method: string; url: string; body: Record<string, unknown> }[] = [];
    let failNext = false;
    const fakeFetch = (async (url: URL | string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      calls.push({ method: init?.method ?? 'GET', url: String(url), body });
      if (failNext) return new Response(JSON.stringify({ error: 'code already exists' }), { status: 409 });
      const id = String(url).split('/discount-codes/')[1] ?? `mt-${calls.length}`;
      return new Response(JSON.stringify({ uuid: id, ...body }), { status: 200 });
    }) as typeof fetch;
    const code = `PUSH${run.toUpperCase()}`;
    const c = await prisma.coupon.create({
      data: { code, discountValue: 15, affiliateId: a.id, createdBy: users[0] as string },
    });
    const off = await prisma.coupon.create({
      data: { code: `${code}X`, discountValue: 5, isActive: false, createdBy: users[0] as string },
    });
    coupons.push(c.id, off.id);
    const push = (now: Date) =>
      pushPromoCodes(prisma, {
        now,
        fetch: fakeFetch,
        connectorIds: [connector.id],
        couponIds: [c.id, off.id],
      });

    const t0 = new Date();
    expect(await push(t0)).toEqual({ pushed: 1, failed: 0, skipped: 1 });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      body: { code, type: 'PERCENTAGE', value: 15, partnerRef: a.referralCode },
    });
    let row = await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.platformCodeId).toBe('mt-1');
    expect(row.pushConnectorId).toBe(connector.id);

    // Nothing changed: nothing to push
    expect(await push(new Date(t0.getTime() + 1000))).toEqual({ pushed: 0, failed: 0, skipped: 0 });

    // Changed: an update of the same code; a failure is kept and retried later
    await prisma.coupon.update({ where: { id: c.id }, data: { discountValue: 20 } });
    failNext = true;
    expect((await push(new Date(Date.now() + 2000))).failed).toBe(1);
    row = await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.pushError).toMatch(/409/);
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { value: 20 } });
    expect(calls.at(-1)?.url).toContain('/v1/prop/discount-codes/mt-1');
    failNext = false;
    expect((await push(new Date(Date.now() + 5 * 60_000))).pushed).toBe(0); // not yet
    expect((await push(new Date(Date.now() + 20 * 60_000))).pushed).toBe(1);
    row = await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.pushError).toBeNull();
  });
});
