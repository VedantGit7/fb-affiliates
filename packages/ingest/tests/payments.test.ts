/**
 * The payment cycle (@fb/engine payments, SPEC FIN-1..5) against the real database: commissions
 * from real events are collected into ad hoc cycles (only this run's affiliates), approved into the
 * ledger, carried, held, moved, rejected, adjusted, paid and failed. The scheduler is tested on a
 * brand of its own, so it never touches other data.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import {
  adjustPayment,
  approvePayment,
  balanceSummary,
  closeCycle,
  closeDueCycles,
  holdPayment,
  markCompliant,
  markFailed,
  markPaid,
  matureCommissions,
  movePayment,
  PaymentError,
  previewPayment,
  rejectPayment,
  releasePayment,
} from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type IngestContext, ingestEvent } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `pay_${run}`;
const brandId = `t_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const cycles: string[] = [];
let planId = '';
const day = (d: string) => new Date(`${d}T12:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

async function makeAffiliate(extra: Partial<Prisma.AffiliateUncheckedCreateInput> = {}) {
  const user = await prisma.user.create({
    data: {
      email: `pay.${run}.${++n}@fb.test`,
      name: 'Payment test',
      role: 'AFFILIATE',
      status: 'ACTIVE',
      ...(extra.brandId && { brandId: extra.brandId }),
    },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `PAY${randomBytes(4).toString('hex').toUpperCase()}`,
      ...extra,
    },
  });
  await markCompliant(prisma, a.id);
  affiliates.push(a.id);
  if (planId && (extra.brandId ?? DEFAULT_BRAND_ID) === DEFAULT_BRAND_ID)
    await prisma.planAssignment.create({
      data: { planId, affiliateId: a.id, effectiveFrom: day('2026-01-01') },
    });
  return a;
}

async function addAccount(affiliateId: string, methodKey = 'usdt_trc20', holdUntil: Date | null = null) {
  const method = await prisma.payoutMethodSetting.findUniqueOrThrow({
    where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey } },
  });
  return prisma.affiliatePayoutAccount.create({
    data: {
      verifiedAt: new Date(), // confirmed by email (FIN-4b)
      affiliateId,
      methodId: method.id,
      detailsEncrypted: 'test-not-encrypted',
      preview: `${methodKey} · TR…${run.slice(0, 4)}`,
      isDefault: true,
      holdUntil,
    },
  });
}

const ingest = (e: CanonicalEvent) =>
  ingestEvent(prisma, e, ctx, { now: new Date(e.occurredAt.getTime() + 3_600_000) });

/** A trader of the affiliate (bound by promo-free referral code) who buys `amounts` on `dates`. */
async function sales(affiliateCode: string, buys: [string, number][]) {
  const t = { externalId: uid('tr') };
  await ingest({
    type: 'SIGNUP',
    externalId: uid('su'),
    occurredAt: day('2026-11-01'),
    trader: t,
    attribution: { referralCode: affiliateCode },
    raw: {},
  });
  const ids: string[] = [];
  for (const [at, amountCents] of buys) {
    const r = await ingest({
      type: 'PURCHASE',
      externalId: uid('ord'),
      occurredAt: day(at),
      trader: t,
      amountCents,
      currency: 'USD',
      raw: {},
    });
    expect(r.status).toBe('PROCESSED');
    ids.push(r.eventId);
  }
  return { trader: t, events: ids };
}

/** An ad hoc cycle for some of this run's affiliates. */
async function cycle(cutoff: string, ids: string[]) {
  const r = await closeCycle(prisma, {
    brandId: DEFAULT_BRAND_ID,
    frequency: 'ADHOC',
    label: uid('adhoc'),
    cutoff: new Date(`${cutoff}T00:00:00Z`),
    affiliateIds: ids,
    now: new Date(`${cutoff}T00:00:00Z`),
  });
  cycles.push(r.cycleId);
  return r;
}

const paymentOf = (affiliateId: string, cycleId: string) =>
  prisma.payment.findUniqueOrThrow({ where: { cycleId_affiliateId: { cycleId, affiliateId } } });

const ledger = (affiliateId: string) =>
  prisma.ledgerEntry.findMany({ where: { affiliateId }, orderBy: { createdAt: 'asc' } });

const balance = async (affiliateId: string) =>
  (await prisma.ledgerEntry.aggregate({ where: { affiliateId }, _sum: { amountBaseCents: true } }))._sum
    .amountBaseCents ?? 0;

beforeAll(async () => {
  // 20% of every purchase, 7-day hold, does not carry negative
  const plan = await prisma.commissionPlan.create({
    data: {
      name: uid('plan'),
      type: 'REVSHARE',
      revSharePercent: 20,
      revShareScope: 'ALL_PURCHASES',
      holdDays: 7,
    },
  });
  planId = plan.id;
});

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions cascade
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  // Invoices and payment parts belong to payments (P2 step 2.7)
  await prisma.invoice.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentPart.deleteMany({ where: { payment: { affiliateId: { in: affiliates } } } });
  await prisma.payment.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentCycle.deleteMany({ where: { OR: [{ id: { in: cycles } }, { brandId }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId } });
  await prisma.commissionPlan.deleteMany({ where: { id: planId } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } }); // system emails (COMM-1)
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.brand.deleteMany({ where: { id: brandId } });
  await prisma.$disconnect();
});

describe('a payment from cycle to paid', () => {
  it('collects, adjusts, approves into the ledger, pays, fails and pays again', async () => {
    const a = await makeAffiliate();
    const account = await addAccount(a.id);
    const { trader, events } = await sales(a.referralCode, [
      ['2026-11-03', 50_000], // 10,000 commission, ready 11-10
      ['2026-11-20', 30_000], // 6,000, ready 11-27
    ]);
    await matureCommissions(prisma, { now: day('2026-11-15') });

    const first = await cycle('2026-11-15', [a.id]);
    expect(first).toMatchObject({ created: true, payments: 1 });
    const p = await paymentOf(a.id, first.cycleId);
    expect(p).toMatchObject({ status: 'IN_APPROVAL', commissionCents: 10_000 });
    const [c1] = await prisma.commission.findMany({ where: { eventId: events[0] } });
    expect(c1).toMatchObject({ status: 'IN_APPROVAL', paymentId: p.id });
    // Running the same cycle again changes nothing
    const again = await closeCycle(prisma, {
      brandId: DEFAULT_BRAND_ID,
      frequency: 'ADHOC',
      label: (await prisma.paymentCycle.findUniqueOrThrow({ where: { id: first.cycleId } })).label,
      cutoff: day('2026-11-15'),
      affiliateIds: [a.id],
    });
    expect(again).toEqual({ cycleId: first.cycleId, created: false, payments: 0 });

    // A partial refund while in approval just lowers what is collected
    await ingest({
      type: 'REFUND',
      externalId: uid('rf'),
      orderId: (await prisma.platformEvent.findUniqueOrThrow({ where: { id: events[0] } })).externalId,
      occurredAt: day('2026-11-16'),
      trader,
      amountCents: 10_000,
      currency: 'USD',
      raw: {},
    });
    expect((await previewPayment(prisma, p)).payableCents).toBe(8_000);
    expect(await ledger(a.id)).toEqual([]);

    await adjustPayment(prisma, p.id, { amountCents: 500 }, 'Bonus for November');
    const preview = await previewPayment(prisma, p);
    expect(preview).toMatchObject({
      payableCents: 8_500,
      carry: null,
      heldUntil: null,
      feeCents: 0,
      receivedCents: 8_500,
      account: { id: account.id, methodKey: 'usdt_trc20' },
    });

    const approved = await approvePayment(prisma, p.id, { now: day('2026-11-17') });
    expect(approved.status).toBe('APPROVED');
    expect(await paymentOf(a.id, first.cycleId)).toMatchObject({
      status: 'APPROVED',
      commissionCents: 8_000,
      adjustmentCents: 500,
      amountBaseCents: 8_500,
      payoutCurrency: 'USD',
      amountPayoutCents: 8_500,
      methodKey: 'usdt_trc20',
      accountPreview: account.preview,
      payoutAccountId: account.id,
    });
    expect((await ledger(a.id)).map((e) => [e.type, e.amountBaseCents, e.paymentId])).toEqual(
      expect.arrayContaining([
        ['ADJUSTMENT', 500, p.id],
        ['COMMISSION', 8_000, p.id],
      ]),
    );
    expect((await prisma.commission.findUniqueOrThrow({ where: { id: c1.id } })).status).toBe('APPROVED');
    await expect(approvePayment(prisma, p.id)).rejects.toBeInstanceOf(PaymentError);
    expect((await prisma.paymentCycle.findUniqueOrThrow({ where: { id: first.cycleId } })).status).toBe(
      'OPEN',
    );

    const summary = await balanceSummary(prisma, a.id, day('2026-11-17'));
    expect(summary).toMatchObject({
      balanceCents: 8_500,
      approvedCents: 8_500,
      pendingCents: 6_000,
      readyCents: 0,
      paidCents: 0,
      frequency: 'MONTHLY',
      currency: 'USD',
    });
    expect(summary.nextPaymentDate?.toISOString()).toBe('2026-12-01T00:00:00.000Z');

    await markPaid(prisma, p.id, { reference: 'TX-1', now: day('2026-11-18') });
    expect(await balance(a.id)).toBe(0);
    expect(await paymentOf(a.id, first.cycleId)).toMatchObject({ status: 'PAID', reference: 'TX-1' });
    expect((await prisma.commission.findUniqueOrThrow({ where: { id: c1.id } })).status).toBe('PAID');
    expect(await prisma.paymentCycle.findUniqueOrThrow({ where: { id: first.cycleId } })).toMatchObject({
      status: 'CLOSED',
      closedAt: expect.any(Date),
    });
    expect((await balanceSummary(prisma, a.id)).paidCents).toBe(8_500);

    // The transfer bounces: the money is back in the balance
    await markFailed(prisma, p.id, 'wallet rejected the transfer');
    expect(await balance(a.id)).toBe(8_500);
    expect((await paymentOf(a.id, first.cycleId)).status).toBe('FAILED');
    expect((await prisma.commission.findUniqueOrThrow({ where: { id: c1.id } })).status).toBe('APPROVED');
    expect((await balanceSummary(prisma, a.id)).paidCents).toBe(0);
    await expect(markFailed(prisma, p.id, 'again')).rejects.toThrow(/failed/);

    // The next cycle collects the balance and the second commission
    await matureCommissions(prisma, { now: day('2026-11-28') });
    const second = await cycle('2026-12-01', [a.id]);
    const p2 = await paymentOf(a.id, second.cycleId);
    expect(p2.commissionCents).toBe(6_000);
    expect((await approvePayment(prisma, p2.id)).status).toBe('APPROVED');
    expect((await paymentOf(a.id, second.cycleId)).amountBaseCents).toBe(14_500);
    await markPaid(prisma, p2.id, { reference: 'TX-2' });
    expect(await balance(a.id)).toBe(0);
    expect(
      (await prisma.commission.findMany({ where: { affiliateId: a.id } })).map((c) => c.status).sort(),
    ).toEqual(['PAID', 'PAID']);
  });
});

describe('approval outcomes', () => {
  it('carries a payment with no account or under the minimum, and holds a new account', async () => {
    const a = await makeAffiliate();
    await sales(a.referralCode, [['2026-11-03', 40_000]]); // 8,000
    await matureCommissions(prisma, { now: day('2026-11-15') });
    const c1 = await cycle('2026-11-15', [a.id]);
    const p1 = await paymentOf(a.id, c1.cycleId);
    expect((await approvePayment(prisma, p1.id)).status).toBe('CARRIED');
    expect(await paymentOf(a.id, c1.cycleId)).toMatchObject({
      status: 'CARRIED',
      amountBaseCents: 8_000,
      note: 'Carried to the next cycle: no payout account',
    });
    expect(await balance(a.id)).toBe(8_000);
    expect((await prisma.paymentCycle.findUniqueOrThrow({ where: { id: c1.cycleId } })).status).toBe(
      'CLOSED',
    );

    // A new account is held: approval puts the payment on hold and leaves the ledger alone
    const account = await addAccount(a.id, 'usdt_trc20', new Date(Date.now() + 3_600_000));
    const c2 = await cycle('2026-11-20', [a.id]);
    expect(c2.payments).toBe(1);
    const p2 = await paymentOf(a.id, c2.cycleId);
    expect(p2.commissionCents).toBe(0);
    expect((await approvePayment(prisma, p2.id)).status).toBe('ON_HOLD');
    expect((await paymentOf(a.id, c2.cycleId)).holdReason).toMatch(/new payout account/);
    await expect(approvePayment(prisma, p2.id)).rejects.toThrow(/on_hold/);
    // An open payment keeps the affiliate out of other cycles
    expect((await cycle('2026-11-21', [a.id])).payments).toBe(0);

    await releasePayment(prisma, p2.id);
    await prisma.affiliatePayoutAccount.update({ where: { id: account.id }, data: { holdUntil: null } });
    expect((await approvePayment(prisma, p2.id)).status).toBe('APPROVED');
    expect((await paymentOf(a.id, c2.cycleId)).amountBaseCents).toBe(8_000);
    await markPaid(prisma, p2.id);
    // The commission approved in the carried payment is paid with this one
    expect((await prisma.commission.findFirstOrThrow({ where: { affiliateId: a.id } })).status).toBe('PAID');

    // Under the method minimum (50.00 for USDT TRC-20)
    const small = await makeAffiliate();
    await addAccount(small.id);
    await sales(small.referralCode, [['2026-11-03', 10_000]]); // 2,000
    await matureCommissions(prisma, { now: day('2026-11-15') });
    const c3 = await cycle('2026-11-15', [small.id]);
    const p3 = await paymentOf(small.id, c3.cycleId);
    expect((await approvePayment(prisma, p3.id)).status).toBe('CARRIED');
    expect((await paymentOf(small.id, c3.cycleId)).note).toMatch(/under the payout minimum/);
  });

  it('holds the payment of a partner missing a required compliance item (BEY-19)', async () => {
    const a = await makeAffiliate();
    await addAccount(a.id);
    await sales(a.referralCode, [['2026-11-03', 40_000]]); // 8,000
    await matureCommissions(prisma, { now: day('2026-11-15') });
    // Their tax form is gone (never sent, or expired)
    await prisma.complianceDocument.deleteMany({ where: { affiliateId: a.id } });
    const c = await cycle('2026-11-15', [a.id]);
    const p = await paymentOf(a.id, c.cycleId);
    expect((await approvePayment(prisma, p.id)).status).toBe('ON_HOLD');
    expect((await paymentOf(a.id, c.cycleId)).holdReason).toMatch(/^compliance: .*W-8BEN.*missing/i);
    expect(await ledger(a.id)).toEqual([]);

    // Sent and approved: released, the payment goes through
    await markCompliant(prisma, a.id);
    await releasePayment(prisma, p.id);
    expect((await approvePayment(prisma, p.id)).status).toBe('APPROVED');
    expect((await paymentOf(a.id, c.cycleId)).amountBaseCents).toBe(8_000);
  });

  it('holds, moves, rejects, overrides, and writes off a negative balance', async () => {
    const a = await makeAffiliate();
    await addAccount(a.id);
    const { events } = await sales(a.referralCode, [['2026-11-03', 50_000]]); // 10,000
    await matureCommissions(prisma, { now: day('2026-11-15') });

    // Hold and release
    const c1 = await cycle('2026-11-15', [a.id]);
    const p1 = await paymentOf(a.id, c1.cycleId);
    await holdPayment(prisma, p1.id, 'KYC check');
    expect(await paymentOf(a.id, c1.cycleId)).toMatchObject({ status: 'ON_HOLD', holdReason: 'KYC check' });
    await expect(holdPayment(prisma, p1.id, 'x')).rejects.toThrow(/on_hold/);

    // Move to the next cycle: the commission is READY again, the payment cancelled
    await movePayment(prisma, p1.id);
    expect((await paymentOf(a.id, c1.cycleId)).status).toBe('CANCELLED');
    expect(await prisma.commission.findFirstOrThrow({ where: { eventId: events[0] } })).toMatchObject({
      status: 'READY',
      paymentId: null,
    });

    // Override the amount: pay 75.00 instead of 100.00
    const c2 = await cycle('2026-11-16', [a.id]);
    const p2 = await paymentOf(a.id, c2.cycleId);
    expect(p2.commissionCents).toBe(10_000);
    expect(await adjustPayment(prisma, p2.id, { setPayableCents: 7_500 }, 'Partial: traffic review')).toEqual(
      {
        amountCents: -2_500,
      },
    );
    await expect(adjustPayment(prisma, p2.id, { amountCents: 0 }, 'nothing')).rejects.toThrow(/not zero/);
    await approvePayment(prisma, p2.id);
    expect(await paymentOf(a.id, c2.cycleId)).toMatchObject({
      status: 'APPROVED',
      amountBaseCents: 7_500,
      adjustmentCents: -2_500,
    });
    await markPaid(prisma, p2.id);
    expect(await balance(a.id)).toBe(0);

    // Reject: the commissions will never be paid
    const b = await makeAffiliate();
    const s = await sales(b.referralCode, [['2026-11-03', 25_000]]);
    await matureCommissions(prisma, { now: day('2026-11-15') });
    const c3 = await cycle('2026-11-15', [b.id]);
    await rejectPayment(prisma, (await paymentOf(b.id, c3.cycleId)).id, 'fraud: self-referral');
    expect(await prisma.commission.findFirstOrThrow({ where: { eventId: s.events[0] } })).toMatchObject({
      status: 'REJECTED',
      reason: 'fraud: self-referral',
    });
    expect((await prisma.paymentCycle.findUniqueOrThrow({ where: { id: c3.cycleId } })).status).toBe(
      'CLOSED',
    );

    // A balance that ends negative (a clawback bigger than the new commission) is written off
    const neg = await makeAffiliate();
    await addAccount(neg.id);
    await prisma.ledgerEntry.create({
      data: { affiliateId: neg.id, type: 'CLAWBACK', amountBaseCents: -5_000, note: 'test clawback' },
    });
    await sales(neg.referralCode, [['2026-11-03', 10_000]]); // 2,000
    await matureCommissions(prisma, { now: day('2026-11-15') });
    const c4 = await cycle('2026-11-15', [neg.id]);
    const p4 = await paymentOf(neg.id, c4.cycleId);
    expect((await approvePayment(prisma, p4.id)).status).toBe('CARRIED');
    expect(await balance(neg.id)).toBe(0);
    expect((await ledger(neg.id)).map((e) => [e.type, e.amountBaseCents, e.paymentId]).sort()).toEqual([
      ['ADJUSTMENT', 3_000, p4.id],
      ['CLAWBACK', -5_000, null],
      ['COMMISSION', 2_000, p4.id],
    ]);
  });
});

describe('the scheduler', () => {
  it('closes the monthly and weekly cycles that are due, once, for each frequency', async () => {
    await prisma.brand.create({
      data: { id: brandId, name: `Test ${run}`, paymentCycleDay: 5, paymentCycleWeekday: 1 },
    });
    const monthly = await makeAffiliate({ brandId });
    const weekly = await makeAffiliate({ brandId, paymentFrequency: 'WEEKLY' });
    const adhoc = await makeAffiliate({ brandId, paymentFrequency: 'ADHOC' });
    for (const a of [monthly, weekly, adhoc])
      await prisma.commission.create({
        data: {
          brandId,
          affiliateId: a.id,
          amountCents: 6_000,
          rate: 0,
          status: 'READY',
          maturesAt: day('2026-11-20'),
        },
      });

    const now = new Date('2026-12-05T01:00:00Z');
    const closed = await closeDueCycles(prisma, { now, brandIds: [brandId] });
    expect(closed).toHaveLength(2);
    const made = await prisma.paymentCycle.findMany({
      where: { brandId },
      include: { payments: { select: { affiliateId: true } } },
      orderBy: { frequency: 'asc' },
    });
    expect(
      made.map((c) => [c.frequency, c.label, c.cutoff.toISOString(), c.payments.map((p) => p.affiliateId)]),
    ).toEqual([
      ['MONTHLY', '2026-12', '2026-12-05T00:00:00.000Z', [monthly.id]],
      ['WEEKLY', '2026-W49', '2026-11-30T00:00:00.000Z', [weekly.id]],
    ]);
    expect(made.every((c) => c.createdById === null && c.status === 'OPEN')).toBe(true);
    expect(await closeDueCycles(prisma, { now, brandIds: [brandId] })).toEqual([]);
  });
});
