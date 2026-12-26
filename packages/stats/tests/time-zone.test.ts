/**
 * Report days in the brand's time zone (SET-1), against the real database, with a brand of its own:
 * choosing a zone moves late-evening rows to the next day, the totals still equal the source rows
 * (also over a clock change), later changes land on the right day, and no other brand is touched.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@fb/db';
import { storeTrades } from '@fb/ingest';
import type { CanonicalTrade } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aggregateTotals, reconcile, refreshDailyStats, reportTimeZone, sourceSql } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const brandId = `tz-${run}`;
const platform = `tz_${run}`;
let userId = '';
let affiliateId = '';
let traderId = '';

const trade = (id: string, closedAt: string): CanonicalTrade => ({
  externalId: `${id}-${run}`,
  trader: { externalId: 'trader-1' },
  tradingAccount: { externalId: 'acct-1' },
  symbol: 'XAUUSD',
  side: 'SELL',
  lots: 1,
  notionalCents: 1_000,
  profitCents: 0,
  currency: 'USD',
  openedAt: new Date(Date.parse(closedAt) - 3_600_000),
  closedAt: new Date(closedAt),
});
const on = (from: string, to: string) => aggregateTotals(prisma, { from, to, brandId });
const zone = (timeZone: string) => prisma.brand.update({ where: { id: brandId }, data: { timeZone } });

beforeAll(async () => {
  await prisma.brand.create({ data: { id: brandId, name: 'Time zone test' } });
  const user = await prisma.user.create({
    data: { email: `tz.${run}@fb.test`, name: 'Zone test', role: 'AFFILIATE', status: 'ACTIVE', brandId },
  });
  userId = user.id;
  affiliateId = (
    await prisma.affiliate.create({
      data: { status: 'ACTIVE', userId, brandId, referralCode: `TZ${run.toUpperCase()}` },
    })
  ).id;
  // 23:30 UTC on 28 March is 00:30 on 29 March in Berlin, the day its clocks go forward
  const late = new Date('2026-03-28T23:30:00Z');
  await prisma.click.createMany({
    data: [
      { affiliateId, brandId, createdAt: late },
      { affiliateId, brandId, createdAt: new Date('2026-03-28T12:00:00Z') },
      // 22:30 UTC on 29 March is 00:30 on 30 March (summer time)
      { affiliateId, brandId, createdAt: new Date('2026-03-29T22:30:00Z') },
    ],
  });
  const trader = await prisma.trader.create({
    data: {
      brandId,
      platform,
      externalId: 'trader-1',
      affiliateId,
      attributionMethod: 'MANUAL',
      signedUpAt: late,
    },
  });
  traderId = trader.id;
  await prisma.platformEvent.create({
    data: {
      brandId,
      source: 'test',
      externalId: `tz-${run}`,
      type: 'PURCHASE',
      status: 'PROCESSED',
      traderId,
      affiliateId,
      occurredAt: late,
      processedAt: new Date(),
      amountCents: 10_000,
      netBaseCents: 10_000,
      currency: 'USD',
      isFirstPurchase: true,
      payload: {},
    },
  });
  await storeTrades(prisma, [trade('t1', '2026-03-28T23:15:00Z'), trade('t2', '2026-03-28T10:00:00Z')], {
    brandId,
    platform,
  });
  await refreshDailyStats(prisma, { range: { from: '2026-03-28', to: '2026-03-31' } });
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { brandId } });
  await prisma.trader.deleteMany({ where: { brandId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$executeRaw`DELETE FROM daily_stats WHERE brand_id = ${brandId}`;
  // The running worker may have checked this brand meanwhile
  await prisma.$executeRaw`DELETE FROM integrity_checks WHERE brand_id = ${brandId}`;
  await prisma.brand.deleteMany({ where: { id: brandId } });
  await prisma.$disconnect();
});

describe('report days in the brand’s time zone', () => {
  it('starts with UTC days', async () => {
    expect(await reportTimeZone(prisma, brandId)).toBe('UTC');
    expect(await on('2026-03-28', '2026-03-29')).toMatchObject({
      clicks: 2,
      signups: 1,
      purchases: 1,
      trades: 2,
    });
    expect(await on('2026-03-29', '2026-03-30')).toMatchObject({
      clicks: 1,
      signups: 0,
      purchases: 0,
      trades: 0,
    });
  });

  it('builds the days again when the zone changes, and says which zone they are in', async () => {
    const others = () =>
      prisma.dailyStat.aggregate({ where: { brandId: 'fb' }, _count: true, _sum: { clicks: true } });
    const before = await others();
    await zone('Europe/Berlin');
    // Until the totals are built again, everything still counts the old days
    expect(await reportTimeZone(prisma, brandId)).toBe('UTC');
    await refreshDailyStats(prisma);
    expect(await reportTimeZone(prisma, brandId)).toBe('Europe/Berlin');
    expect(await on('2026-03-28', '2026-03-29')).toMatchObject({
      clicks: 1,
      signups: 0,
      purchases: 0,
      trades: 1,
    });
    expect(await on('2026-03-29', '2026-03-30')).toMatchObject({
      clicks: 1,
      signups: 1,
      purchases: 1,
      revenueCents: 10_000,
      trades: 1,
      volumeCents: 1_000,
    });
    expect(await on('2026-03-30', '2026-03-31')).toMatchObject({ clicks: 1 });
    expect(await others()).toEqual(before);
  });

  it('equals the source rows on every day, and the rows behind a total are that day’s', async () => {
    for (const [from, to] of [
      ['2026-03-28', '2026-03-29'],
      ['2026-03-29', '2026-03-30'],
      ['2026-03-30', '2026-03-31'],
    ] as const)
      expect((await reconcile(prisma, { from, to, brandId })).differences, from).toEqual({});
    const rows = await prisma.$queryRaw<{ trades: bigint }[]>`
      SELECT trades FROM (${sourceSql('trading', { from: '2026-03-29', to: '2026-03-30', tz: 'Europe/Berlin' }, affiliateId)}) s`;
    expect(rows.map((r) => Number(r.trades))).toEqual([1]);
  });

  it('puts a late trade on its local day', async () => {
    await storeTrades(prisma, [trade('t3', '2026-03-28T23:45:00Z')], { brandId, platform });
    await refreshDailyStats(prisma);
    expect((await on('2026-03-29', '2026-03-30')).trades).toBe(2);
    expect((await reconcile(prisma, { from: '2026-03-28', to: '2026-03-31', brandId })).ok).toBe(true);
  });

  it('goes back to UTC', async () => {
    await zone('UTC');
    await refreshDailyStats(prisma);
    expect(await on('2026-03-28', '2026-03-29')).toMatchObject({ clicks: 2, signups: 1, trades: 3 });
  });
});
