/**
 * Plan engine v2 (step 2.2) through the event pipeline, against the real database, down to the
 * ledger: milestone bonuses (COM-17), net revenue for RevShare less payment fees and trader
 * payouts (COM-18), and partner KPI rules, built-in and formula (COM-16, EVT-11 in plans).
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { applyEvent, approvePayment, closeCycle, markCompliant, matureCommissions } from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, describe, expect, it } from 'vitest';
import { type IngestContext, ingestEvent } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `v2_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
const cycles: string[] = [];
const kpiKey = `v2Refunds${run}`;
const day = (d: string) => new Date(`${d}T12:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

async function partnerOn(plan: Omit<Prisma.CommissionPlanUncheckedCreateInput, 'name'>) {
  const user = await prisma.user.create({
    data: { email: `v2.${run}.${++n}@fb.test`, name: 'Plan v2 test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `V2${randomBytes(4).toString('hex').toUpperCase()}`,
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

async function traderOf(referralCode: string, country = 'GB') {
  const t = { externalId: uid('tr'), country };
  const r = await ingest({
    type: 'SIGNUP',
    occurredAt: day('2026-11-01'),
    trader: t,
    attribution: { referralCode },
  });
  expect(r.status).toBe('PROCESSED');
  return t;
}

const buy = (
  t: { externalId: string },
  at: string,
  amountCents: number,
  extra: Partial<CanonicalEvent> = {},
) => ingest({ type: 'PURCHASE', occurredAt: day(at), trader: t, amountCents, currency: 'USD', ...extra });

const stage = (
  t: { externalId: string },
  type: 'CHALLENGE_PASSED' | 'FUNDED',
  at: string,
  s: 'PHASE_1' | 'PHASE_2' | 'FUNDED',
  extra: Partial<CanonicalEvent> = {},
) =>
  ingest({
    type,
    occurredAt: day(at),
    trader: t,
    tradingAccount: { externalId: uid('acc'), stage: s, status: type === 'FUNDED' ? 'ACTIVE' : 'PASSED' },
    ...extra,
  });

const commissionsOf = (eventId: string) => prisma.commission.findMany({ where: { eventId } });

/** Collects everything matured by `cutoff` into an ad hoc cycle and approves each payment. */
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
  const approved = await approvePayment(prisma, payment.id, { now: day(cutoff) });
  return { payment: await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }), approved };
}

const ledger = (affiliateId: string) =>
  prisma.ledgerEntry.findMany({
    where: { affiliateId },
    orderBy: [{ createdAt: 'asc' }, { amountBaseCents: 'desc' }],
  });
const sumOf = (rows: { amountBaseCents: number }[]) => rows.reduce((s, r) => s + r.amountBaseCents, 0);

/** What the engine says about an event (it is idempotent, so this only reads). */
const explain = (eventId: string) => prisma.$transaction((tx) => applyEvent(tx, eventId));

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
  await prisma.paymentCycle.deleteMany({ where: { id: { in: cycles } } });
  await prisma.tradingAccount.deleteMany({ where: { platform: source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.affiliatePayoutAccount.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.kpiDefinition.deleteMany({ where: { key: kpiKey } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('milestone bonuses (COM-17)', () => {
  it('pays a bonus per stage passed and per funded account, once per trader where the rule says so', async () => {
    const { affiliate } = await partnerOn({
      type: 'CPA',
      cpaCents: 10_000,
      milestones: [
        { event: 'CHALLENGE_PASSED', amountCents: 2_000, oncePerTrader: true },
        { event: 'CHALLENGE_PASSED', stage: 'PHASE_2', amountCents: 3_000, oncePerTrader: true },
        { event: 'FUNDED', amountCents: 5_000, oncePerTrader: false },
      ],
    });
    const t = await traderOf(affiliate.referralCode);
    expect((await commissionsOf((await buy(t, '2026-11-03', 50_000)).eventId))[0]).toMatchObject({
      kind: 'CPA',
      amountCents: 10_000,
    });

    const p1 = await stage(t, 'CHALLENGE_PASSED', '2026-11-10', 'PHASE_1');
    const [b1] = await commissionsOf(p1.eventId);
    expect(b1).toMatchObject({ kind: 'MILESTONE', amountCents: 2_000, baseCents: 0, status: 'PENDING' });
    expect(b1?.calc).toMatchObject({ milestone: 'CHALLENGE_PASSED:ANY', stage: 'PHASE_1', holdDays: 7 });
    expect(b1?.maturesAt?.toISOString()).toBe(day('2026-11-17').toISOString());

    const p2 = await stage(t, 'CHALLENGE_PASSED', '2026-11-20', 'PHASE_2');
    expect((await commissionsOf(p2.eventId)).map((c) => c.amountCents)).toEqual([3_000]);
    const f1 = await stage(t, 'FUNDED', '2026-11-22', 'FUNDED');
    expect((await commissionsOf(f1.eventId)).map((c) => c.amountCents)).toEqual([5_000]);

    // A second challenge: passing phase 1 again pays nothing (once per trader); funded again pays
    await buy(t, '2026-11-25', 50_000);
    const again = await stage(t, 'CHALLENGE_PASSED', '2026-11-28', 'PHASE_1');
    expect(await commissionsOf(again.eventId)).toEqual([]);
    expect((await explain(again.eventId)).skipped).toEqual([
      { kind: 'MILESTONE', reason: 'CHALLENGE_PASSED:ANY already paid for this trader' },
    ]);
    const f2 = await stage(t, 'FUNDED', '2026-11-29', 'FUNDED');
    expect((await commissionsOf(f2.eventId)).map((c) => c.amountCents)).toEqual([5_000]);

    // The same event again changes nothing
    const replay = await ingestEvent(
      prisma,
      {
        type: 'FUNDED',
        externalId: (await prisma.platformEvent.findUniqueOrThrow({ where: { id: f2.eventId } })).externalId,
        occurredAt: day('2026-11-29'),
        trader: t,
        raw: {},
      },
      ctx,
    );
    expect(replay.duplicate).toBe(true);
    expect(await prisma.commission.count({ where: { affiliateId: affiliate.id, kind: 'MILESTONE' } })).toBe(
      4,
    );

    // The bonuses go through hold, payment and the ledger like any commission
    const { payment } = await payOut(affiliate.id, '2026-12-10');
    expect(payment).toMatchObject({
      status: 'APPROVED',
      commissionCents: 10_000 + 2_000 + 3_000 + 5_000 + 5_000,
    });
    const entries = await ledger(affiliate.id);
    expect(entries.every((e) => e.type === 'COMMISSION')).toBe(true);
    expect(sumOf(entries)).toBe(25_000);
    expect(payment.amountBaseCents).toBe(25_000);
  });

  it('pays nothing for a stage when the plan has no bonus for it', async () => {
    const { affiliate } = await partnerOn({ type: 'CPA', cpaCents: 1_000 });
    const t = await traderOf(affiliate.referralCode);
    const r = await stage(t, 'FUNDED', '2026-11-05', 'FUNDED');
    expect(await commissionsOf(r.eventId)).toEqual([]);
    expect((await explain(r.eventId)).skipped[0]?.reason).toBe('the plan has no bonus for this');
  });
});

describe('net revenue for RevShare (COM-18)', () => {
  const revshare = {
    type: 'REVSHARE' as const,
    revSharePercent: 20,
    revShareScope: 'ALL_PURCHASES' as const,
    deductPaymentFees: true,
    paymentFeePercent: 3,
    deductTraderPayouts: true,
  };

  it('takes payment fees off the sale and trader payouts off the RevShare, and the ledger agrees', async () => {
    const { affiliate } = await partnerOn({ ...revshare, carryNegative: true });
    const t = await traderOf(affiliate.referralCode);

    // The platform reports the fee: RevShare on 1,000.00 − 29.00
    const withFee = await buy(t, '2026-11-03', 100_000, { feeCents: 2_900 });
    expect(await prisma.platformEvent.findUniqueOrThrow({ where: { id: withFee.eventId } })).toMatchObject({
      feeCents: 2_900,
      feeBaseCents: 2_900,
      netBaseCents: 100_000,
    });
    const [c1] = await commissionsOf(withFee.eventId);
    expect(c1).toMatchObject({ kind: 'REVSHARE', amountCents: 19_420, baseCents: 97_100 });
    expect(c1?.calc).toMatchObject({ feeCents: 2_900, feeFrom: 'event', netBaseCents: 100_000 });

    // No fee reported: the plan's 3%
    const [c2] = await commissionsOf((await buy(t, '2026-11-04', 50_000)).eventId);
    expect(c2).toMatchObject({ amountCents: 9_700, baseCents: 48_500 });
    expect(c2?.calc).toMatchObject({ feeCents: 1_500, feeFrom: 'plan' });

    // The funded trader is paid 800.00 profit: 20% of it comes back
    const payout = await ingest({
      type: 'TRADER_PAYOUT',
      occurredAt: day('2026-11-25'),
      trader: t,
      amountCents: 80_000,
      currency: 'USD',
    });
    expect(payout.status).toBe('PROCESSED');
    const [d] = await commissionsOf(payout.eventId);
    expect(d).toMatchObject({ kind: 'PAYOUT_DEDUCTION', amountCents: -16_000, baseCents: 80_000, rate: 20 });
    expect(d?.calc).toMatchObject({ traderPayoutCents: 80_000, percent: '20' });

    // Payment: 194.20 + 97.00 − 160.00; the deduction goes in as a negative adjustment
    const { payment, approved } = await payOut(affiliate.id, '2026-12-10');
    expect(payment.commissionCents).toBe(13_120);
    expect(approved.status).toBe('APPROVED');
    const entries = await ledger(affiliate.id);
    expect(entries.map((e) => [e.type, e.amountBaseCents])).toEqual([
      ['COMMISSION', 19_420],
      ['COMMISSION', 9_700],
      ['ADJUSTMENT', -16_000],
    ]);
    expect(entries.find((e) => e.amountBaseCents < 0)?.commissionId).toBe(d?.id);
    expect(sumOf(entries)).toBe(13_120);
    expect(payment.amountBaseCents).toBe(13_120);
    const all = await prisma.commission.findMany({ where: { affiliateId: affiliate.id } });
    expect(all.every((c) => c.status === 'APPROVED')).toBe(true);
    expect(all.reduce((s, c) => s + c.amountCents - c.reversedCents, 0)).toBe(sumOf(entries));
  });

  it('carries a payout bigger than the earnings into the next period when the plan carries negative', async () => {
    const { affiliate } = await partnerOn({ ...revshare, carryNegative: true });
    const t = await traderOf(affiliate.referralCode);
    await buy(t, '2026-11-03', 10_000); // 20% of 97.00 = 19.40
    await ingest({
      type: 'TRADER_PAYOUT',
      occurredAt: day('2026-11-20'),
      trader: t,
      amountCents: 50_000,
      currency: 'USD',
    });
    const { payment, approved } = await payOut(affiliate.id, '2026-12-10');
    expect(payment.commissionCents).toBe(1_940 - 10_000);
    expect(approved.status).toBe('CARRIED');
    expect(sumOf(await ledger(affiliate.id))).toBe(-8_060);
  });

  it('writes the negative off at period end when the plan does not carry negative', async () => {
    const { affiliate } = await partnerOn({ ...revshare, carryNegative: false });
    const t = await traderOf(affiliate.referralCode);
    await buy(t, '2026-11-03', 10_000);
    await ingest({
      type: 'TRADER_PAYOUT',
      occurredAt: day('2026-11-20'),
      trader: t,
      amountCents: 50_000,
      currency: 'USD',
    });
    await payOut(affiliate.id, '2026-12-10');
    const entries = await ledger(affiliate.id);
    // 19.40 commission, −100.00 deduction, +80.60 written off (all at approval)
    expect(entries.map((e) => [e.type, e.amountBaseCents]).sort()).toEqual([
      ['ADJUSTMENT', -10_000],
      ['ADJUSTMENT', 8_060],
      ['COMMISSION', 1_940],
    ]);
    expect(sumOf(entries)).toBe(0);
  });

  it('takes nothing back when the plan does not say so', async () => {
    const { affiliate } = await partnerOn({
      ...revshare,
      deductTraderPayouts: false,
      deductPaymentFees: false,
    });
    const t = await traderOf(affiliate.referralCode);
    const [c] = await commissionsOf((await buy(t, '2026-11-03', 10_000, { feeCents: 500 })).eventId);
    expect(c).toMatchObject({ amountCents: 2_000, baseCents: 10_000 });
    const payout = await ingest({
      type: 'TRADER_PAYOUT',
      occurredAt: day('2026-11-20'),
      trader: t,
      amountCents: 50_000,
      currency: 'USD',
    });
    expect(await commissionsOf(payout.eventId)).toEqual([]);
  });
});

describe('partner KPI rules in plans (COM-16)', () => {
  it('stop commission while a built-in or formula KPI is out of bounds', async () => {
    await prisma.kpiDefinition.create({
      data: {
        key: kpiKey,
        label: 'Refunds and chargebacks',
        formula: 'refunds + chargebacks',
        kind: 'COUNT',
      },
    });
    const { affiliate } = await partnerOn({
      type: 'CPA',
      cpaCents: 10_000,
      qualification: {
        partnerKpis: [
          { kpi: 'refundRate', max: 0.5, days: 30 },
          { kpi: kpiKey, max: 1, days: 60 },
        ],
      },
    });
    const first = await traderOf(affiliate.referralCode);
    const order = await buy(first, '2026-11-03', 20_000);
    expect((await commissionsOf(order.eventId)).map((c) => c.amountCents)).toEqual([10_000]);
    const ext = (await prisma.platformEvent.findUniqueOrThrow({ where: { id: order.eventId } })).externalId;
    await ingest({ type: 'REFUND', occurredAt: day('2026-11-04'), trader: first, orderId: ext });

    // 1 refund per 1 purchase in the 30 days before: over the 50% maximum
    const second = await traderOf(affiliate.referralCode);
    const blocked = await buy(second, '2026-11-05', 20_000);
    expect(await commissionsOf(blocked.eventId)).toEqual([]);
    expect((await explain(blocked.eventId)).skipped).toEqual([
      { kind: 'ALL', reason: 'condition not met: refundRate 1 (needs ≤ 0.5, 30 days)' },
    ]);

    // Two more clean purchases bring the refund rate to 1/3; the formula KPI (1 refund) holds
    const third = await traderOf(affiliate.referralCode);
    const ok = await buy(third, '2026-11-06', 20_000);
    expect((await commissionsOf(ok.eventId)).map((c) => c.kind)).toEqual(['CPA']);

    // A second refund: the formula KPI (refunds + chargebacks over 60 days) is now over 1
    const extOk = (await prisma.platformEvent.findUniqueOrThrow({ where: { id: ok.eventId } })).externalId;
    await ingest({ type: 'CHARGEBACK', occurredAt: day('2026-11-07'), trader: third, orderId: extOk });
    for (const _ of [1, 2, 3]) await buy(await traderOf(affiliate.referralCode), '2026-11-08', 20_000);
    const fourth = await traderOf(affiliate.referralCode);
    const byFormula = await buy(fourth, '2026-11-09', 20_000);
    expect(await commissionsOf(byFormula.eventId)).toEqual([]);
    expect((await explain(byFormula.eventId)).skipped[0]?.reason).toBe(
      `condition not met: ${kpiKey} 2 (needs ≤ 1, 60 days)`,
    );
  });
});
