/**
 * The commission engine (@fb/engine) through the event pipeline, against the real database:
 * events in, commissions and reversals out (SPEC COM-1..9, COM-12). Each run uses its own source,
 * affiliates and plans; affiliate-level assignments override the brand default plan.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { matureCommissions, rejectCommission, settleNegativeBalance } from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type IngestContext, ingestEvent, reassignTrader } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `com_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
const products: string[] = [];
/** Events entered by hand have source "manual"; removed by ID */
const manualEvents: string[] = [];
const day = (d: string) => new Date(`${d}T12:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

async function makeAffiliate(extra: Partial<Prisma.AffiliateUncheckedCreateInput> = {}) {
  const user = await prisma.user.create({
    data: { email: `com.${run}.${++n}@fb.test`, name: 'Engine test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `COM${randomBytes(4).toString('hex').toUpperCase()}`,
      ...extra,
    },
  });
  affiliates.push(a.id);
  return a;
}

async function makePlan(
  data: Omit<Prisma.CommissionPlanUncheckedCreateInput, 'name'> & { name?: string },
  rules: Omit<Prisma.CommissionPlanProductRuleUncheckedCreateInput, 'planId'>[] = [],
) {
  const plan = await prisma.commissionPlan.create({ data: { name: uid('plan'), ...data } });
  plans.push(plan.id);
  if (rules.length)
    await prisma.commissionPlanProductRule.createMany({
      data: rules.map((r) => ({ ...r, planId: plan.id })),
    });
  return plan;
}

const assign = (
  planId: string,
  target: Partial<Prisma.PlanAssignmentUncheckedCreateInput>,
  from = '2026-01-01',
) => prisma.planAssignment.create({ data: { planId, effectiveFrom: day(from), ...target } });

async function makeProduct(accountSize: number, type: 'CHALLENGE' | 'RESET' | 'ADDON' = 'CHALLENGE') {
  const p = await prisma.product.create({
    data: { externalId: uid('offer'), name: `${accountSize}`, type, priceCents: 10_000, accountSize },
  });
  products.push(p.id);
  return p;
}

const click = (affiliateId: string, at: Date, campaignId?: string) =>
  prisma.click.create({ data: { affiliateId, createdAt: at, campaignId } });

/** Ingests as if the event arrived an hour after it happened (so hold periods are not over yet). */
const ingest = (e: CanonicalEvent) =>
  ingestEvent(prisma, e, ctx, { now: new Date(e.occurredAt.getTime() + 3_600_000) });

function ev(e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type'>): CanonicalEvent {
  return {
    externalId: uid('ev'),
    occurredAt: day('2026-11-02'),
    trader: { externalId: uid('tr') },
    raw: {},
    ...e,
  };
}

/** A trader bound to the affiliate by a click, signed up on `signup`. */
async function trader(
  affiliateId: string,
  signup = '2026-11-01',
  opts: { country?: string; campaignId?: string } = {},
) {
  const t = { externalId: uid('tr'), country: opts.country };
  const c = await click(affiliateId, day(signup), opts.campaignId);
  const r = await ingest(
    ev({ type: 'SIGNUP', trader: t, occurredAt: day(signup), attribution: { clickId: c.id } }),
  );
  expect(r.status).toBe('PROCESSED');
  return t;
}

const buy = (
  t: { externalId: string },
  at: string,
  amountCents: number,
  extra: Partial<CanonicalEvent> = {},
) => ingest(ev({ type: 'PURCHASE', trader: t, occurredAt: day(at), amountCents, currency: 'USD', ...extra }));

const refund = (
  t: { externalId: string },
  orderId: string,
  at: string,
  amountCents?: number,
  type: 'REFUND' | 'CHARGEBACK' = 'REFUND',
) =>
  ingest(
    ev({
      type,
      trader: t,
      orderId,
      occurredAt: day(at),
      amountCents,
      currency: amountCents ? 'USD' : undefined,
    }),
  );

const commissionsOf = (eventId: string) =>
  prisma.commission.findMany({ where: { eventId }, orderBy: { kind: 'asc' } });

beforeAll(async () => {
  // A known hold for the default plan's tests
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { commissionHoldDays: 14 } });
});

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { id: { in: manualEvents } } });
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions and reversals cascade
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.product.deleteMany({ where: { id: { in: products } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } }); // system emails (COMM-1)
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.partnerGroup.deleteMany({ where: { name: { startsWith: `grp-${run}` } } });
  await prisma.$disconnect();
});

describe('purchases → commissions', () => {
  it('pays the brand default plan (15% of the first purchase) with a 14-day hold, once', async () => {
    const a = await makeAffiliate();
    const t = await trader(a.id);
    const first = await buy(t, '2026-11-03', 29_900);
    const [c] = await commissionsOf(first.eventId);
    expect(c).toMatchObject({
      affiliateId: a.id,
      userId: a.userId,
      kind: 'REVSHARE',
      amountCents: 4485,
      baseCents: 29_900,
      planId: 'plan_default',
      planVersion: 1,
      status: 'PENDING',
      tierLevel: 0,
    });
    expect(c.maturesAt?.toISOString()).toBe(day('2026-11-17').toISOString());
    expect(c.calc).toMatchObject({ percent: '15', scope: 'FIRST_PURCHASE', holdDays: 14 });

    // A repeat purchase earns nothing on this plan; the same purchase again changes nothing
    const second = await buy(t, '2026-11-04', 9_900);
    expect(await commissionsOf(second.eventId)).toEqual([]);
    await ingest(
      ev({
        type: 'PURCHASE',
        externalId: (await prisma.platformEvent.findUniqueOrThrow({ where: { id: first.eventId } }))
          .externalId,
        trader: t,
        occurredAt: day('2026-11-03'),
        amountCents: 29_900,
        currency: 'USD',
      }),
    );
    expect(await prisma.commission.count({ where: { affiliateId: a.id } })).toBe(1);
  });

  it('pays a Hybrid plan with per-product rates; resets earn RevShare only', async () => {
    const p100 = await makeProduct(100_000);
    const p10 = await makeProduct(10_000);
    const plan = await makePlan(
      { type: 'HYBRID', cpaCents: 2_000, revSharePercent: 10, revShareScope: 'ALL_PURCHASES', holdDays: 7 },
      [{ productType: 'CHALLENGE', accountSize: 100_000, cpaCents: 8_000, revSharePercent: 12.5 }],
    );
    const a = await makeAffiliate();
    await assign(plan.id, { affiliateId: a.id });
    const t = await trader(a.id);

    const big = await buy(t, '2026-11-03', 49_900, { product: { externalId: p100.externalId } });
    expect((await commissionsOf(big.eventId)).map((c) => [c.kind, c.amountCents, c.planId])).toEqual([
      ['CPA', 8_000, plan.id],
      ['REVSHARE', 6_238, plan.id], // 12.5% of 499.00 = 62.375
    ]);
    const small = await buy(t, '2026-11-08', 9_900, { product: { externalId: p10.externalId } });
    expect((await commissionsOf(small.eventId)).map((c) => [c.kind, c.amountCents])).toEqual([
      ['REVSHARE', 990],
    ]);
    const reset = await ingest(
      ev({ type: 'RESET', trader: t, occurredAt: day('2026-11-09'), amountCents: 7_900, currency: 'USD' }),
    );
    expect((await commissionsOf(reset.eventId)).map((c) => [c.kind, c.amountCents])).toEqual([
      ['REVSHARE', 790],
    ]);
    const [first] = await commissionsOf(big.eventId);
    expect(first.maturesAt?.toISOString()).toBe(day('2026-11-10').toISOString());
  });

  it('applies the qualification rules', async () => {
    const plan = await makePlan({
      type: 'CPA',
      cpaCents: 5_000,
      qualification: { minPurchaseCents: 10_000, blockCountries: ['US'], maxDaysClickToPurchase: 30 },
    });
    const a = await makeAffiliate();
    await assign(plan.id, { affiliateId: a.id });
    const cheap = await buy(await trader(a.id), '2026-11-03', 9_900);
    const blocked = await buy(await trader(a.id, '2026-11-01', { country: 'US' }), '2026-11-03', 29_900);
    const late = await buy(await trader(a.id, '2026-09-01'), '2026-11-03', 29_900);
    const ok = await buy(await trader(a.id, '2026-11-01', { country: 'GB' }), '2026-11-03', 29_900);
    expect(await commissionsOf(cheap.eventId)).toEqual([]);
    expect(await commissionsOf(blocked.eventId)).toEqual([]);
    expect(await commissionsOf(late.eventId)).toEqual([]);
    expect((await commissionsOf(ok.eventId)).map((c) => c.amountCents)).toEqual([5_000]);
  });

  it('picks the plan by campaign, affiliate, group and country, with effective dates', async () => {
    const group = await prisma.partnerGroup.create({ data: { name: `grp-${run}` } });
    const [pCamp, pAff, pOld, pGroup, pCountry] = await Promise.all(
      [30, 20, 5, 25, 11].map((pct) =>
        makePlan({ type: 'REVSHARE', revSharePercent: pct, revShareScope: 'ALL_PURCHASES' }),
      ),
    );
    const a = await makeAffiliate({ partnerGroupId: group.id, country: 'DE' });
    const campaign = await prisma.campaign.create({
      data: { affiliateId: a.id, key: `yt-${run}`, name: 'YouTube' },
    });
    await assign(pCamp.id, { campaignId: campaign.id });
    await assign(pOld.id, { affiliateId: a.id, effectiveTo: day('2026-11-10') });
    await assign(pAff.id, { affiliateId: a.id }, '2026-11-10');
    await assign(pGroup.id, { partnerGroupId: group.id });
    await assign(pCountry.id, { country: 'DE' });

    const pct = async (eventId: string) => (await commissionsOf(eventId)).map((c) => c.rate);
    // campaign click → campaign plan
    expect(
      await pct(
        (await buy(await trader(a.id, '2026-11-11', { campaignId: campaign.id }), '2026-11-12', 10_000))
          .eventId,
      ),
    ).toEqual([30]);
    // a trader who came before the new affiliate plan keeps the old one (not "applies to existing")
    const early = await trader(a.id, '2026-11-05');
    expect(await pct((await buy(early, '2026-11-12', 10_000)).eventId)).toEqual([5]);
    // a new trader gets the new plan
    expect(await pct((await buy(await trader(a.id, '2026-11-11'), '2026-11-12', 10_000)).eventId)).toEqual([
      20,
    ]);

    // group and country defaults for an affiliate with no plan of their own
    const b = await makeAffiliate({ partnerGroupId: group.id });
    expect(await pct((await buy(await trader(b.id), '2026-11-12', 10_000)).eventId)).toEqual([25]);
    const c = await makeAffiliate({ country: 'DE' });
    expect(await pct((await buy(await trader(c.id), '2026-11-12', 10_000)).eventId)).toEqual([11]);
  });
});

describe('partner emails from events (COMM-1)', () => {
  const emails = (affiliateId: string) =>
    prisma.emailMessage.findMany({ where: { affiliateId }, orderBy: { createdAt: 'asc' } });

  it('queues a new-trader and a commission email once each, and a reversal email', async () => {
    const a = await makeAffiliate();
    const t = await trader(a.id, '2026-11-01');
    const order = uid('ord');
    const p = await buy(t, '2026-11-02', 20_000, { externalId: order, orderId: order });
    // The same purchase again: no second email
    await buy(t, '2026-11-02', 20_000, { externalId: order, orderId: order });
    const [c] = await commissionsOf(p.eventId);
    const sent = await emails(a.id);
    expect(sent.map((m) => m.kind)).toEqual(['new_trader', 'new_commission']);
    expect(sent[1]).toMatchObject({
      status: 'QUEUED',
      dedupeKey: `commission:${c.id}`,
      subject: 'You earned $30.00',
    });
    expect(sent[1].data).toMatchObject({ amountCents: 3000, saleCents: 20_000 });

    await refund(t, order, '2026-11-03');
    expect((await emails(a.id)).map((m) => m.kind)).toEqual([
      'new_trader',
      'new_commission',
      'commission_reversed',
    ]);
  });

  it('keeps emails the partner turned off as not sent, and sends none for old events', async () => {
    const a = await makeAffiliate({ notificationPrefs: { new_trader: false } });
    await trader(a.id, '2026-11-01');
    const [m] = await emails(a.id);
    expect(m).toMatchObject({ kind: 'new_trader', status: 'SKIPPED', error: 'Turned off by the partner' });

    // A history import: the event is weeks older than when it is processed
    const b = await makeAffiliate();
    const c = await click(b.id, day('2026-09-01'));
    await ingestEvent(
      prisma,
      ev({ type: 'SIGNUP', occurredAt: day('2026-09-01'), attribution: { clickId: c.id } }),
      ctx,
      { now: day('2026-11-01') },
    );
    expect(await emails(b.id)).toEqual([]);
  });
});

describe('refunds and chargebacks (COM-9)', () => {
  it('reduces an unpaid commission proportionally, then reverses it', async () => {
    const plan = await makePlan({
      type: 'HYBRID',
      cpaCents: 3_000,
      revSharePercent: 10,
      revShareScope: 'ALL_PURCHASES',
    });
    const a = await makeAffiliate();
    await assign(plan.id, { affiliateId: a.id });
    const t = await trader(a.id);
    const order = uid('ord');
    const p = await buy(t, '2026-11-03', 30_000, { externalId: order, orderId: order });

    await refund(t, order, '2026-11-04', 10_000);
    let [cpa, rev] = await commissionsOf(p.eventId);
    expect([cpa.reversedCents, rev.reversedCents]).toEqual([1_000, 1_000]);
    expect([cpa.status, rev.status]).toEqual(['PENDING', 'PENDING']);

    const again = await refund(t, order, '2026-11-05', 20_000, 'CHARGEBACK');
    [cpa, rev] = await commissionsOf(p.eventId);
    expect([cpa.reversedCents, rev.reversedCents]).toEqual([3_000, 3_000]);
    expect([cpa.status, rev.status]).toEqual(['REVERSED', 'REVERSED']);
    expect(cpa.reason).toBe('reversed: chargeback');
    const reversals = await prisma.commissionReversal.findMany({
      where: { commissionId: cpa.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(reversals.map((r) => r.amountCents)).toEqual([1_000, 2_000]);
    expect(reversals[1].eventId).toBe(again.eventId);
    expect(await prisma.ledgerEntry.count({ where: { affiliateId: a.id } })).toBe(0);
  });

  it('claws back a paid commission with a negative ledger entry', async () => {
    const plan = await makePlan({ type: 'CPA', cpaCents: 5_000 });
    const a = await makeAffiliate();
    await assign(plan.id, { affiliateId: a.id });
    const t = await trader(a.id);
    const order = uid('ord');
    const p = await buy(t, '2026-11-03', 20_000, { externalId: order, orderId: order });
    const [c] = await commissionsOf(p.eventId);
    // What the payment cycle (step 1.6) will do: credit the ledger, then pay
    await prisma.ledgerEntry.create({
      data: {
        affiliateId: a.id,
        type: 'COMMISSION',
        amountBaseCents: 5_000,
        commissionId: c.id,
        createdAt: day('2026-11-20'),
      },
    });
    await prisma.commission.update({
      where: { id: c.id },
      data: { status: 'PAID', paidAt: day('2026-11-20') },
    });

    await refund(t, order, '2026-11-25', 5_000); // a quarter
    const after = await prisma.commission.findUniqueOrThrow({ where: { id: c.id } });
    expect(after).toMatchObject({ status: 'PAID', reversedCents: 1_250 });
    const entries = await prisma.ledgerEntry.findMany({
      where: { affiliateId: a.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(entries.map((e) => [e.type, e.amountBaseCents])).toEqual([
      ['COMMISSION', 5_000],
      ['CLAWBACK', -1_250],
    ]);
    const [rev] = await prisma.commissionReversal.findMany({ where: { commissionId: c.id } });
    expect(rev.ledgerEntryId).toBe(entries[1].id);
  });

  it('applies a refund that came before the purchase was attributed', async () => {
    const a = await makeAffiliate();
    const t = { externalId: uid('tr') };
    const order = uid('ord');
    const p = await buy(t, '2026-11-03', 20_000, { externalId: order, orderId: order });
    expect(p.status).toBe('UNATTRIBUTED');
    expect((await refund(t, order, '2026-11-04', 10_000)).status).toBe('UNATTRIBUTED');
    // The signup with the click arrives late: the purchase and its refund are attached
    const c = await click(a.id, day('2026-11-01'));
    await ingest(
      ev({ type: 'SIGNUP', trader: t, occurredAt: day('2026-11-01'), attribution: { clickId: c.id } }),
    );
    const [com] = await commissionsOf(p.eventId);
    expect(com).toMatchObject({
      affiliateId: a.id,
      amountCents: 3_000,
      reversedCents: 1_500,
      status: 'PENDING',
    });
  });
});

describe('lifecycle (COM-7, COM-8, COM-12)', () => {
  it('moves commissions out of the hold, lets staff reject one, and is idempotent', async () => {
    const zero = await makePlan({ type: 'CPA', cpaCents: 1_000, holdDays: 0 });
    const a = await makeAffiliate();
    await assign(zero.id, { affiliateId: a.id });
    const [ready] = await commissionsOf((await buy(await trader(a.id), '2026-11-03', 9_900)).eventId);
    expect(ready.status).toBe('READY'); // no hold

    const b = await makeAffiliate();
    const [held] = await commissionsOf((await buy(await trader(b.id), '2026-11-03', 9_900)).eventId);
    expect(held.status).toBe('PENDING');
    expect(await matureCommissions(prisma, { now: day('2026-11-16') })).toBeGreaterThanOrEqual(0);
    expect((await prisma.commission.findUniqueOrThrow({ where: { id: held.id } })).status).toBe('PENDING');
    expect(await matureCommissions(prisma, { now: day('2026-11-18') })).toBeGreaterThanOrEqual(1);
    expect((await prisma.commission.findUniqueOrThrow({ where: { id: held.id } })).status).toBe('READY');

    expect(await rejectCommission(prisma, held.id, 'duplicate account', null)).toBe(true);
    expect(await prisma.commission.findUniqueOrThrow({ where: { id: held.id } })).toMatchObject({
      status: 'REJECTED',
      reason: 'duplicate account',
    });
    expect(await rejectCommission(prisma, held.id, 'again', null)).toBe(false);
  });

  it('writes off a negative balance at period end unless the plan carries it', async () => {
    const carry = await makePlan({ type: 'CPA', cpaCents: 1_000, carryNegative: true });
    const a = await makeAffiliate();
    const b = await makeAffiliate();
    await assign(carry.id, { affiliateId: b.id });
    for (const id of [a.id, b.id])
      await prisma.ledgerEntry.create({
        data: { affiliateId: id, type: 'CLAWBACK', amountBaseCents: -2_500 },
      });

    expect(await settleNegativeBalance(prisma, a.id)).toEqual({
      balanceCents: -2_500,
      writtenOffCents: 2_500,
      carryNegative: false,
    });
    expect(await settleNegativeBalance(prisma, a.id)).toMatchObject({ balanceCents: 0, writtenOffCents: 0 });
    expect(await settleNegativeBalance(prisma, b.id)).toEqual({
      balanceCents: -2_500,
      writtenOffCents: 0,
      carryNegative: true,
    });
  });
});

describe('staff reassign a trader (TRK-13) and enter events by hand (EVT-9)', () => {
  it('moves later purchases to the new partner and keeps what the first one earned', async () => {
    const plan = await makePlan({ type: 'REVSHARE', revSharePercent: 10, revShareScope: 'ALL_PURCHASES' });
    const [a, b] = await Promise.all([makeAffiliate(), makeAffiliate()]);
    await Promise.all([assign(plan.id, { affiliateId: a.id }), assign(plan.id, { affiliateId: b.id })]);
    const staff = await prisma.user.create({
      data: { email: `com.${run}.staff@fb.test`, name: 'Staff', role: 'ADMIN', status: 'ACTIVE' },
    });
    users.push(staff.id);
    const t = await trader(a.id);
    const before = await buy(t, '2026-11-03', 10_000);
    const row = await prisma.trader.findFirstOrThrow({
      where: { platform: source, externalId: t.externalId },
    });

    expect(
      await reassignTrader(prisma, {
        traderId: row.id,
        toAffiliateId: b.id,
        reason: '  ',
        staffId: staff.id,
      }),
    ).toEqual({ ok: false, error: 'Enter a reason' });
    expect(
      await reassignTrader(prisma, { traderId: row.id, toAffiliateId: a.id, reason: 'x', staffId: staff.id }),
    ).toMatchObject({ ok: false, error: 'The trader already has this partner' });
    const moved = await reassignTrader(prisma, {
      traderId: row.id,
      toAffiliateId: b.id,
      reason: 'Partner B brought them by phone',
      staffId: staff.id,
    });
    expect(moved).toEqual({ ok: true, fromAffiliateId: a.id });
    expect(await prisma.trader.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      affiliateId: b.id,
      attributionMethod: 'MANUAL',
    });
    expect(
      await prisma.traderAttribution.findFirst({ where: { traderId: row.id, method: 'MANUAL' } }),
    ).toMatchObject({ fromAffiliateId: a.id, toAffiliateId: b.id, changedById: staff.id });

    const after = await buy(t, '2026-11-05', 20_000);
    expect((await commissionsOf(before.eventId))[0]).toMatchObject({ affiliateId: a.id, amountCents: 1_000 });
    expect((await commissionsOf(after.eventId))[0]).toMatchObject({ affiliateId: b.id, amountCents: 2_000 });

    // A refund of the first purchase entered by hand reverses partner A's commission, not B's
    const order = (await prisma.platformEvent.findUniqueOrThrow({ where: { id: before.eventId } }))
      .externalId;
    const manual = await ingestEvent(
      prisma,
      {
        type: 'REFUND',
        externalId: `manual-${uid('rf')}`,
        orderId: order,
        occurredAt: day('2026-11-06'),
        trader: t,
        amountCents: 10_000,
        currency: 'USD',
        raw: { note: 'missed by the platform' },
      },
      { brandId: DEFAULT_BRAND_ID, source: 'manual', connectorId: null, traderPlatform: source },
      { now: day('2026-11-06') },
    );
    manualEvents.push(manual.eventId);
    expect(manual.status).toBe('PROCESSED');
    const [first] = await commissionsOf(before.eventId);
    expect(first.reversedCents).toBe(1_000);
    expect((await commissionsOf(after.eventId))[0].reversedCents).toBe(0);
  });

  it('only gives traders to an active partner', async () => {
    const [a, held] = await Promise.all([makeAffiliate(), makeAffiliate()]);
    await prisma.user.update({ where: { id: held.userId }, data: { status: 'SUSPENDED' } });
    await prisma.affiliate.updateMany({ where: { userId: held.userId }, data: { status: 'SUSPENDED' } });
    const t = await trader(a.id);
    const row = await prisma.trader.findFirstOrThrow({
      where: { platform: source, externalId: t.externalId },
    });
    expect(
      await reassignTrader(prisma, {
        traderId: row.id,
        toAffiliateId: held.id,
        reason: 'x',
        staffId: a.userId,
      }),
    ).toMatchObject({ ok: false, error: 'Only an active partner can be given traders' });
    expect(
      await reassignTrader(prisma, { traderId: 'nope', toAffiliateId: a.id, reason: 'x', staffId: a.userId }),
    ).toMatchObject({ ok: false, error: 'Trader not found' });
  });
});
