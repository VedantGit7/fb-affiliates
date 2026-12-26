/**
 * Step 2.3 in the report totals (SPEC COM-10, BEY-13, MTR-7): a tier adjustment counts on the
 * period's last day, a bounty on the day it was reached, boosts and recalculation corrections on
 * their sale's day; all reconcile with the source rows and the engine's live KPI reader. Its own
 * partner and plan, in May 2026.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import { applyRecalculation, partnerTotals, previewRecalculation, settleTierPeriods } from '@fb/engine';
import { type IngestContext, ingestEvent } from '@fb/ingest';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aggregateTotals, rawTotals, reconcile, refreshDailyStats } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `tiers_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const MAY = { from: '2026-05-01', to: '2026-06-01' };
const at = (d: string) => new Date(`${d}T12:00:00Z`);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
let userId = '';
let affiliateId = '';
let planId = '';
const promotions: string[] = [];
let runId = '';

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type' | 'occurredAt'>) =>
  ingestEvent(prisma, { externalId: uid('ev'), trader: { externalId: 'none' }, raw: {}, ...e }, ctx, {
    now: new Date(e.occurredAt.getTime() + 3_600_000),
  });

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `tiers.${run}@fb.test`, name: 'Tier test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  userId = user.id;
  const a = await prisma.affiliate.create({
    data: { status: 'ACTIVE', userId, referralCode: `TS${randomBytes(4).toString('hex').toUpperCase()}` },
  });
  affiliateId = a.id;
  const plan = await prisma.commissionPlan.create({
    data: {
      name: uid('plan'),
      type: 'REVSHARE',
      revSharePercent: 10,
      revShareScope: 'ALL_PURCHASES',
      tiers: { kpi: 'firstPurchases', mode: 'RETROACTIVE', levels: [{ from: 2, revSharePercent: '20' }] },
    },
  });
  planId = plan.id;
  await prisma.planAssignment.create({ data: { planId, affiliateId, effectiveFrom: at('2026-01-01') } });
  for (const data of [
    { kind: 'BOOST' as const, startsAt: at('2026-05-03'), endsAt: at('2026-05-04'), revSharePercent: 5 },
    {
      kind: 'BOUNTY' as const,
      startsAt: at('2026-05-01'),
      endsAt: at('2026-05-31'),
      kpi: 'firstPurchases',
      target: 2,
      amountCents: 25_000,
    },
  ]) {
    const p = await prisma.promotion.create({
      data: { name: uid('promo'), affiliateIds: [affiliateId], ...data },
    });
    promotions.push(p.id);
  }

  for (const [d, cents] of [
    ['2026-05-02', 10_000],
    ['2026-05-03', 20_000],
  ] as const) {
    const t = { externalId: uid('tr') };
    await ingest({
      type: 'SIGNUP',
      occurredAt: at('2026-05-01'),
      trader: t,
      attribution: { referralCode: a.referralCode },
    });
    await ingest({ type: 'PURCHASE', occurredAt: at(d), trader: t, amountCents: cents, currency: 'USD' });
  }
  // A correction: the plan goes to 12% and May is recalculated
  await prisma.commissionPlan.update({
    where: { id: planId },
    data: { revSharePercent: 12, version: { increment: 1 } },
  });
  const preview = await previewRecalculation(
    prisma,
    { brandId: DEFAULT_BRAND_ID, fromDate: at('2026-05-01'), affiliateId },
    null,
  );
  runId = preview.id;
  await applyRecalculation(prisma, runId, null, { now: at('2026-05-20') });
  await settleTierPeriods(prisma, { planId, now: at('2026-06-02'), periodKey: '2026-05' });
  await refreshDailyStats(prisma, { range: MAY });
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { affiliateId } });
  await prisma.promotion.deleteMany({ where: { id: { in: promotions } } });
  await prisma.recalculationRun.deleteMany({ where: { id: runId } });
  await prisma.dailyStat.deleteMany({ where: { affiliateId } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId } });
  await prisma.commissionPlan.deleteMany({ where: { id: planId } });
  await prisma.emailMessage.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('tier adjustments, boosts, bounties and corrections in the totals', () => {
  it('reconcile with the source rows', async () => {
    const r = await reconcile(prisma, { ...MAY, affiliateId });
    expect(r.differences).toEqual({});
    expect(r.ok).toBe(true);
    expect(r.aggregate).toMatchObject({
      firstPurchases: 2,
      // 10% at the time, then corrected to 12%
      revshareCents: 1_200 + 2_400,
      // 20% of 30,000 against 3,600
      tierCents: 2_400,
      // 5% of 20,000, and the bounty
      promoCents: 1_000 + 25_000,
      earnedCents: 3_600 + 2_400 + 26_000,
    });
  });

  it('count each on its day', async () => {
    const days = await prisma.dailyStat.groupBy({
      by: ['day'],
      where: { affiliateId, OR: [{ tierCents: { not: 0 } }, { promoCents: { not: 0 } }] },
      _sum: { tierCents: true, promoCents: true },
      orderBy: { day: 'asc' },
    });
    expect(
      days.map((d) => [
        d.day.toISOString().slice(0, 10),
        Number(d._sum.tierCents),
        Number(d._sum.promoCents),
      ]),
    ).toEqual([
      ['2026-05-03', 0, 26_000],
      ['2026-05-31', 2_400, 0],
    ]);
  });

  it('are counted the same by the engine for plan rules', async () => {
    const from = new Date(`${MAY.from}T00:00:00Z`);
    const to = new Date(`${MAY.to}T00:00:00Z`);
    const live = await partnerTotals(prisma, { brandId: DEFAULT_BRAND_ID, affiliateId, from, to });
    expect(live).toEqual(await rawTotals(prisma, { ...MAY, affiliateId }));
    expect(live).toEqual(await aggregateTotals(prisma, { ...MAY, affiliateId }));
  });
});
