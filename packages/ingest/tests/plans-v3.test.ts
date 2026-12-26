/**
 * Plan engine v3 (step 2.3) through the event pipeline, against the real database: tier
 * settlement at period close (COM-10), boosts and bounties (BEY-13), and recalculation from a
 * date (MTR-7), down to the ledger. Edge cases at the period boundaries; settlement and
 * recalculation are idempotent.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import {
  applyEvent,
  applyRecalculation,
  approvePayment,
  closeCycle,
  markCompliant,
  matureCommissions,
  previewRecalculation,
  rejectCommission,
  settleTierPeriods,
  simulate,
} from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, describe, expect, it } from 'vitest';
import { type IngestContext, ingestEvent } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `v3_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
const cycles: string[] = [];
const promotions: string[] = [];
const runs: string[] = [];
const day = (d: string) => new Date(`${d}T12:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

async function partnerOn(plan: Omit<Prisma.CommissionPlanUncheckedCreateInput, 'name'>) {
  const user = await prisma.user.create({
    data: { email: `v3.${run}.${++n}@fb.test`, name: 'Plan v3 test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `V3${randomBytes(4).toString('hex').toUpperCase()}`,
    },
  });
  await markCompliant(prisma, a.id);
  affiliates.push(a.id);
  const p = await prisma.commissionPlan.create({ data: { name: uid('plan'), holdDays: 7, ...plan } });
  plans.push(p.id);
  await prisma.planAssignment.create({
    data: { planId: p.id, affiliateId: a.id, effectiveFrom: day('2026-01-01') },
  });
  const method = await prisma.payoutMethodSetting.findUniqueOrThrow({
    where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'usdt_trc20' } },
  });
  await prisma.affiliatePayoutAccount.create({
    data: {
      verifiedAt: new Date(), // confirmed by email (FIN-4b)
      affiliateId: a.id,
      methodId: method.id,
      detailsEncrypted: 'test-not-encrypted',
      preview: `usdt · TR…${run.slice(0, 4)}`,
      isDefault: true,
    },
  });
  return { affiliate: a, plan: p };
}

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type' | 'occurredAt' | 'trader'>) =>
  ingestEvent(prisma, { externalId: uid('ev'), raw: {}, ...e }, ctx, {
    now: new Date(e.occurredAt.getTime() + 3_600_000),
  });

async function traderOf(referralCode: string) {
  const t = { externalId: uid('tr'), country: 'GB' };
  const r = await ingest({
    type: 'SIGNUP',
    occurredAt: day('2026-09-01'),
    trader: t,
    attribution: { referralCode },
  });
  expect(r.status).toBe('PROCESSED');
  return t;
}

/** A first purchase by a new trader, at an exact moment */
async function sale(referralCode: string, at: Date | string, amountCents = 10_000) {
  const t = await traderOf(referralCode);
  const order = uid('ord');
  const r = await ingest({
    type: 'PURCHASE',
    occurredAt: typeof at === 'string' ? day(at) : at,
    trader: t,
    amountCents,
    currency: 'USD',
    externalId: order,
    orderId: order,
  });
  expect(r.status).toBe('PROCESSED');
  return { trader: t, order, eventId: r.eventId as string };
}

const refund = (s: { trader: { externalId: string }; order: string }, at: string, amountCents: number) =>
  ingest({
    type: 'REFUND',
    occurredAt: day(at),
    trader: s.trader,
    amountCents,
    currency: 'USD',
    orderId: s.order,
  });

const commissionsOf = (eventId: string) =>
  prisma.commission.findMany({ where: { eventId }, orderBy: [{ kind: 'asc' }, { revision: 'asc' }] });
const tierRows = (affiliateId: string) =>
  prisma.commission.findMany({
    where: { affiliateId, kind: 'TIER_ADJUSTMENT' },
    orderBy: { createdAt: 'asc' },
  });

async function payOut(affiliateId: string, cutoff: string) {
  await matureCommissions(prisma, { now: day(cutoff) });
  const c = await closeCycle(prisma, {
    brandId: DEFAULT_BRAND_ID,
    frequency: 'ADHOC',
    label: uid('cycle'),
    cutoff: day(cutoff),
    affiliateIds: [affiliateId],
    now: day(cutoff),
  });
  cycles.push(c.cycleId);
  const payment = await prisma.payment.findUniqueOrThrow({
    where: { cycleId_affiliateId: { cycleId: c.cycleId, affiliateId } },
  });
  await approvePayment(prisma, payment.id, { now: day(cutoff) });
  return payment;
}

const ledger = (affiliateId: string) =>
  prisma.ledgerEntry.findMany({
    where: { affiliateId },
    orderBy: [{ createdAt: 'asc' }, { amountBaseCents: 'desc' }],
  });

async function promotion(data: Omit<Prisma.PromotionUncheckedCreateInput, 'name'>) {
  const p = await prisma.promotion.create({ data: { name: uid('promo'), ...data } });
  promotions.push(p.id);
  return p;
}

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions cascade
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.promotion.deleteMany({ where: { id: { in: promotions } } });
  await prisma.recalculationRun.deleteMany({ where: { id: { in: runs } } });
  // Invoices and payment parts belong to payments (P2 step 2.7)
  await prisma.invoice.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentPart.deleteMany({ where: { payment: { affiliateId: { in: affiliates } } } });
  await prisma.payment.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentCycle.deleteMany({ where: { id: { in: cycles } } });
  await prisma.tradingAccount.deleteMany({ where: { platform: source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.affiliatePayoutAccount.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('tier settlement at period close (COM-10)', () => {
  it('pays the retroactive tier on the whole month, once, and corrects it for late events and refunds', async () => {
    const { affiliate: a, plan } = await partnerOn({
      type: 'REVSHARE',
      revSharePercent: '15',
      revShareScope: 'ALL_PURCHASES',
      tiers: {
        kpi: 'firstPurchases',
        period: 'MONTH',
        mode: 'RETROACTIVE',
        levels: [{ from: 2, revSharePercent: '20' }],
      },
    });
    // The boundaries: the last instant of October and the first of December are not November
    await sale(a.referralCode, new Date('2026-10-31T23:59:59.999Z'));
    await sale(a.referralCode, new Date('2026-12-01T00:00:00.000Z'));
    const first = await sale(a.referralCode, new Date('2026-11-01T00:00:00.000Z'));
    expect((await commissionsOf(first.eventId)).map((c) => c.amountCents)).toEqual([1_500]); // the plan's rate

    // Not settled before the month is over
    const early = await settleTierPeriods(prisma, { planId: plan.id, now: new Date('2026-11-30T23:00:00Z') });
    expect(early.filter((s) => s.period === '2026-11')).toEqual([]);

    // One first purchase in November: below the tier, nothing to pay
    const now = new Date('2026-12-02T00:00:00Z');
    expect(await settleTierPeriods(prisma, { planId: plan.id, now, periodKey: '2026-11' })).toEqual([
      expect.objectContaining({
        period: '2026-11',
        level: -1,
        value: 1,
        adjustmentCents: 0,
        commissionId: null,
      }),
    ]);

    const second = await sale(a.referralCode, '2026-11-30');
    const [s1] = await settleTierPeriods(prisma, { planId: plan.id, now, periodKey: '2026-11' });
    expect(s1).toMatchObject({ level: 0, value: 2, adjustmentCents: 1_000 }); // 2 × (2,000 − 1,500)
    let rows = await tierRows(a.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      amountCents: 1_000,
      period: '2026-11',
      planId: plan.id,
      eventId: null,
      earnedAt: new Date('2026-11-30T23:59:59.999Z'),
      maturesAt: new Date('2026-12-08T00:00:00.000Z'),
      status: 'PENDING',
    });
    expect(rows[0]?.calc).toMatchObject({ mode: 'RETROACTIVE', kpi: 'firstPurchases', value: 2, level: 1 });

    // Idempotent: settling again writes nothing
    expect((await settleTierPeriods(prisma, { planId: plan.id, now }))[0]?.adjustmentCents ?? 0).toBe(0);
    expect(await tierRows(a.id)).toHaveLength(1);

    // Paid out with the rest of the month
    await payOut(a.id, '2026-12-08');
    expect((await ledger(a.id)).map((e) => [e.type, e.amountBaseCents])).toContainEqual([
      'COMMISSION',
      1_000,
    ]);

    // A late event in November: only the difference
    await sale(a.referralCode, '2026-11-15');
    expect(
      (await settleTierPeriods(prisma, { planId: plan.id, now, periodKey: '2026-11' }))[0],
    ).toMatchObject({
      value: 3,
      adjustmentCents: 500,
    });

    // A full refund: that sale's commission is gone, so is its tier part (the KPI still counts it)
    await refund(second, '2026-12-03', 10_000);
    expect((await settleTierPeriods(prisma, { planId: plan.id, now: day('2026-12-04') }))[0]).toMatchObject({
      adjustmentCents: -500,
    });
    rows = await tierRows(a.id);
    expect(rows.map((r) => r.amountCents)).toEqual([1_000, 500, -500]);
  });

  it('pays marginal CPA tiers from the threshold up, and leaves a period staff rejected alone', async () => {
    const { affiliate: a, plan } = await partnerOn({
      type: 'CPA',
      cpaCents: 5_000,
      tiers: {
        kpi: 'firstPurchases',
        period: 'QUARTER',
        mode: 'MARGINAL',
        levels: [{ from: 2, cpaCents: 7_000 }],
      },
    });
    for (const at of ['2026-10-02', '2026-11-02', '2026-12-02', '2026-12-31']) await sale(a.referralCode, at);
    const now = new Date('2027-01-02T00:00:00Z');
    const [s] = await settleTierPeriods(prisma, { planId: plan.id, now });
    // The 3rd and 4th first purchases of the quarter: 2 × 2,000
    expect(s).toMatchObject({ period: '2026-Q4', level: 0, value: 4, adjustmentCents: 4_000 });

    const [row] = await tierRows(a.id);
    expect(await rejectCommission(prisma, row?.id as string, 'not this quarter', null)).toBe(true);
    await sale(a.referralCode, '2026-12-30');
    expect((await settleTierPeriods(prisma, { planId: plan.id, now }))[0]).toMatchObject({
      adjustmentCents: 0,
      skipped: 'staff rejected a tier adjustment for this period',
    });
    expect(await tierRows(a.id)).toHaveLength(1);
  });
});

describe('boosts and bounties (BEY-13)', () => {
  it('adds a boost inside its window only, once, and reverses it with the sale', async () => {
    const { affiliate: a } = await partnerOn({
      type: 'REVSHARE',
      revSharePercent: '15',
      revShareScope: 'ALL_PURCHASES',
    });
    const boost = await promotion({
      kind: 'BOOST',
      startsAt: day('2026-11-06'),
      endsAt: day('2026-11-08'),
      revSharePercent: '5',
      affiliateIds: [a.id],
    });
    const before = await sale(a.referralCode, new Date(day('2026-11-06').getTime() - 1));
    const inside = await sale(a.referralCode, day('2026-11-06'));
    const after = await sale(a.referralCode, day('2026-11-08')); // the end is not in the window
    expect((await commissionsOf(before.eventId)).map((c) => c.kind)).toEqual(['REVSHARE']);
    expect((await commissionsOf(after.eventId)).map((c) => c.kind)).toEqual(['REVSHARE']);
    const rows = await commissionsOf(inside.eventId);
    expect(rows.map((c) => [c.kind, c.amountCents])).toEqual([
      ['REVSHARE', 1_500],
      ['BOOST', 500],
    ]);
    expect(rows[1]).toMatchObject({ promotionId: boost.id, planId: expect.any(String) });

    // Processing again changes nothing
    await prisma.$transaction((tx) => applyEvent(tx, inside.eventId));
    expect(await commissionsOf(inside.eventId)).toHaveLength(2);

    await refund(inside, '2026-11-09', 5_000);
    expect((await commissionsOf(inside.eventId)).map((c) => c.reversedCents)).toEqual([750, 250]);

    // Another partner's sale is not boosted
    const other = await partnerOn({
      type: 'REVSHARE',
      revSharePercent: '15',
      revShareScope: 'ALL_PURCHASES',
    });
    const theirs = await sale(other.affiliate.referralCode, day('2026-11-07'));
    expect((await commissionsOf(theirs.eventId)).map((c) => c.kind)).toEqual(['REVSHARE']);
  });

  it('pays a bounty once, on the event that reaches the target', async () => {
    const { affiliate: a } = await partnerOn({ type: 'CPA', cpaCents: 5_000 });
    const bounty = await promotion({
      kind: 'BOUNTY',
      startsAt: day('2026-11-10'),
      endsAt: day('2026-11-20'),
      kpi: 'firstPurchases',
      target: 2,
      amountCents: 50_000,
      affiliateIds: [a.id],
    });
    await sale(a.referralCode, '2026-11-09'); // before the window: does not count
    await sale(a.referralCode, '2026-11-11');
    expect(await prisma.promotionAward.count({ where: { promotionId: bounty.id } })).toBe(0);
    const reached = await sale(a.referralCode, '2026-11-12');
    await sale(a.referralCode, '2026-11-13');
    await prisma.$transaction((tx) => applyEvent(tx, reached.eventId));

    const awards = await prisma.promotionAward.findMany({ where: { promotionId: bounty.id } });
    expect(awards).toHaveLength(1);
    const c = await prisma.commission.findUniqueOrThrow({ where: { id: awards[0]?.commissionId as string } });
    expect(c).toMatchObject({
      kind: 'BOUNTY',
      amountCents: 50_000,
      eventId: null,
      earnedAt: day('2026-11-12'),
      affiliateId: a.id,
    });
    expect(c.calc).toMatchObject({
      kpi: 'firstPurchases',
      target: 2,
      value: 2,
      reachedWith: reached.eventId,
    });
  });
});

describe('the simulator (COM-15)', () => {
  it('shows what a sample sale earns, with a running boost and the tier so far', async () => {
    const { affiliate: a, plan } = await partnerOn({
      type: 'HYBRID',
      cpaCents: 5_000,
      revSharePercent: '15',
      revShareScope: 'ALL_PURCHASES',
      tiers: {
        kpi: 'firstPurchases',
        period: 'MONTH',
        mode: 'RETROACTIVE',
        levels: [{ from: 1, revSharePercent: '25' }],
      },
    });
    await promotion({
      kind: 'BOOST',
      startsAt: day('2026-11-01'),
      endsAt: day('2026-11-30'),
      cpaCents: 1_000,
      affiliateIds: [a.id],
    });
    await sale(a.referralCode, '2026-11-02');
    const before = await prisma.commission.count({ where: { affiliateId: a.id } });
    const r = await simulate(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId: a.id,
      type: 'PURCHASE',
      amountCents: 20_000,
      isFirstPurchase: true,
      at: day('2026-11-05'),
    });
    expect(r.chain).toHaveLength(1);
    const [level] = r.chain;
    expect(level?.plan?.id).toBe(plan.id);
    expect(level?.lines.map((l) => [l.kind, l.amountCents, l.atTierCents])).toEqual([
      ['CPA', 5_000, 5_000],
      ['REVSHARE', 3_000, 5_000],
      ['BOOST', 1_000, undefined],
    ]);
    expect(level?.totalCents).toBe(11_000);
    expect(level?.tier).toMatchObject({ level: 0, value: 1, period: { key: '2026-11' }, next: null });
    // Nothing written
    expect(await prisma.commission.count({ where: { affiliateId: a.id } })).toBe(before);
  });
});

describe('recalculation from a date (MTR-7)', () => {
  it('previews, applies once, refuses a stale preview, and reverses corrections with refunds', async () => {
    const { affiliate: a, plan } = await partnerOn({ type: 'CPA', cpaCents: 5_000 });
    const scope = { brandId: DEFAULT_BRAND_ID, fromDate: day('2026-11-01'), affiliateId: a.id };
    const one = await sale(a.referralCode, '2026-10-30'); // before the date: left alone
    const two = await sale(a.referralCode, '2026-11-03');
    const three = await sale(a.referralCode, '2026-11-04');
    await payOut(a.id, '2026-11-20');

    // Nothing to change yet
    const nothing = await previewRecalculation(prisma, scope, null);
    runs.push(nothing.id);
    expect(nothing.result).toMatchObject({ events: 2, changes: [], deltaCents: 0 });

    // Staff raise the CPA; the preview shows each sale since the date
    await prisma.commissionPlan.update({
      where: { id: plan.id },
      data: { cpaCents: 8_000, version: { increment: 1 } },
    });
    const up = await previewRecalculation(prisma, scope, null);
    runs.push(up.id);
    expect(
      up.result.changes.map((c) => [c.eventId, c.kind, c.currentCents, c.targetCents, c.deltaCents]),
    ).toEqual([
      [two.eventId, 'CPA', 5_000, 8_000, 3_000],
      [three.eventId, 'CPA', 5_000, 8_000, 3_000],
    ]);
    const stored = await prisma.recalculationRun.findUniqueOrThrow({ where: { id: up.id } });
    expect(stored).toMatchObject({ status: 'PREVIEW', events: 2, changes: 2, deltaCents: 6_000 });
    expect(await prisma.commission.count({ where: { recalculationId: up.id } })).toBe(0);

    const applied = await applyRecalculation(prisma, up.id, null, { now: day('2026-11-21') });
    expect(applied).toMatchObject({ alreadyApplied: false, written: 2, deltaCents: 6_000 });
    expect(
      (await commissionsOf(two.eventId)).map((c) => [c.revision, c.amountCents, c.recalculationId]),
    ).toEqual([
      [0, 5_000, null],
      [1, 3_000, up.id],
    ]);
    expect((await commissionsOf(one.eventId)).map((c) => c.amountCents)).toEqual([5_000]);
    // Applying again returns the first result; a new preview finds nothing
    expect(await applyRecalculation(prisma, up.id, null)).toMatchObject({ alreadyApplied: true, written: 2 });
    const again = await previewRecalculation(prisma, scope, null);
    runs.push(again.id);
    expect(again.result.changes).toEqual([]);

    // A preview that is out of date is refused
    await prisma.commissionPlan.update({
      where: { id: plan.id },
      data: { cpaCents: 5_000, version: { increment: 1 } },
    });
    const down = await previewRecalculation(prisma, scope, null);
    runs.push(down.id);
    expect(down.result.deltaCents).toBe(-6_000);
    // (a new sale at today's rate changes none of the corrections, so it does not make it stale)
    await sale(a.referralCode, '2026-11-05');
    await prisma.commissionPlan.update({
      where: { id: plan.id },
      data: { cpaCents: 4_000, version: { increment: 1 } },
    });
    await expect(applyRecalculation(prisma, down.id, null)).rejects.toMatchObject({ code: 'changed' });
    expect(await prisma.commission.count({ where: { recalculationId: down.id } })).toBe(0);
    await prisma.commissionPlan.update({
      where: { id: plan.id },
      data: { cpaCents: 5_000, version: { increment: 1 } },
    });

    // Previewed again, it takes the raise back as negative corrections
    const fresh = await previewRecalculation(prisma, scope, null);
    runs.push(fresh.id);
    expect(fresh.result.changes.map((c) => c.deltaCents)).toEqual([-3_000, -3_000]);
    await applyRecalculation(prisma, fresh.id, null, { now: day('2026-11-21') });
    expect((await commissionsOf(two.eventId)).map((c) => [c.revision, c.amountCents])).toEqual([
      [0, 5_000],
      [1, 3_000],
      [2, -3_000],
    ]);

    // A refund takes back each revision in proportion: half of each
    await refund(two, '2026-11-22', 5_000);
    expect((await commissionsOf(two.eventId)).map((c) => c.reversedCents)).toEqual([2_500, 1_500, -1_500]);

    // Paid out with a new sale: the correction down goes to the ledger as an adjustment
    await sale(a.referralCode, '2026-11-23', 10_000);
    await payOut(a.id, '2026-12-10');
    const adjustments = (await ledger(a.id)).filter((e) => e.type === 'ADJUSTMENT' && e.paymentId);
    expect(adjustments.map((e) => [e.amountBaseCents, e.note])).toEqual(
      expect.arrayContaining([
        [-1_500, 'Recalculation: commission corrected down'],
        [-3_000, 'Recalculation: commission corrected down'],
      ]),
    );
  });
});
