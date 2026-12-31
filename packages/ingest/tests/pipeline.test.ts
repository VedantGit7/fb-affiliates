/**
 * The event pipeline against the real database (DATABASE_URL). Each run uses its own source and
 * platform keys, so tests never see each other's events or traders.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emailHash, type IngestContext, ingestEvent, processPending, RETRY_DAYS, storeRates } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `tst_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const day = (d: string) => new Date(`${d}T12:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

async function makeAffiliate() {
  const email = `ing.${run}.${++n}@fb.test`;
  const user = await prisma.user.create({
    data: { email, name: 'Ingest test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const affiliate = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `ING${randomBytes(4).toString('hex').toUpperCase()}`,
      payoutDetails: {},
    },
  });
  return { ...affiliate, email };
}

const click = (affiliateId: string, at: Date, isBot = false) =>
  prisma.click.create({ data: { affiliateId, createdAt: at, isBot } });

function ev(e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type'>): CanonicalEvent {
  return {
    externalId: uid('ev'),
    occurredAt: day('2026-11-02'),
    trader: { externalId: uid('tr') },
    raw: {},
    ...e,
  };
}

const eventRow = (id: string) => prisma.platformEvent.findUniqueOrThrow({ where: { id } });
const traderRow = (externalId: string) =>
  prisma.trader.findUniqueOrThrow({
    where: { brandId_platform_externalId: { brandId: DEFAULT_BRAND_ID, platform: source, externalId } },
  });

let a1: Awaited<ReturnType<typeof makeAffiliate>>;
let a2: Awaited<ReturnType<typeof makeAffiliate>>;
const promo = `PROMO${run.toUpperCase()}`;
const productExt = uid('offer');

beforeAll(async () => {
  a1 = await makeAffiliate();
  a2 = await makeAffiliate();
  await prisma.coupon.create({
    data: { code: promo, discountValue: 10, affiliateId: a2.id, createdBy: users[1] },
  });
  await prisma.product.create({
    data: { externalId: productExt, name: '100k 2-step', priceCents: 49_900, accountSize: 100_000, steps: 2 },
  });
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } }); // trading accounts cascade
  await prisma.product.deleteMany({ where: { externalId: productExt } });
  await prisma.coupon.deleteMany({ where: { code: { startsWith: promo } } });
  await prisma.fxRate.deleteMany({ where: { source: 'test' } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } }); // system emails (COMM-1)
  await prisma.user.deleteMany({ where: { id: { in: users } } }); // affiliates and clicks cascade
  await prisma.$disconnect();
});

describe('ingestEvent', () => {
  it('binds a trader to the affiliate whose click came with the signup', async () => {
    const c = await click(a1.id, day('2026-11-01'));
    const e = ev({
      type: 'SIGNUP',
      trader: { externalId: uid('tr'), email: 'Trader@Example.com', country: 'gb' },
      attribution: { clickId: c.id },
      raw: { email: 'Trader@Example.com', leadDetails: { source: `fbp_cid=${c.id}` } },
    });
    const r = await ingestEvent(prisma, e, ctx);
    expect(r).toMatchObject({ status: 'PROCESSED', affiliateId: a1.id, duplicate: false });

    const t = await traderRow(e.trader.externalId);
    expect(t).toMatchObject({
      affiliateId: a1.id,
      clickId: c.id,
      attributionMethod: 'COOKIE',
      country: 'GB',
    });
    expect(t.emailHash).toBe(emailHash('trader@example.com'));
    expect(t.signedUpAt?.toISOString()).toBe(e.occurredAt.toISOString());
    const log = await prisma.traderAttribution.findMany({ where: { traderId: t.id } });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ toAffiliateId: a1.id, method: 'COOKIE', changedById: null });

    // Stored without personal data
    const row = await eventRow(r.eventId);
    // (the address never; only its domain, for the disposable-email rule)
    expect(JSON.stringify(row.payload)).not.toMatch(/trader@/i);
    expect(JSON.stringify((row.payload as { raw: unknown }).raw)).not.toMatch(/example\.com/i);
    expect(t.emailDomain).toBe('example.com');
    expect((row.payload as { raw: { leadDetails: { source: string } } }).raw.leadDetails.source).toContain(
      c.id,
    );
  });

  it('stores an event once, however often it is sent (EVT-4)', async () => {
    const e = ev({ type: 'SIGNUP' });
    const first = await ingestEvent(prisma, e, ctx);
    const again = await ingestEvent(prisma, { ...e, raw: { resent: true } }, ctx);
    expect(again).toMatchObject({ eventId: first.eventId, duplicate: true, status: first.status });
    expect(await prisma.platformEvent.count({ where: { source, externalId: e.externalId } })).toBe(1);
  });

  it('rejects events the database cannot hold', async () => {
    await expect(ingestEvent(prisma, ev({ type: 'PURCHASE', amountCents: 9.5 }), ctx)).rejects.toThrow(
      /cents/,
    );
    await expect(ingestEvent(prisma, ev({ type: 'PURCHASE', currency: 'usd' }), ctx)).rejects.toThrow(
      /currency/,
    );
    await expect(ingestEvent(prisma, ev({ type: 'SIGNUP', externalId: ' ' }), ctx)).rejects.toThrow(
      /externalId/,
    );
  });

  it('keeps the first affiliate for life (TRK-6)', async () => {
    const trader = { externalId: uid('tr') };
    await ingestEvent(
      prisma,
      ev({ type: 'SIGNUP', trader, attribution: { referralCode: a1.referralCode.toLowerCase() } }),
      ctx,
    );
    const c2 = await click(a2.id, day('2026-11-02'));
    const r = await ingestEvent(
      prisma,
      ev({
        type: 'PURCHASE',
        trader,
        attribution: { clickId: c2.id, promoCode: promo },
        amountCents: 49_900,
        currency: 'USD',
      }),
      ctx,
    );
    expect(r).toMatchObject({ status: 'PROCESSED', affiliateId: a1.id });
    expect(await traderRow(trader.externalId)).toMatchObject({
      affiliateId: a1.id,
      attributionMethod: 'REFERRAL_CODE',
    });
  });

  it('a promo code beats another affiliate’s click (brand setting)', async () => {
    const c = await click(a1.id, day('2026-11-01'));
    const r = await ingestEvent(
      prisma,
      ev({
        type: 'PURCHASE',
        attribution: { clickId: c.id, promoCode: promo.toLowerCase() },
        amountCents: 100,
        currency: 'USD',
      }),
      ctx,
    );
    expect(r).toMatchObject({ status: 'PROCESSED', affiliateId: a2.id });
  });

  it('ignores bot clicks and clicks outside the attribution window', async () => {
    const bot = await click(a1.id, day('2026-11-01'), true);
    const old = await click(a1.id, day('2026-01-01'));
    const r1 = await ingestEvent(prisma, ev({ type: 'SIGNUP', attribution: { clickId: bot.id } }), ctx);
    const r2 = await ingestEvent(prisma, ev({ type: 'SIGNUP', attribution: { clickId: old.id } }), ctx);
    const r3 = await ingestEvent(
      prisma,
      ev({ type: 'SIGNUP', attribution: { clickId: `c${'x'.repeat(24)}` } }),
      ctx,
    );
    expect(r1).toMatchObject({ status: 'UNATTRIBUTED', affiliateId: null, error: 'click was from a bot' });
    expect(r2.error).toBe('click is outside the attribution window');
    expect(r3.error).toMatch(/click not found/);
  });

  it('ignores self-referrals: the trader’s email is the affiliate’s own', async () => {
    const r = await ingestEvent(
      prisma,
      ev({
        type: 'SIGNUP',
        trader: { externalId: uid('tr'), email: a1.email.toUpperCase() },
        attribution: { referralCode: a1.referralCode },
      }),
      ctx,
    );
    expect(r).toMatchObject({ status: 'IGNORED', affiliateId: null });
    expect(r.error).toMatch(/self-referral/);
  });

  it('links the product and keeps unknown products for mapping later (MTR-5)', async () => {
    const known = await ingestEvent(
      prisma,
      ev({ type: 'PURCHASE', product: { externalId: productExt }, amountCents: 49_900, currency: 'USD' }),
      ctx,
    );
    const unknown = await ingestEvent(
      prisma,
      ev({ type: 'PURCHASE', product: { externalId: 'nope' }, amountCents: 1, currency: 'USD' }),
      ctx,
    );
    expect((await eventRow(known.eventId)).productId).not.toBeNull();
    expect(await eventRow(unknown.eventId)).toMatchObject({ productId: null, productExternalId: 'nope' });
  });
});

describe('arriving out of order', () => {
  it('a purchase that came before its signup is attributed when the signup (with the click) arrives', async () => {
    const trader = { externalId: uid('tr') };
    const c = await click(a1.id, day('2026-11-01'));
    const p = await ingestEvent(
      prisma,
      ev({ type: 'PURCHASE', trader, occurredAt: day('2026-11-03'), amountCents: 100, currency: 'USD' }),
      ctx,
    );
    expect(p.status).toBe('UNATTRIBUTED');
    const s = await ingestEvent(
      prisma,
      ev({ type: 'SIGNUP', trader, occurredAt: day('2026-11-02'), attribution: { clickId: c.id } }),
      ctx,
    );
    expect(s).toMatchObject({ status: 'PROCESSED', affiliateId: a1.id });
    expect(await eventRow(p.eventId)).toMatchObject({ status: 'PROCESSED', affiliateId: a1.id });
  });

  it('a purchase made before a promo code was used stays unattributed', async () => {
    const trader = { externalId: uid('tr') };
    const before = await ingestEvent(
      prisma,
      ev({ type: 'PURCHASE', trader, occurredAt: day('2026-11-01'), amountCents: 100, currency: 'USD' }),
      ctx,
    );
    const signup = await ingestEvent(
      prisma,
      ev({ type: 'SIGNUP', trader, occurredAt: day('2026-10-30') }),
      ctx,
    );
    const withCode = await ingestEvent(
      prisma,
      ev({
        type: 'PURCHASE',
        trader,
        occurredAt: day('2026-11-05'),
        attribution: { promoCode: promo },
        amountCents: 100,
        currency: 'USD',
      }),
      ctx,
    );
    expect(withCode).toMatchObject({ status: 'PROCESSED', affiliateId: a2.id });
    expect(await eventRow(before.eventId)).toMatchObject({ status: 'UNATTRIBUTED', affiliateId: null });
    expect(await eventRow(signup.eventId)).toMatchObject({ status: 'PROCESSED', affiliateId: a2.id });
  });

  it('credits a code only while it is on, inside its dates and not used up (6.70)', async () => {
    const make = (suffix: string, data: { isActive?: boolean; expiresAt?: Date; maxUses?: number }) =>
      prisma.coupon.create({
        data: {
          code: `${promo}${suffix}`,
          discountValue: 10,
          affiliateId: a2.id,
          createdBy: users[1],
          ...data,
        },
      });
    await make('OFF', { isActive: false });
    await make('OLD', { expiresAt: day('2026-11-01') });
    await make('ONE', { maxUses: 1 });
    const buy = (code: string, at: string, extra: Partial<CanonicalEvent> = {}) =>
      ingestEvent(
        prisma,
        ev({
          type: 'PURCHASE',
          occurredAt: day(at),
          attribution: { promoCode: code },
          amountCents: 100,
          currency: 'USD',
          ...extra,
        }),
        ctx,
      );

    // A paused code: the referral code that came with it decides, and the reason is kept
    const paused = await buy(`${promo}OFF`, '2026-11-05', {
      attribution: { promoCode: `${promo}OFF`, referralCode: a1.referralCode },
    });
    expect(paused).toMatchObject({ status: 'PROCESSED', affiliateId: a1.id });
    const t = await prisma.platformEvent.findUniqueOrThrow({
      where: { id: paused.eventId },
      select: { traderId: true },
    });
    const log = await prisma.traderAttribution.findFirstOrThrow({ where: { traderId: t.traderId ?? '' } });
    expect(log).toMatchObject({ method: 'REFERRAL_CODE' });
    expect(log.reason).toContain('not counted: the code is turned off');

    // An ended code with nothing else: nobody is credited, and the event says why
    const ended = await buy(`${promo}OLD`, '2026-11-05');
    expect(ended).toMatchObject({ status: 'UNATTRIBUTED', affiliateId: null });
    expect((await eventRow(ended.eventId)).error).toContain('not counted: the code had ended');
    // ... but a purchase before it ended still counts
    expect(await buy(`${promo}OLD`, '2026-10-20')).toMatchObject({ status: 'PROCESSED', affiliateId: a2.id });

    // One use: the first purchase counts, the next one does not
    expect(await buy(`${promo}ONE`, '2026-11-06')).toMatchObject({ status: 'PROCESSED', affiliateId: a2.id });
    const second = await buy(`${promo}ONE`, '2026-11-07');
    expect(second).toMatchObject({ status: 'UNATTRIBUTED' });
    expect((await eventRow(second.eventId)).error).toContain('not counted: the code was used up');
  });

  it('marks the purchase that happened first as the first purchase, whatever order they arrive in', async () => {
    const trader = { externalId: uid('tr') };
    const later = await ingestEvent(
      prisma,
      ev({ type: 'PURCHASE', trader, occurredAt: day('2026-11-10'), amountCents: 100, currency: 'USD' }),
      ctx,
    );
    expect((await eventRow(later.eventId)).isFirstPurchase).toBe(true);
    const earlier = await ingestEvent(
      prisma,
      ev({ type: 'PURCHASE', trader, occurredAt: day('2026-11-04'), amountCents: 100, currency: 'USD' }),
      ctx,
    );
    expect((await eventRow(earlier.eventId)).isFirstPurchase).toBe(true);
    expect((await eventRow(later.eventId)).isFirstPurchase).toBe(false);
    expect((await traderRow(trader.externalId)).firstPurchaseAt?.toISOString()).toBe(
      day('2026-11-04').toISOString(),
    );
  });

  it('a refund waits for its purchase, then follows the purchase’s affiliate and currency', async () => {
    const trader = { externalId: uid('tr') };
    const orderId = uid('order');
    const refund = await ingestEvent(
      prisma,
      ev({ type: 'REFUND', trader, orderId, occurredAt: day('2026-11-06') }),
      ctx,
    );
    expect(refund).toMatchObject({ status: 'RECEIVED', error: `waiting for purchase ${orderId}` });

    await ingestEvent(
      prisma,
      ev({
        type: 'PURCHASE',
        trader,
        externalId: orderId,
        orderId,
        attribution: { referralCode: a1.referralCode },
        amountCents: 20_000,
        currency: 'USD',
      }),
      ctx,
    );
    await processPending(prisma);
    expect(await eventRow(refund.eventId)).toMatchObject({
      status: 'PROCESSED',
      affiliateId: a1.id,
      amountCents: 20_000,
      currency: 'USD',
      netBaseCents: 20_000,
      error: null,
    });
  });
});

describe('currency (EVT-6)', () => {
  it('waits for a rate, then converts the net amount at the event date', async () => {
    const e = ev({
      type: 'PURCHASE',
      occurredAt: day('2003-03-05'),
      amountCents: 12_000,
      taxCents: 2_000,
      currency: 'EUR',
    });
    const r = await ingestEvent(prisma, e, ctx);
    expect(r).toMatchObject({ status: 'RECEIVED', error: 'no EUR→USD rate for 2003-03-05' });

    // A rate from two days before is still used (weekends and holidays have none)
    await storeRates(
      prisma,
      [{ currency: 'EUR', date: new Date('2003-03-03T00:00:00Z'), usdPerUnit: 1.25 }],
      'test',
    );
    const res = await processPending(prisma);
    expect(res.processed).toBeGreaterThanOrEqual(1);
    const row = await eventRow(r.eventId);
    expect(row.status).toBe('UNATTRIBUTED');
    expect(Number(row.fxRate)).toBe(1.25);
    expect(row.netBaseCents).toBe(12_500); // (120.00 − 20.00) × 1.25
  });

  it(`gives up after ${RETRY_DAYS} days`, async () => {
    const e = ev({ type: 'PURCHASE', occurredAt: day('2003-06-05'), amountCents: 100, currency: 'EUR' });
    const r = await ingestEvent(prisma, e, ctx, {
      now: new Date(Date.now() - (RETRY_DAYS + 1) * 86_400_000),
    });
    expect(r.status).toBe('RECEIVED');
    await processPending(prisma);
    const row = await eventRow(r.eventId);
    expect(row.status).toBe('FAILED');
    expect(row.error).toMatch(/^gave up after 7 days: no EUR→USD rate/);
  });
});

describe('trading accounts (MTR-3)', () => {
  it('creates the account on the first event and updates its stage and status', async () => {
    const trader = { externalId: uid('tr') };
    const account = uid('acct');
    const opened = ev({
      type: 'FUNDED',
      trader,
      tradingAccount: {
        externalId: account,
        stage: 'FUNDED',
        status: 'ACTIVE',
        productExternalId: productExt,
        openedAt: day('2026-11-01'),
      },
    });
    await ingestEvent(prisma, opened, ctx);
    await ingestEvent(
      prisma,
      ev({
        type: 'ACCOUNT_CLOSED',
        trader,
        occurredAt: day('2026-11-20'),
        tradingAccount: { externalId: account, status: 'CLOSED' },
      }),
      ctx,
    );
    const row = await prisma.tradingAccount.findUniqueOrThrow({
      where: {
        brandId_platform_externalId: { brandId: DEFAULT_BRAND_ID, platform: source, externalId: account },
      },
      include: { product: true },
    });
    expect(row).toMatchObject({ stage: 'FUNDED', status: 'CLOSED' });
    expect(row.product?.externalId).toBe(productExt);
    expect(row.closedAt?.toISOString()).toBe(day('2026-11-20').toISOString());
  });
});

describe('concurrency', () => {
  it('handles the same trader’s events in parallel without duplicates or lost updates', async () => {
    const trader = { externalId: uid('tr') };
    const c = await click(a1.id, day('2026-11-01'));
    const events = [
      ev({ type: 'SIGNUP', trader, attribution: { clickId: c.id } }),
      ...Array.from({ length: 6 }, (_, i) =>
        ev({ type: 'PURCHASE', trader, occurredAt: day(`2026-11-1${i}`), amountCents: 100, currency: 'USD' }),
      ),
    ];
    const results = await Promise.all(
      [...events, events[1], events[2]].map((e) => ingestEvent(prisma, e, ctx)),
    );
    expect(results.filter((r) => r.duplicate)).toHaveLength(2);
    expect(await prisma.trader.count({ where: { platform: source, externalId: trader.externalId } })).toBe(1);
    const t = await traderRow(trader.externalId);
    const rows = await prisma.platformEvent.findMany({
      where: { traderId: t.id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(rows).toHaveLength(7);
    // Whatever order they ran in, the signup's click binds every purchase after it
    expect(rows.every((r) => r.status === 'PROCESSED' && r.affiliateId === a1.id)).toBe(true);
    expect(rows.filter((r) => r.isFirstPurchase).map((r) => r.occurredAt.toISOString())).toEqual([
      day('2026-11-10').toISOString(),
    ]);
  });
});
