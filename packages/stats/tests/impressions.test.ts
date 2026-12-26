/**
 * Banner views in the daily totals (TRK-12), against the real database: they are summed per day,
 * campaign, sub-ID and country with the clicks on the same banner, and later views of a day
 * already summed are picked up.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import { partnerTotals } from '@fb/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reconcile, refreshDailyStats } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const RANGE = { from: '2026-02-01', to: '2026-02-04' };
const day = (d: string) => new Date(`${d}T00:00:00Z`);
let userId = '';
let affiliateId = '';
let creativeId = '';
let campaignId = '';

const views = (d: string, country: string, impressions: number, updatedAt?: Date) => {
  const key = { day: day(d), affiliateId, creativeId, campaignId, s1: 'a|b', country };
  return prisma.impressionDay.upsert({
    where: { day_affiliateId_creativeId_campaignId_s1_country: key },
    create: { ...key, brandId: DEFAULT_BRAND_ID, impressions, ...(updatedAt && { updatedAt }) },
    update: { impressions, ...(updatedAt && { updatedAt }) },
  });
};

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `views.${run}@fb.test`, name: 'Views test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  userId = user.id;
  affiliateId = (
    await prisma.affiliate.create({
      data: { status: 'ACTIVE', userId, referralCode: `VW${run.toUpperCase()}` },
    })
  ).id;
  creativeId = (
    await prisma.creative.create({
      data: { name: `Views ${run}`, kind: 'BANNER', externalUrl: 'https://cdn.example.org/b.png' },
    })
  ).id;
  campaignId = (await prisma.campaign.create({ data: { affiliateId, key: `v${run}`, name: 'Views' } })).id;
  await views('2026-02-01', 'DE', 300);
  await views('2026-02-01', 'GB', 100);
  await views('2026-02-03', 'DE', 50);
  const click = { affiliateId, creativeId, campaignId, s1: 'a|b', country: 'DE' };
  const createdAt = new Date('2026-02-01T10:00:00Z');
  await prisma.click.createMany({
    data: [
      { ...click, fromBanner: true, createdAt },
      { ...click, fromBanner: true, createdAt },
      { ...click, fromBanner: true, isBot: true, createdAt },
      { ...click, createdAt },
    ],
  });
  await refreshDailyStats(prisma, { range: RANGE });
});

afterAll(async () => {
  await prisma.creative.deleteMany({ where: { id: creativeId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('impressions in the daily totals', () => {
  it('match the tracker’s counts and the clicks on the banner', async () => {
    const r = await reconcile(prisma, { ...RANGE, affiliateId });
    expect(r.differences).toEqual({});
    expect(r.aggregate).toMatchObject({ impressions: 450, bannerClicks: 2, clicks: 3, botClicks: 1 });
    const rows = await prisma.dailyStat.findMany({
      where: { affiliateId, day: day('2026-02-01') },
      orderBy: { country: 'asc' },
    });
    expect(
      rows.map((x) => [x.country, x.campaignId, x.s1, Number(x.impressions), x.clicks, x.bannerClicks]),
    ).toEqual([
      ['DE', campaignId, 'a|b', 300, 3, 2],
      ['GB', campaignId, 'a|b', 100, 0, 0],
    ]);
  });

  it('are counted the same by the engine for KPIs', async () => {
    const live = await partnerTotals(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId,
      from: day(RANGE.from),
      to: day(RANGE.to),
    });
    expect(live).toMatchObject({ impressions: 450, bannerClicks: 2, clicks: 3 });
  });

  it('are rebuilt for a day when more views are written later', async () => {
    await views('2026-02-03', 'DE', 80, new Date());
    await refreshDailyStats(prisma);
    const r = await reconcile(prisma, { ...RANGE, affiliateId });
    expect(r.differences).toEqual({});
    expect(r.aggregate.impressions).toBe(480);
  });
});
