/**
 * The KPI measures added in step 2.2 (SPEC COM-16, EVT-11): failed challenges, closed accounts,
 * payment fees, milestone bonuses and payout deductions are summed per day and reconcile with the
 * source rows; and the engine's live KPI reader (@fb/engine partnerTotals, used by plan rules)
 * counts the same as the reports for whole days. Its own partner and plan, in April 2026.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import { partnerKpis, partnerTotals } from '@fb/engine';
import { type IngestContext, ingestEvent } from '@fb/ingest';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aggregateTotals, rawTotals, reconcile, refreshDailyStats } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `kpis_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const APRIL = { from: '2026-04-01', to: '2026-04-11' };
const at = (d: string) => new Date(`${d}T12:00:00Z`);
const kpiKey = `kpiNet${run}`;
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
let userId = '';
let affiliateId = '';
let planId = '';

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type' | 'occurredAt'>) =>
  ingestEvent(prisma, { externalId: uid('ev'), trader: { externalId: 'none' }, raw: {}, ...e }, ctx, {
    now: new Date(e.occurredAt.getTime() + 3_600_000),
  });

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `kpis.${run}@fb.test`, name: 'KPI test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  userId = user.id;
  const a = await prisma.affiliate.create({
    data: { status: 'ACTIVE', userId, referralCode: `KP${randomBytes(4).toString('hex').toUpperCase()}` },
  });
  affiliateId = a.id;
  const plan = await prisma.commissionPlan.create({
    data: {
      name: uid('plan'),
      type: 'REVSHARE',
      revSharePercent: 10,
      revShareScope: 'ALL_PURCHASES',
      deductPaymentFees: true,
      deductTraderPayouts: true,
      milestones: [
        { event: 'CHALLENGE_PASSED', amountCents: 1_500, oncePerTrader: false },
        { event: 'FUNDED', amountCents: 4_000, oncePerTrader: true },
      ],
    },
  });
  planId = plan.id;
  await prisma.planAssignment.create({ data: { planId, affiliateId, effectiveFrom: at('2026-01-01') } });
  await prisma.kpiDefinition.create({
    data: {
      key: kpiKey,
      label: 'Net after costs per purchase',
      formula: 'netAfterCostsCents / purchases',
      kind: 'MONEY',
    },
  });

  const t = { externalId: uid('tr') };
  const acc = (
    stage: 'PHASE_1' | 'PHASE_2' | 'FUNDED',
    status: 'PASSED' | 'FAILED' | 'CLOSED' | 'ACTIVE',
  ) => ({
    externalId: uid('acc'),
    stage,
    status,
  });
  await ingest({
    type: 'SIGNUP',
    occurredAt: at('2026-04-01'),
    trader: t,
    attribution: { referralCode: a.referralCode },
  });
  const o1 = await ingest({
    type: 'PURCHASE',
    occurredAt: at('2026-04-02'),
    trader: t,
    amountCents: 60_000,
    feeCents: 1_800,
    currency: 'USD',
  });
  await ingest({
    type: 'PURCHASE',
    occurredAt: at('2026-04-03'),
    trader: t,
    amountCents: 20_000,
    currency: 'USD',
  });
  const ext = (await prisma.platformEvent.findUniqueOrThrow({ where: { id: o1.eventId } })).externalId;
  await ingest({
    type: 'REFUND',
    occurredAt: at('2026-04-04'),
    trader: t,
    orderId: ext,
    amountCents: 10_000,
    currency: 'USD',
  });
  await ingest({
    type: 'CHALLENGE_FAILED',
    occurredAt: at('2026-04-05'),
    trader: t,
    tradingAccount: acc('PHASE_1', 'FAILED'),
  });
  await ingest({
    type: 'CHALLENGE_PASSED',
    occurredAt: at('2026-04-06'),
    trader: t,
    tradingAccount: acc('PHASE_1', 'PASSED'),
  });
  await ingest({
    type: 'CHALLENGE_PASSED',
    occurredAt: at('2026-04-07'),
    trader: t,
    tradingAccount: acc('PHASE_2', 'PASSED'),
  });
  await ingest({
    type: 'FUNDED',
    occurredAt: at('2026-04-08'),
    trader: t,
    tradingAccount: acc('FUNDED', 'ACTIVE'),
  });
  await ingest({
    type: 'TRADER_PAYOUT',
    occurredAt: at('2026-04-09'),
    trader: t,
    amountCents: 30_000,
    currency: 'USD',
  });
  await ingest({
    type: 'ACCOUNT_CLOSED',
    occurredAt: at('2026-04-10'),
    trader: t,
    tradingAccount: acc('FUNDED', 'CLOSED'),
  });
  await refreshDailyStats(prisma, { range: APRIL });
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { affiliateId } });
  await prisma.dailyStat.deleteMany({ where: { affiliateId } });
  await prisma.tradingAccount.deleteMany({ where: { platform: source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId } });
  await prisma.commissionPlan.deleteMany({ where: { id: planId } });
  await prisma.kpiDefinition.deleteMany({ where: { key: kpiKey } });
  await prisma.emailMessage.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('the new KPI measures', () => {
  it('are summed per day and reconcile with the source rows', async () => {
    const r = await reconcile(prisma, { ...APRIL, affiliateId });
    expect(r.differences).toEqual({});
    expect(r.ok).toBe(true);
    expect(r.aggregate).toMatchObject({
      purchases: 2,
      revenueCents: 80_000,
      paymentFeeCents: 1_800,
      refunds: 1,
      refundCents: 10_000,
      passes: 2,
      fails: 1,
      funded: 1,
      closedAccounts: 1,
      traderPayouts: 1,
      traderPayoutCents: 30_000,
      // 10% of (600 − 18) + 10% of (200 − 3% … no fee percent: 0) − 10% of 300
      revshareCents: 5_820 + 2_000,
      milestoneCents: 1_500 * 2 + 4_000,
      deductionCents: -3_000,
      earnedCents: 5_820 + 2_000 + 7_000 - 3_000,
    });
  });

  it('are counted the same by the engine for plan rules', async () => {
    const from = new Date(`${APRIL.from}T00:00:00Z`);
    const to = new Date(`${APRIL.to}T00:00:00Z`);
    const live = await partnerTotals(prisma, { brandId: DEFAULT_BRAND_ID, affiliateId, from, to });
    expect(live).toEqual(await rawTotals(prisma, { ...APRIL, affiliateId }));
    expect(live).toEqual(await aggregateTotals(prisma, { ...APRIL, affiliateId }));
  });

  it('feed formula KPIs and the derived rates', async () => {
    const values = await partnerKpis(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId,
      from: new Date(`${APRIL.from}T00:00:00Z`),
      to: new Date(`${APRIL.to}T00:00:00Z`),
    });
    expect(values.passRate).toBeCloseTo(2 / 3);
    expect(values.refundRate).toBe(0.5);
    expect(values.fundedRate).toBe(1);
    expect(values.netAfterCostsCents).toBe(80_000 - 10_000 - 30_000 - 1_800);
    expect(values[kpiKey]).toBe((80_000 - 10_000 - 30_000 - 1_800) / 2);
  });
});
