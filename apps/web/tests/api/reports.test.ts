/**
 * Reports through the running app (SPEC REP-1, REP-2, REP-3, REP-6, REP-7, PRT-6): totals from the
 * daily aggregates, grouped, filtered and sorted; CSV export and its permission; the rows behind
 * a number; "refresh now"; the partner's own reports; Refferq's old report endpoints retired.
 * Each run uses its own partners, in April 2026.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let analyst: Staff;
let marketing: Staff;
const run = randomBytes(3).toString('hex');
const source = `rep_${run}`;
const APRIL = 'period=custom&from=2026-04-01&to=2026-04-30';
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;
let campaignId = '';
const pc = new TestClient();

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

type Row = { keys: Record<string, string>; labels: Record<string, string>; values: Record<string, number> };

beforeAll(async () => {
  [analyst, marketing] = await Promise.all([signInStaff('analyst'), signInStaff('marketing')]);
  [a, b] = await Promise.all([partner(), partner()]);
  campaignId = (
    await prisma.campaign.create({
      data: { affiliateId: a.affiliate.id, key: `spring${run}`, name: 'Spring' },
    })
  ).id;
  // A: three clicks on 10 April (banner, GB) and one on 11 April (US); B: two clicks on 10 April
  const first = await prisma.click.create({
    data: {
      affiliateId: a.affiliate.id,
      campaignId,
      s1: 'banner',
      country: 'GB',
      createdAt: at('2026-04-10', 9),
    },
  });
  await prisma.click.createMany({
    data: [
      {
        affiliateId: a.affiliate.id,
        campaignId,
        s1: 'banner',
        country: 'GB',
        createdAt: at('2026-04-10', 10),
      },
      {
        affiliateId: a.affiliate.id,
        campaignId,
        s1: 'banner',
        country: 'GB',
        createdAt: at('2026-04-10', 11),
      },
      { affiliateId: a.affiliate.id, country: 'US', createdAt: at('2026-04-11', 9) },
      { affiliateId: b.affiliate.id, createdAt: at('2026-04-10', 9) },
      { affiliateId: b.affiliate.id, createdAt: at('2026-04-10', 10) },
    ],
  });
  // A trader from A's first click signs up on 10 April and buys a $200 challenge on 11 April
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${run}`, country: 'DE' };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${run}`,
      occurredAt: at('2026-04-10', 13),
      trader,
      attribution: { clickId: first.id },
      raw: {},
    },
    ctx,
    { now: at('2026-04-10', 14) },
  );
  await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `o-${run}`,
      orderId: `o-${run}`,
      occurredAt: at('2026-04-11', 12),
      trader,
      amountCents: 20_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: at('2026-04-11', 13) },
  );
  await refreshDailyStats(prisma, { range: { from: '2026-04-01', to: '2026-05-01' } });
  await pc.signIn(a.email, a.password);
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
});

const both = () => `affiliate=${a.affiliate.id},${b.affiliate.id}`;

describe('staff reports (REP-1, REP-3)', () => {
  it('totals each partner, sorted by clicks, with the totals of every row', async () => {
    const res = await analyst.client.request(`/api/admin/reports?report=affiliates&${APRIL}&${both()}`);
    expect(res.status).toBe(200);
    expect(res.body.groupBy).toEqual(['affiliate']);
    const rows: Row[] = res.body.rows;
    expect(rows.map((r) => r.keys.affiliate)).toEqual([a.affiliate.id, b.affiliate.id]);
    expect(rows[0].values).toMatchObject({
      clicks: 4,
      uniqueClicks: 4,
      signups: 1,
      purchases: 1,
      netRevenueCents: 20_000,
    });
    expect(rows[0].values.commissionCents).toBeGreaterThan(0);
    expect(rows[0].labels.affiliate).toContain(a.affiliate.referralCode);
    expect(rows[1].values).toMatchObject({ clicks: 2, signups: 0 });
    expect(res.body.totals).toMatchObject({ clicks: 6, signups: 1, netRevenueCents: 20_000 });
    expect(res.body.total).toBe(2);
    expect(res.body.freshness.asOf).toBeTruthy();
  });

  it('groups by day, sorts as asked and filters by country', async () => {
    const res = await analyst.client.request(
      `/api/admin/reports?groupBy=day&${APRIL}&affiliate=${a.affiliate.id}&sort=day&dir=asc`,
    );
    expect(res.body.rows.map((r: Row) => [r.keys.day, r.values.clicks])).toEqual([
      ['2026-04-10', 3],
      ['2026-04-11', 1],
    ]);
    const gb = await analyst.client.request(
      `/api/admin/reports?groupBy=day&${APRIL}&affiliate=${a.affiliate.id}&country=gb`,
    );
    expect(gb.body.totals.clicks).toBe(3);
  });

  it('keeps the campaign and sub-ID of the click, the sale and the sign-up', async () => {
    const res = await analyst.client.request(
      `/api/admin/reports?groupBy=campaign,s1&${APRIL}&affiliate=${a.affiliate.id}&sort=clicks`,
    );
    const rows: Row[] = res.body.rows;
    const spring = rows.find((r) => r.keys.campaign === campaignId);
    expect(spring?.labels.campaign).toContain('Spring');
    expect(spring?.values).toMatchObject({ clicks: 3, signups: 1, purchases: 1, netRevenueCents: 20_000 });
    expect(rows.find((r) => r.keys.campaign !== campaignId)?.values.clicks).toBe(1);
  });

  it('refuses a grouping it does not know', async () => {
    expect((await analyst.client.request('/api/admin/reports?groupBy=bogus')).status).toBe(400);
  });

  it('exports CSV for staff who may export, and logs it', async () => {
    const csv = await analyst.client.request(
      `/api/admin/reports?report=affiliates&${APRIL}&${both()}&format=csv`,
    );
    expect(csv.status).toBe(200);
    const lines = String(csv.body).trim().split(/\r?\n/);
    expect(lines[0]).toMatch(/^affiliate,affiliate_id,Clicks/);
    // The header, a line per partner and the totals
    expect(lines).toHaveLength(4);
    expect(lines[3]).toMatch(/^Total/);
    expect(
      await prisma.auditLog.count({ where: { actorId: analyst.user.id, action: 'report.export' } }),
    ).toBeGreaterThanOrEqual(1);
    // Marketing can see reports but not export them
    expect((await marketing.client.request(`/api/admin/reports?${APRIL}`)).status).toBe(200);
    expect((await marketing.client.request(`/api/admin/reports?${APRIL}&format=csv`)).status).toBe(403);
    expect(
      (await marketing.client.request(`/api/admin/reports/drill?${APRIL}&list=clicks&format=csv`)).status,
    ).toBe(403);
  });
});

describe('drill down (REP-1)', () => {
  it('lists the rows behind a number, with the same filters', async () => {
    const clicks = await analyst.client.request(
      `/api/admin/reports/drill?measure=clicks&${APRIL}&affiliate=${a.affiliate.id}`,
    );
    expect(clicks.status).toBe(200);
    expect(clicks.body.source).toBe('clicks');
    expect(clicks.body.total).toBe(4);
    const sales = await analyst.client.request(
      `/api/admin/reports/drill?measure=netRevenueCents&${APRIL}&affiliate=${a.affiliate.id}`,
    );
    expect(sales.body.source).toBe('events');
    expect(sales.body.total).toBe(1);
    const commission = await analyst.client.request(
      `/api/admin/reports/drill?measure=commissionCents&${APRIL}&affiliate=${a.affiliate.id}`,
    );
    expect(commission.body.total).toBe(1);
  });

  it('gives the Traders list with each trader’s purchases', async () => {
    const res = await analyst.client.request(`/api/admin/reports/drill?list=signups&${APRIL}&${both()}`);
    expect(res.body.total).toBe(1);
    expect(res.body.rows[0]).toMatchObject({ purchases: 1, campaign: `spring${run}` });
    const csv = await analyst.client.request(
      `/api/admin/reports/drill?list=clicks&${APRIL}&${both()}&format=csv`,
    );
    expect(csv.status).toBe(200);
    expect(String(csv.body).trim().split(/\r?\n/)).toHaveLength(7);
  });
});

describe('freshness (REP-7)', () => {
  it('brings the totals up to date on request, not twice in a row', async () => {
    await prisma.click.create({ data: { affiliateId: b.affiliate.id } });
    // Past the 15-second cooldown left by the refresh in beforeAll
    await prisma.statsState.update({
      where: { id: 'daily_stats' },
      data: { lastRunAt: new Date(Date.now() - 60_000) },
    });
    const first = await analyst.client.request('/api/admin/reports/refresh', { method: 'POST' });
    expect(first.status).toBe(200);
    expect(first.body.refreshed).toBe(true);
    expect(first.body.freshness.asOf).toBeTruthy();
    const again = await analyst.client.request('/api/admin/reports/refresh', { method: 'POST' });
    expect(again.body.refreshed).toBe(false);
    const today = await analyst.client.request(`/api/admin/reports?period=7d&affiliate=${b.affiliate.id}`);
    expect(today.body.totals.clicks).toBe(1);
  });
});

describe('partner reports (PRT-6)', () => {
  it('shows the partner only their own rows and partner measures', async () => {
    const res = await pc.request(
      `/api/affiliate/reports?groupBy=affiliate&measures=clicks,botClicks,commissionCents&${APRIL}&affiliate=${b.affiliate.id}`,
    );
    expect(res.status).toBe(200);
    // Grouping by partner is not offered to partners: back to the default, by day
    expect(res.body.groupBy).toEqual(['day']);
    expect(res.body.measures).toEqual(['clicks', 'commissionCents']);
    expect(res.body.totals.clicks).toBe(4);
    expect(Object.keys(res.body.freshness)).toEqual(['asOf']);
  });

  it('gives campaigns, but not the staff-only reports', async () => {
    const res = await pc.request(`/api/affiliate/reports?report=campaigns&${APRIL}`);
    expect(res.body.rows.find((r: Row) => r.keys.campaign === campaignId)?.values.clicks).toBe(3);
    const staffOnly = await pc.request(`/api/affiliate/reports?report=affiliates&${APRIL}`);
    expect(staffOnly.body.report).toBeNull();
    const csv = await pc.request(`/api/affiliate/reports?report=daily&${APRIL}&format=csv`);
    expect(csv.status).toBe(200);
  });

  it('keeps partners out of the staff reports', async () => {
    expect((await pc.request(`/api/admin/reports?${APRIL}`)).status).toBe(403);
    expect((await pc.request(`/api/admin/reports/drill?list=clicks&${APRIL}`)).status).toBe(403);
    expect((await pc.request('/api/admin/reports/refresh', { method: 'POST' })).status).toBe(403);
  });
});

describe('dashboards read the aggregates', () => {
  it('give the partner the same April totals and when the data is as of', async () => {
    const res = await pc.request('/api/affiliate/dashboard?period=custom&from=2026-04-01&to=2026-04-30');
    expect(res.status).toBe(200);
    expect(res.body.kpis).toMatchObject({ clicks: 4, signups: 1, netRevenueCents: 20_000 });
    expect(res.body.freshness.asOf).toBeTruthy();
  });
});

describe('Refferq report endpoints', () => {
  it('answer 410 Gone where retired, after the permission check', async () => {
    expect((await analyst.client.request('/api/admin/saved-reports')).status).toBe(410);
    expect((await analyst.client.request('/api/admin/reports/email', { json: {} })).status).toBe(410);
    expect((await pc.request('/api/admin/saved-reports')).status).toBe(403);
    // Scheduled reports and cohorts are real since step 2.13 (reports-depth.test.ts)
    expect((await analyst.client.request('/api/admin/scheduled-reports')).status).toBe(200);
    expect((await analyst.client.request('/api/admin/reports/cohort')).status).toBe(200);
  });
});
