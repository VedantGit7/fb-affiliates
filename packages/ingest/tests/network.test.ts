/**
 * Network mode (P4 step 4.10) against the real database: an advertiser reports results through
 * its own Events API connector; each result reaches an offer goal, pays the partner the goal's
 * partner payout (with the masters' overrides) and books what the advertiser pays. "Done when
 * every sale's margin adds up (advertiser = partner + overrides + margin)."
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { markCompliant, rejectCommission, setMaster } from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import { advertiserTraderPlatform } from '@fb/shared/offers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type IngestContext, ingestEvent } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
const advertisers: string[] = [];
const connectors: string[] = [];
const day = (d: string) => new Date(`${d}T12:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

async function partner(plan?: Partial<Prisma.CommissionPlanUncheckedCreateInput>) {
  const user = await prisma.user.create({
    data: { email: `net.${run}.${++n}@fb.test`, name: `Net test ${n}`, role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: 'ACTIVE',
      userId: user.id,
      referralCode: `NT${randomBytes(4).toString('hex').toUpperCase()}`,
    },
  });
  await markCompliant(prisma, a.id);
  affiliates.push(a.id);
  if (plan) {
    const p = await prisma.commissionPlan.create({
      data: { name: uid('plan'), type: 'CPA', cpaCents: 7_777, holdDays: 7, ...plan },
    });
    plans.push(p.id);
    await prisma.planAssignment.create({
      data: { planId: p.id, affiliateId: a.id, effectiveFrom: day('2026-01-01') },
    });
  }
  return a;
}

async function advertiser(data: Partial<Prisma.AdvertiserUncheckedCreateInput> = {}) {
  const adv = await prisma.advertiser.create({
    data: { name: uid('Advertiser'), status: 'active', ...data },
  });
  advertisers.push(adv.id);
  const conn = await prisma.connector.create({
    data: {
      platform: 'events_api',
      name: uid('adv-conn'),
      environment: 'SIMULATOR',
      status: 'ACTIVE',
      advertiserId: adv.id,
    },
  });
  connectors.push(conn.id);
  const ctx: IngestContext = {
    brandId: DEFAULT_BRAND_ID,
    source: 'events_api',
    connectorId: conn.id,
    traderPlatform: advertiserTraderPlatform(adv.id),
  };
  return { adv, ctx };
}

async function offer(advertiserId: string, data: Partial<Prisma.OfferUncheckedCreateInput> = {}) {
  return prisma.offer.create({
    data: {
      advertiserId,
      name: uid('Offer'),
      status: 'ACTIVE',
      joining: 'OPEN',
      ...data,
      goals: {
        create: [
          {
            key: 'reg',
            name: 'Registration',
            eventType: 'SIGNUP',
            advertiserValue: 5,
            partnerValue: 3,
            sortOrder: 0,
          },
          {
            key: 'ftd',
            name: 'First deposit',
            eventType: 'PURCHASE',
            advertiserValue: 120,
            partnerValue: 80,
            sortOrder: 1,
          },
          {
            key: 'rebuy',
            name: 'Repeat purchase',
            eventType: 'PURCHASE',
            firstOnly: false,
            advertiserType: 'PERCENT',
            advertiserValue: 30,
            partnerType: 'PERCENT',
            partnerValue: 20,
            sortOrder: 2,
          },
        ],
      },
    },
    include: { goals: true },
  });
}

const click = (affiliateId: string, offerId: string | null) =>
  // Before every event of the tests (clicks after the result do not attribute it)
  prisma.click.create({ data: { affiliateId, offerId, createdAt: day('2026-11-01') }, select: { id: true } });

function ingest(
  ctx: IngestContext,
  e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type' | 'occurredAt' | 'trader'>,
) {
  return ingestEvent(prisma, { externalId: uid('ev'), raw: {}, ...e }, ctx, {
    now: new Date(e.occurredAt.getTime() + 3_600_000),
  });
}

const conversion = (eventId: string | null | undefined) =>
  prisma.networkConversion.findUnique({ where: { eventId: eventId as string } });

/** advertiser = partner + overrides + margin, after what refunds took back */
function addsUp(c: NonNullable<Awaited<ReturnType<typeof conversion>>>) {
  expect(c.advertiserCents - c.advertiserReversedCents).toBe(
    c.partnerCents - c.partnerReversedCents + (c.overrideCents - c.overrideReversedCents) + c.marginCents,
  );
}

beforeAll(async () => {
  await prisma.networkSettings.upsert({
    where: { brandId: DEFAULT_BRAND_ID },
    create: {
      brandId: DEFAULT_BRAND_ID,
      advertiserStatuses: [
        { key: 'active', label: 'Active', active: true },
        { key: 'paused', label: 'Paused', active: false },
      ],
    },
    update: {},
  });
});

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.offer.deleteMany({ where: { advertiserId: { in: advertisers } } });
  await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
  await prisma.trader.deleteMany({
    where: { platform: { in: [...advertisers.map(advertiserTraderPlatform), `net_${run}`] } },
  });
  await prisma.advertiser.deleteMany({ where: { id: { in: advertisers } } });
  await prisma.click.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('network mode: goals, payouts and the margin (NET-4, NET-5)', () => {
  it('pays each goal its own payout and books the margin, with master overrides', async () => {
    const master = await partner({ overrides: { basis: 'COMMISSION', levels: ['10'] } });
    const sub = await partner({});
    await prisma.$transaction((tx) =>
      setMaster(tx, { affiliateId: sub.id, masterId: master.id, reason: 'test' }),
    );
    const { adv, ctx } = await advertiser();
    const o = await offer(adv.id, { holdDays: 3 });
    const c = await click(sub.id, o.id);
    const trader = { externalId: uid('tr'), country: 'ES' };

    // Registration: 5.00 from the advertiser, 3.00 to the partner, 0.30 to the master
    const reg = await ingest(ctx, {
      type: 'SIGNUP',
      occurredAt: day('2026-11-02'),
      trader,
      attribution: { clickId: c.id },
    });
    expect(reg).toMatchObject({ status: 'PROCESSED', affiliateId: sub.id });
    const ev = await prisma.platformEvent.findUniqueOrThrow({ where: { id: reg.eventId as string } });
    expect(ev.offerId).toBe(o.id);
    const r1 = await conversion(reg.eventId);
    expect(r1).toMatchObject({
      status: 'APPROVED',
      advertiserCents: 500,
      partnerCents: 300,
      overrideCents: 30,
      marginCents: 170,
      goalId: o.goals.find((g) => g.key === 'reg')?.id,
    });
    addsUp(r1 as NonNullable<typeof r1>);
    // The partner's plan (CPA 77.77) pays nothing here: the goal pays
    const own = await prisma.commission.findMany({
      where: { eventId: reg.eventId as string },
      orderBy: { tierLevel: 'asc' },
    });
    expect(own.map((x) => [x.affiliateId, x.tierLevel, x.kind, x.amountCents])).toEqual([
      [sub.id, 0, 'NETWORK', 300],
      [master.id, 1, 'NETWORK', 30],
    ]);
    // The partner's commission names the goal and their own payout, never the advertiser's
    // (IDs are left out of the check: a random ID can contain "500")
    const shown = JSON.stringify(own[0]?.calc, (k, v) => (/id$/i.test(k) ? undefined : v));
    expect(shown).not.toMatch(/500|advertiser/i);
    expect(own[0]?.calc).toMatchObject({ goal: 'Registration', goalKey: 'reg', payout: '3', holdDays: 3 });

    // First purchase reaches "ftd" (first only); the next one "rebuy" (a share of the sale)
    const order1 = uid('ord');
    const p1 = await ingest(ctx, {
      type: 'PURCHASE',
      occurredAt: day('2026-11-03'),
      trader,
      externalId: order1,
      orderId: order1,
      amountCents: 50_000,
      currency: 'USD',
    });
    const c1 = await conversion(p1.eventId);
    expect(c1).toMatchObject({
      advertiserCents: 12_000,
      partnerCents: 8_000,
      overrideCents: 800,
      marginCents: 3_200,
    });
    const p2 = await ingest(ctx, {
      type: 'PURCHASE',
      occurredAt: day('2026-11-04'),
      trader,
      amountCents: 20_000,
      currency: 'USD',
    });
    const c2 = await conversion(p2.eventId);
    expect(c2).toMatchObject({
      advertiserCents: 6_000,
      partnerCents: 4_000,
      overrideCents: 400,
      marginCents: 1_600,
    });
    expect(c2?.goalId).toBe(o.goals.find((g) => g.key === 'rebuy')?.id);

    // A half refund takes back half of every amount; the margin still adds up
    await ingest(ctx, {
      type: 'REFUND',
      occurredAt: day('2026-11-05'),
      trader,
      orderId: order1,
      amountCents: 25_000,
      currency: 'USD',
    });
    const half = await conversion(p1.eventId);
    expect(half).toMatchObject({
      status: 'APPROVED',
      advertiserReversedCents: 6_000,
      partnerReversedCents: 4_000,
      overrideReversedCents: 400,
      marginCents: 1_600,
    });
    addsUp(half as NonNullable<typeof half>);
    // The rest of it: fully reversed, margin 0
    await ingest(ctx, {
      type: 'REFUND',
      occurredAt: day('2026-11-06'),
      trader,
      orderId: order1,
      amountCents: 25_000,
      currency: 'USD',
    });
    const all = await conversion(p1.eventId);
    expect(all).toMatchObject({ status: 'REVERSED', marginCents: 0 });

    // Staff reject the repeat-purchase payout: the network keeps what nobody is paid
    const pay = await prisma.commission.findFirstOrThrow({
      where: { eventId: p2.eventId as string, tierLevel: 0 },
    });
    expect(await rejectCommission(prisma, pay.id, 'test', null)).toBe(true);
    const rej = await conversion(p2.eventId);
    expect(rej).toMatchObject({
      partnerReversedCents: 4_000,
      overrideReversedCents: 400,
      marginCents: 6_000,
    });
    addsUp(rej as NonNullable<typeof rej>);

    // Processing again changes nothing
    const again = await ingest(ctx, {
      type: 'SIGNUP',
      occurredAt: day('2026-11-02'),
      trader,
      externalId: ev.externalId,
    });
    expect(again.duplicate).toBe(true);
    expect(await prisma.networkConversion.count({ where: { offerId: o.id } })).toBe(3);
  });

  it('takes a goal the advertiser names, and refuses one that does not fit', async () => {
    const p = await partner();
    const { adv, ctx } = await advertiser();
    const o = await offer(adv.id);
    const c = await click(p.id, o.id);
    const trader = { externalId: uid('tr') };
    await ingest(ctx, {
      type: 'SIGNUP',
      occurredAt: day('2026-11-02'),
      trader,
      attribution: { clickId: c.id },
    });
    const named = await ingest(ctx, {
      type: 'PURCHASE',
      occurredAt: day('2026-11-03'),
      trader,
      amountCents: 10_000,
      currency: 'USD',
      offer: { goal: 'rebuy' },
    });
    expect(await conversion(named.eventId)).toMatchObject({ advertiserCents: 3_000, partnerCents: 2_000 });
    // A goal of another event type: no conversion, nothing paid
    const wrong = await ingest(ctx, {
      type: 'PURCHASE',
      occurredAt: day('2026-11-04'),
      trader,
      amountCents: 10_000,
      currency: 'USD',
      offer: { goal: 'reg' },
    });
    expect(await conversion(wrong.eventId)).toBeNull();
    expect(await prisma.commission.count({ where: { eventId: wrong.eventId as string } })).toBe(0);
  });

  it('refuses results over a cap, of a paused advertiser, a private offer or another country', async () => {
    const p = await partner();
    const { adv, ctx } = await advertiser({ monthlyBudgetCents: 1_200 });
    const capped = await offer(adv.id, { dailyCap: 1 });
    const result = async (offerId: string, at: string, country?: string) => {
      const c = await click(p.id, offerId);
      const r = await ingest(ctx, {
        type: 'SIGNUP',
        occurredAt: day(at),
        trader: { externalId: uid('tr'), country },
        attribution: { clickId: c.id },
      });
      return conversion(r.eventId);
    };
    expect((await result(capped.id, '2026-11-10'))?.status).toBe('APPROVED');
    const over = await result(capped.id, '2026-11-10');
    expect(over).toMatchObject({ status: 'OVER_CAP', advertiserCents: 0, partnerCents: 0, marginCents: 0 });
    expect(over?.note).toMatch(/daily cap of 1/);
    // The next day the daily cap starts again; the advertiser's budget (12.00) still counts
    expect((await result(capped.id, '2026-11-11'))?.status).toBe('APPROVED');
    const other = await offer(adv.id);
    expect((await result(other.id, '2026-11-12'))?.status).toBe('OVER_CAP');
    expect((await result(other.id, '2026-11-12'))?.note).toMatch(/advertiser’s monthly budget/);

    const { adv: adv2, ctx: ctx2 } = await advertiser();
    const priv = await offer(adv2.id, { visibility: 'PRIVATE', countries: ['ES', 'MX'] });
    const go = async (country: string) => {
      const c = await click(p.id, priv.id);
      const r = await ingest(ctx2, {
        type: 'SIGNUP',
        occurredAt: day('2026-11-12'),
        trader: { externalId: uid('tr'), country },
        attribution: { clickId: c.id },
      });
      return conversion(r.eventId);
    };
    expect((await go('ES'))?.note).toMatch(/not let into/);
    await prisma.offerAccess.create({ data: { offerId: priv.id, affiliateId: p.id } });
    expect((await go('ES'))?.status).toBe('APPROVED');
    expect(await go('FR')).toMatchObject({
      status: 'REFUSED',
      note: expect.stringMatching(/does not take FR/),
    });
    await prisma.advertiser.update({ where: { id: adv2.id }, data: { status: 'paused' } });
    expect(await go('MX')).toMatchObject({ status: 'REFUSED', note: 'the advertiser is Paused' });
    expect(await prisma.commission.count({ where: { affiliateId: p.id, status: { not: 'REJECTED' } } })).toBe(
      3,
    );
  });

  it('needs an offer: an advertiser’s result without one earns nothing, other sources never make one', async () => {
    const p = await partner({});
    const { adv, ctx } = await advertiser();
    const o = await offer(adv.id);
    // A click on the partner's ordinary link (no offer): the advertiser's result is ignored
    const plain = await click(p.id, null);
    const r = await ingest(ctx, {
      type: 'SIGNUP',
      occurredAt: day('2026-11-02'),
      trader: { externalId: uid('tr') },
      attribution: { clickId: plain.id },
    });
    expect(r).toMatchObject({ status: 'IGNORED', error: expect.stringMatching(/needs its offer/) });
    // Naming an offer of another advertiser is refused too
    const { ctx: otherCtx } = await advertiser();
    const r2 = await ingest(otherCtx, {
      type: 'SIGNUP',
      occurredAt: day('2026-11-02'),
      trader: { externalId: uid('tr') },
      attribution: { clickId: plain.id },
      offer: { id: o.id },
    });
    expect(r2.error).toMatch(/not one of this advertiser’s/);
    // The brand's own connector: the offer it names means nothing, the plan pays as usual
    const own = await prisma.connector.create({
      data: { platform: 'events_api', name: uid('own-conn'), environment: 'SIMULATOR', status: 'ACTIVE' },
    });
    connectors.push(own.id);
    const r3 = await ingest(
      { brandId: DEFAULT_BRAND_ID, source: 'events_api', connectorId: own.id, traderPlatform: `net_${run}` },
      {
        type: 'PURCHASE',
        occurredAt: day('2026-11-03'),
        trader: { externalId: uid('tr') },
        attribution: { clickId: (await click(p.id, o.id)).id },
        amountCents: 10_000,
        currency: 'USD',
        offer: { id: o.id },
      },
    );
    expect(r3.status).toBe('PROCESSED');
    expect(await conversion(r3.eventId)).toBeNull();
    expect((await prisma.commission.findFirst({ where: { eventId: r3.eventId as string } }))?.kind).toBe(
      'CPA',
    );
  });
});
