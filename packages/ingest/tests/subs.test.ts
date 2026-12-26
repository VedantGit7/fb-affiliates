/**
 * Sub-affiliates (step 2.4) against the real database: the partner tree (MT-1, MT-3) and the
 * masters' overrides (MT-2) through the event pipeline, hold, refunds, rejection, approval,
 * payment and recalculation, down to the ledger. "Done when an override follows its sub's
 * commission through hold, reversal, approval and payment."
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import {
  applyRecalculation,
  approvePayment,
  chainOf,
  closeCycle,
  markCompliant,
  markPaid,
  matureCommissions,
  previewRecalculation,
  rejectCommission,
  rejectPayment,
  setMaster,
  simulate,
  subtreeOf,
  TreeError,
} from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, describe, expect, it } from 'vitest';
import { type IngestContext, ingestEvent } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `subs_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
const cycles: string[] = [];
const runs: string[] = [];
const day = (d: string) => new Date(`${d}T12:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

async function partnerOn(plan: Omit<Prisma.CommissionPlanUncheckedCreateInput, 'name'>) {
  const user = await prisma.user.create({
    data: { email: `subs.${run}.${++n}@fb.test`, name: `Sub test ${n}`, role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `SB${randomBytes(4).toString('hex').toUpperCase()}`,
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
  return { affiliate: a, plan: p, userId: user.id };
}

const under = (affiliateId: string, masterId: string | null) =>
  prisma.$transaction((tx) => setMaster(tx, { affiliateId, masterId, reason: 'test' }));

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type' | 'occurredAt' | 'trader'>) =>
  ingestEvent(prisma, { externalId: uid('ev'), raw: {}, ...e }, ctx, {
    now: new Date(e.occurredAt.getTime() + 3_600_000),
  });

async function sale(referralCode: string, at: string, amountCents = 10_000) {
  const trader = { externalId: uid('tr'), country: 'GB' };
  const signup = await ingest({ type: 'SIGNUP', occurredAt: day(at), trader, attribution: { referralCode } });
  expect(signup.status).toBe('PROCESSED');
  const order = uid('ord');
  const r = await ingest({
    type: 'PURCHASE',
    occurredAt: new Date(day(at).getTime() + 60_000),
    trader,
    amountCents,
    currency: 'USD',
    externalId: order,
    orderId: order,
  });
  expect(r.status).toBe('PROCESSED');
  return { trader, order, eventId: r.eventId as string };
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

const onEvent = (eventId: string) =>
  prisma.commission.findMany({ where: { eventId }, orderBy: [{ tierLevel: 'asc' }, { revision: 'asc' }] });

async function cycleFor(affiliateId: string, cutoff: string) {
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
  return prisma.payment.findUnique({ where: { cycleId_affiliateId: { cycleId: c.cycleId, affiliateId } } });
}

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions cascade
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.recalculationRun.deleteMany({ where: { id: { in: runs } } });
  // Invoices and payment parts belong to payments (P2 step 2.7)
  await prisma.invoice.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentPart.deleteMany({ where: { payment: { affiliateId: { in: affiliates } } } });
  await prisma.payment.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentCycle.deleteMany({ where: { id: { in: cycles } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.affiliatePayoutAccount.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('the partner tree (MT-1, MT-3)', () => {
  it('keeps every ancestor at any depth, moves whole subtrees and refuses loops', async () => {
    const [a, b, c, d] = await Promise.all(
      [0, 1, 2, 3].map(() => partnerOn({ type: 'CPA', cpaCents: 1_000 })),
    ).then((r) => r.map((x) => x.affiliate));
    await under(b.id, a.id);
    await under(c.id, b.id);
    await under(d.id, c.id);
    expect((await chainOf(prisma, d.id)).map((m) => [m.id, m.depth])).toEqual([
      [c.id, 1],
      [b.id, 2],
      [a.id, 3],
    ]);
    expect((await subtreeOf(prisma, a.id)).map((s) => [s.id, s.depth])).toEqual(
      [
        [b.id, 1],
        [c.id, 2],
        [d.id, 3],
      ].sort((x, y) => (x[1] as number) - (y[1] as number)),
    );
    // A loop, oneself, or nothing to change
    await expect(under(a.id, d.id)).rejects.toMatchObject({ code: 'cycle' });
    await expect(under(b.id, b.id)).rejects.toBeInstanceOf(TreeError);
    expect(await under(b.id, a.id)).toBe(false);

    // C (with D below) moves to the top, then under A: D comes along
    await under(c.id, null);
    expect((await chainOf(prisma, d.id)).map((m) => m.id)).toEqual([c.id]);
    expect((await subtreeOf(prisma, a.id)).map((s) => s.id)).toEqual([b.id]);
    await under(c.id, a.id);
    expect((await chainOf(prisma, d.id)).map((m) => [m.id, m.depth])).toEqual([
      [c.id, 1],
      [a.id, 2],
    ]);
    expect(await prisma.affiliateMasterChange.count({ where: { affiliateId: c.id } })).toBe(3);

    // Deleting a partner in the middle moves their subs to the top
    await prisma.user.delete({
      where: { id: (await prisma.affiliate.findUniqueOrThrow({ where: { id: c.id } })).userId },
    });
    expect(await chainOf(prisma, d.id)).toEqual([]);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: d.id } })).masterId).toBeNull();
    expect((await subtreeOf(prisma, a.id)).map((s) => s.id)).toEqual([b.id]);
  });
});

describe('master overrides (MT-2) follow the sub’s commission', () => {
  it('through hold, refunds, approval, payment, clawback, rejection and recalculation', async () => {
    // A ← B ← C: C earns 20% RevShare; B's plan pays 20% on level 1; A's 10% / 5%
    const A = await partnerOn({
      type: 'CPA',
      cpaCents: 1_000,
      overrides: { basis: 'COMMISSION', levels: ['10', '5'] },
    });
    const B = await partnerOn({
      type: 'REVSHARE',
      revSharePercent: '15',
      revShareScope: 'ALL_PURCHASES',
      overrides: { basis: 'COMMISSION', levels: ['20'] },
    });
    const C = await partnerOn({ type: 'REVSHARE', revSharePercent: '20', revShareScope: 'ALL_PURCHASES' });
    await under(B.affiliate.id, A.affiliate.id);
    await under(C.affiliate.id, B.affiliate.id);

    const s1 = await sale(C.affiliate.referralCode, '2026-10-05', 600_000);
    let rows = await onEvent(s1.eventId);
    expect(rows.map((r) => [r.affiliateId, r.tierLevel, r.kind, r.amountCents, r.status])).toEqual([
      [C.affiliate.id, 0, 'REVSHARE', 120_000, 'PENDING'],
      [B.affiliate.id, 1, 'REVSHARE', 24_000, 'PENDING'],
      [A.affiliate.id, 2, 'REVSHARE', 6_000, 'PENDING'],
    ]);
    const [own, ovB, ovA] = rows as [(typeof rows)[0], (typeof rows)[0], (typeof rows)[0]];
    expect(ovB).toMatchObject({
      sourceCommissionId: own.id,
      sourceAffiliateId: C.affiliate.id,
      planId: B.plan.id,
    });
    expect(ovB.maturesAt).toEqual(own.maturesAt);
    expect(ovB.calc).toMatchObject({
      override: true,
      level: 1,
      percent: '20',
      sub: C.affiliate.referralCode,
    });

    // Processing again changes nothing
    const again = await ingestEvent(
      prisma,
      { externalId: s1.order, type: 'PURCHASE', occurredAt: own.createdAt, trader: s1.trader, raw: {} },
      ctx,
    );
    expect(again.duplicate).toBe(true);
    expect(await onEvent(s1.eventId)).toHaveLength(3);

    // Half refunded while held: every level loses half
    await refund(s1, '2026-10-06', 300_000);
    rows = await onEvent(s1.eventId);
    expect(rows.map((r) => r.reversedCents)).toEqual([60_000, 12_000, 3_000]);

    // The hold is over: C's commission is ready; the overrides wait for it to be approved
    await matureCommissions(prisma, { now: day('2026-10-20') });
    rows = await onEvent(s1.eventId);
    expect(rows.map((r) => r.status)).toEqual(['READY', 'PENDING', 'PENDING']);
    expect(await cycleFor(B.affiliate.id, '2026-10-20')).toBeNull();

    // C's payment is approved: the overrides are ready for the masters' next payments
    const pc = await cycleFor(C.affiliate.id, '2026-10-20');
    expect(pc).not.toBeNull();
    await approvePayment(prisma, (pc as { id: string }).id, { now: day('2026-10-20') });
    await matureCommissions(prisma, { now: day('2026-10-21') });
    rows = await onEvent(s1.eventId);
    expect(rows.map((r) => r.status)).toEqual(['APPROVED', 'READY', 'READY']);

    const pb = await cycleFor(B.affiliate.id, '2026-10-21');
    expect(pb?.commissionCents).toBe(12_000);
    await approvePayment(prisma, (pb as { id: string }).id, { now: day('2026-10-21') });
    await markPaid(prisma, (pb as { id: string }).id, { reference: 'TX-B', now: day('2026-10-22') });
    const credit = await prisma.ledgerEntry.findFirstOrThrow({ where: { commissionId: ovB.id } });
    expect(credit).toMatchObject({
      type: 'COMMISSION',
      amountBaseCents: 12_000,
      note: `Sub-affiliate override: ${C.affiliate.referralCode}, level 1`,
    });

    // The rest is refunded after B was paid: B's override is clawed back, A's (unpaid) reversed
    await refund(s1, '2026-10-25', 300_000);
    rows = await onEvent(s1.eventId);
    expect(rows.map((r) => [r.reversedCents, r.status])).toEqual([
      [120_000, 'REVERSED'],
      [24_000, 'PAID'],
      [6_000, 'REVERSED'],
    ]);
    const clawback = await prisma.ledgerEntry.findFirstOrThrow({
      where: { commissionId: ovB.id, type: 'CLAWBACK' },
    });
    expect(clawback.amountBaseCents).toBe(-12_000);

    // A rejected sub commission takes its overrides with it, before or in a payment
    const s2 = await sale(C.affiliate.referralCode, '2026-10-26');
    const own2 = (await onEvent(s2.eventId))[0] as { id: string };
    expect(await rejectCommission(prisma, own2.id, 'fraud', null)).toBe(true);
    expect((await onEvent(s2.eventId)).map((r) => r.status)).toEqual(['REJECTED', 'REJECTED', 'REJECTED']);

    const s3 = await sale(C.affiliate.referralCode, '2026-10-27');
    const pc3 = await cycleFor(C.affiliate.id, '2026-11-10');
    await rejectPayment(prisma, (pc3 as { id: string }).id, 'not this one');
    expect((await onEvent(s3.eventId)).map((r) => r.status)).toEqual(['REJECTED', 'REJECTED', 'REJECTED']);

    // Recalculation: C's rate goes up; the masters' overrides follow the correction
    const s4 = await sale(C.affiliate.referralCode, '2026-11-03');
    await prisma.commissionPlan.update({
      where: { id: C.plan.id },
      data: { revSharePercent: '25', version: 2 },
    });
    const preview = await previewRecalculation(
      prisma,
      { brandId: DEFAULT_BRAND_ID, fromDate: day('2026-11-01'), affiliateId: C.affiliate.id },
      null,
    );
    runs.push(preview.id);
    expect(preview.result.changes).toHaveLength(1);
    await applyRecalculation(prisma, preview.id, null, { now: day('2026-11-04') });
    expect((await applyRecalculation(prisma, preview.id, null)).alreadyApplied).toBe(true);
    rows = await onEvent(s4.eventId);
    expect(rows.map((r) => [r.tierLevel, r.revision, r.amountCents])).toEqual([
      [0, 0, 2_000],
      [0, 1, 500],
      [1, 0, 400],
      [1, 1, 100],
      [2, 0, 100],
      [2, 1, 25],
    ]);
  });

  it('pays deeper levels and the net-revenue basis, and skips masters who are not active', async () => {
    // D ← A ← B ← C. D's plan: nothing on level 1, then 1% of net revenue on every deeper level
    const D = await partnerOn({
      type: 'CPA',
      cpaCents: 1_000,
      overrides: { basis: 'NET_REVENUE', levels: [null], deeper: '1' },
    });
    const A = await partnerOn({ type: 'CPA', cpaCents: 1_000, overrides: { levels: ['10', '5'] } });
    const B = await partnerOn({
      type: 'HYBRID',
      cpaCents: 3_000,
      revSharePercent: '10',
      revShareScope: 'ALL_PURCHASES',
    });
    const C = await partnerOn({
      type: 'HYBRID',
      cpaCents: 2_000,
      revSharePercent: '10',
      revShareScope: 'ALL_PURCHASES',
    });
    await under(A.affiliate.id, D.affiliate.id);
    await under(B.affiliate.id, A.affiliate.id);
    await under(C.affiliate.id, B.affiliate.id);

    // C earns CPA 20.00 and RevShare 10.00: A (level 2) 5% of each; D (level 3) 1% of the sale, once
    const s = await sale(C.affiliate.referralCode, '2026-11-05', 20_000);
    const rows = await onEvent(s.eventId);
    expect(
      rows.map((r) => [
        r.affiliateId === D.affiliate.id ? 'D' : r.affiliateId === A.affiliate.id ? 'A' : 'C',
        r.tierLevel,
        r.kind,
        r.amountCents,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['C', 0, 'CPA', 2_000],
        ['C', 0, 'REVSHARE', 2_000],
        ['A', 2, 'CPA', 100],
        ['A', 2, 'REVSHARE', 100],
        ['D', 3, 'REVSHARE', 200],
      ]),
    );
    expect(rows).toHaveLength(5);

    // The simulator shows the same chain, and warns when the overrides come to more than C's own
    const sim = await simulate(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId: C.affiliate.id,
      type: 'PURCHASE',
      amountCents: 20_000,
      isFirstPurchase: true,
      at: day('2026-11-06'),
    });
    expect(sim.chain.map((l) => [l.level, l.totalCents])).toEqual([
      [0, 4_000],
      [1, 0],
      [2, 200],
      [3, 200],
    ]);
    expect(sim.chain[1]?.skipped[0]?.reason).toBe('the plan pays no sub-affiliate overrides');
    expect(sim).toMatchObject({ totalCents: 4_400, overridesCents: 400, warning: null });
    await prisma.commissionPlan.update({
      where: { id: A.plan.id },
      data: { overrides: { levels: ['10', '99'] }, version: 2 },
    });
    const greedy = await simulate(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId: C.affiliate.id,
      type: 'PURCHASE',
      amountCents: 20_000,
      isFirstPurchase: true,
      at: day('2026-11-06'),
    });
    expect(greedy.overridesCents).toBe(4_160);
    expect(greedy.warning).toMatch(/more than the partner’s own commission/);

    // A is suspended: no override for A; D still gets theirs
    await prisma.user.update({ where: { id: A.userId }, data: { status: 'SUSPENDED' } });
    await prisma.affiliate.updateMany({ where: { userId: A.userId }, data: { status: 'SUSPENDED' } });
    const s2 = await sale(C.affiliate.referralCode, '2026-11-07', 20_000);
    const rows2 = await onEvent(s2.eventId);
    expect(rows2.filter((r) => r.affiliateId === A.affiliate.id)).toHaveLength(0);
    expect(rows2.filter((r) => r.affiliateId === D.affiliate.id).map((r) => r.amountCents)).toEqual([200]);
  });
});
