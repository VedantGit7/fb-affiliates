/**
 * Trading data in the report totals (SPEC MTR-4, REP-6): trades go in through storeTrades, the
 * refresh sums them per day for the trader's partner, the totals reconcile with the trades, and
 * tier KPIs (@fb/engine partnerTotals) count them the same way. A trader moved to another
 * partner takes their trading days along.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import { partnerTotals } from '@fb/engine';
import { reassignTrader, storeTrades } from '@fb/ingest';
import type { CanonicalTrade } from '@fb/platforms';
import { withDerived } from '@fb/shared/reports';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aggregateTotals, reconcile, refreshDailyStats } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const platform = `trd_${run}`;
const RANGE = { from: '2004-02-01', to: '2004-02-08' };
const users: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
let a = { id: '' };
let b = { id: '' };
let traderId = '';

async function partner() {
  const user = await prisma.user.create({
    data: { email: `trd.${run}.${++n}@fb.test`, name: 'Trading test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  return prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `TRD${randomBytes(4).toString('hex').toUpperCase()}`,
      payoutDetails: {},
    },
  });
}

const trade = (closed: string, lots: number, notionalCents: number): CanonicalTrade => ({
  externalId: uid('trade'),
  trader: { externalId: 'trader-1' },
  tradingAccount: { externalId: 'acct-1' },
  symbol: 'XAUUSD',
  side: 'SELL',
  lots,
  notionalCents,
  profitCents: 0,
  currency: 'USD',
  openedAt: new Date(`${closed}T07:00:00Z`),
  closedAt: new Date(`${closed}T08:00:00Z`),
});

beforeAll(async () => {
  a = await partner();
  b = await partner();
  const t = await prisma.trader.create({
    data: {
      brandId: DEFAULT_BRAND_ID,
      platform,
      externalId: 'trader-1',
      affiliateId: a.id,
      attributionMethod: 'MANUAL',
    },
  });
  traderId = t.id;
  await storeTrades(
    prisma,
    [
      trade('2004-02-02', 0.1, 1_000_000),
      trade('2004-02-02', 2, 20_000_000),
      trade('2004-02-04', 0.05, 500_000),
    ],
    { brandId: DEFAULT_BRAND_ID, platform },
  );
});

afterAll(async () => {
  await prisma.trader.deleteMany({ where: { platform } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await refreshDailyStats(prisma, { range: RANGE });
  await prisma.$disconnect();
});

describe('trading in the report totals', () => {
  it('sums trades, lots and volume per day for the trader’s partner, matching the trades', async () => {
    await refreshDailyStats(prisma, { range: RANGE });
    const t = await aggregateTotals(prisma, { ...RANGE, affiliateId: a.id });
    expect(t).toMatchObject({ trades: 3, lotsHundredths: 215, volumeCents: 21_500_000 });
    expect(withDerived(t).lots).toBe(2.15);
    const r = await reconcile(prisma, { ...RANGE, affiliateId: a.id });
    expect(r.ok).toBe(true);

    const kpi = await partnerTotals(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId: a.id,
      from: new Date(`${RANGE.from}T00:00:00Z`),
      to: new Date(`${RANGE.to}T00:00:00Z`),
    });
    expect(kpi).toMatchObject({ trades: 3, lotsHundredths: 215, volumeCents: 21_500_000 });
  });

  it('moves the trading days with the trader', async () => {
    const staff = await prisma.user.findFirst({
      where: { role: { not: 'AFFILIATE' } },
      select: { id: true },
    });
    const moved = await reassignTrader(prisma, {
      traderId,
      toAffiliateId: b.id,
      reason: 'test',
      staffId: staff?.id ?? null,
    });
    expect(moved.ok).toBe(true);
    await refreshDailyStats(prisma, {});
    expect((await aggregateTotals(prisma, { ...RANGE, affiliateId: a.id })).trades).toBe(0);
    expect((await aggregateTotals(prisma, { ...RANGE, affiliateId: b.id })).trades).toBe(3);
  });
});
