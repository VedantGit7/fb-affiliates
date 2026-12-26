/**
 * P3 step 2 against the running app (SPEC IB-1..7): IB plans with dated versions of per-KPI
 * records (lots, volume, trades, spread, fees; per unit, percent, once per account) and master
 * levels, conditions (instrument group, stage, duration, country), assignments, daily settlement
 * that writes only differences, recalculation after a new version, the trade simulator, the
 * staff trading report and the daily totals. Its own partners and traders, November 2026.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { settleIbDays } from '@fb/engine';
import { ingestEvent, storeTrades } from '@fb/ingest';
import type { CanonicalTrade } from '@fb/platforms';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let finance: Staff;
let analyst: Staff;
const run = randomBytes(3).toString('hex');
const source = `ib_${run}`;
const pc = new TestClient();
type Partner = Awaited<ReturnType<typeof partner>>;
let sub: Partner; // the traders' partner
let m1: Partner; // their master
let m2: Partner; // the master's master
let other: Partner;
let planId = '';
let groupId = '';
const plans: string[] = [];
const groups: string[] = [];
let blockedCountry: string | null = null;
const at = (d: string, h = 12, m = 0) =>
  new Date(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
let n = 0;
async function trader(who: Partner, country = 'GB') {
  const id = `${run}-${++n}`;
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${id}`,
      occurredAt: at('2026-11-01', 9),
      trader: { externalId: `tr-${id}`, country },
      attribution: { referralCode: who.affiliate.referralCode },
      raw: {},
    },
    ctx,
    { now: at('2026-11-01', 10) },
  );
  return `tr-${id}`;
}
let currency = 'USD';
async function trade(
  traderId: string,
  account: string,
  t: {
    symbol: string;
    lots: number;
    feeCents?: number;
    spreadCents?: number;
    heldSeconds?: number;
    closed: Date;
  },
) {
  const c: CanonicalTrade = {
    externalId: `${run}-t${++n}`,
    trader: { externalId: traderId },
    tradingAccount: { externalId: `${run}-${account}` },
    symbol: t.symbol,
    side: 'BUY',
    lots: t.lots,
    notionalCents: Math.round(t.lots * 100_000 * 108),
    profitCents: 1_000,
    feeCents: t.feeCents,
    spreadCents: t.spreadCents,
    currency,
    openedAt: new Date(t.closed.getTime() - (t.heldSeconds ?? 3600) * 1000),
    closedAt: t.closed,
  };
  await storeTrades(prisma, [c], { brandId: DEFAULT_BRAND_ID, platform: source });
}
const stage = (account: string, s: 'PHASE_1' | 'PHASE_2' | 'FUNDED') =>
  prisma.tradingAccount.updateMany({
    where: { platform: source, externalId: `${run}-${account}` },
    data: { stage: s },
  });

const ib = async (affiliateId: string, level?: number, period?: string) =>
  (
    await prisma.commission.aggregate({
      where: {
        affiliateId,
        kind: 'IB',
        ...(level !== undefined && { tierLevel: level }),
        ...(period && { period }),
        status: { notIn: ['REJECTED', 'CANCELLED'] },
      },
      _sum: { amountCents: true },
    })
  )._sum.amountCents ?? 0;
const settle = (dayKey: string, affiliateId = sub.affiliate.id) =>
  settleIbDays(prisma, { brandId: DEFAULT_BRAND_ID, dayKey, affiliateId });

beforeAll(async () => {
  [admin, finance, analyst] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('finance'),
    signInStaff('analyst'),
  ]);
  [sub, m1, m2, other] = await Promise.all([partner(), partner(), partner(), partner()]);
  currency = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).baseCurrency;
  for (const [who, master] of [
    [m1, m2],
    [sub, m1],
  ] as const) {
    const r = await admin.client.request(`/api/admin/affiliates/${who.affiliate.id}/master`, {
      method: 'PUT',
      json: { masterCode: master.affiliate.referralCode, reason: 'IB test' },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
});

afterAll(async () => {
  const ids = [sub, m1, m2, other].map((p) => p.affiliate.id);
  if (blockedCountry)
    await prisma.countrySetting.deleteMany({ where: { brandId: DEFAULT_BRAND_ID, country: blockedCountry } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: ids } } });
  await prisma.dailyStat.deleteMany({ where: { affiliateId: { in: ids } } });
  await prisma.trade.deleteMany({ where: { platform: source } });
  await prisma.tradingDay.deleteMany({ where: { trader: { platform: source } } });
  await prisma.tradingAccount.deleteMany({ where: { platform: source } });
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.ibAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commission.deleteMany({ where: { ibPlanId: { in: plans } } });
  await prisma.ibPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.instrumentGroup.deleteMany({ where: { id: { in: groups } } });
  await cleanup();
});

const records = () => [
  // $8 a lot; masters $2 and $0.50
  { kpi: 'LOTS', mode: 'PER_UNIT', rate: '800', masterRates: ['200', '50'] },
  // Half the trading fees on majors
  { kpi: 'FEE', mode: 'PERCENT', rate: '50', conditions: { instrumentGroupIds: [groupId] } },
  // $25 once per funded account
  { kpi: 'TRADES', mode: 'PER_ACCOUNT', rate: '2500', conditions: { stages: ['FUNDED'] } },
  // $1 a trade held 2 minutes or more
  { kpi: 'TRADES', mode: 'PER_UNIT', rate: '100', conditions: { minDurationSeconds: 120 } },
];

describe('IB plans are checked (IB-1, IB-2, IB-3)', () => {
  it('makes an instrument group', async () => {
    const r = await admin.client.request('/api/admin/instrument-groups', {
      json: { name: `Majors ${run}`, symbols: ['eurusd', 'GBPUSD', 'EURUSD'] },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.group.symbols).toEqual(['EURUSD', 'GBPUSD']);
    groupId = r.body.group.id;
    groups.push(groupId);
  });

  it('refuses bad records, unknown groups and staff who may only view', async () => {
    const make = async (who: Staff, recs: unknown[]) =>
      (
        await who.client.request('/api/admin/ib-plans', {
          json: { name: `bad ${run}`, version: { effectiveFrom: '2026-11-01', records: recs } },
        })
      ).status;
    expect(await make(admin, [])).toBe(400);
    expect(await make(admin, [{ kpi: 'LOTS', mode: 'PERCENT', rate: '5' }])).toBe(400);
    expect(await make(admin, [{ kpi: 'LOTS', mode: 'PER_ACCOUNT', rate: '5' }])).toBe(400);
    expect(await make(admin, [{ kpi: 'FEE', mode: 'PERCENT', rate: '120' }])).toBe(400);
    expect(
      await make(admin, [
        { kpi: 'LOTS', mode: 'PER_UNIT', rate: '1', conditions: { instrumentGroupIds: ['nope'] } },
      ]),
    ).toBe(400);
    expect(await make(finance, [{ kpi: 'LOTS', mode: 'PER_UNIT', rate: '1' }])).toBe(403);
  });

  it('creates a plan with its first version, and lists it', async () => {
    const r = await admin.client.request('/api/admin/ib-plans', {
      json: {
        name: `IB ${run}`,
        holdDays: 0,
        version: { effectiveFrom: '2026-11-01T00:00:00Z', note: 'launch', records: records() },
      },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    planId = r.body.plan.id;
    plans.push(planId);
    expect(r.body.plan).toMatchObject({
      currentVersion: 1,
      headline: expect.stringContaining('$8.00 per lot'),
    });
    const list = await finance.client.request('/api/admin/ib-plans');
    expect(list.status).toBe(200);
    expect(list.body.plans.map((p: { id: string }) => p.id)).toContain(planId);
    // A group a version uses is kept
    expect(
      (await admin.client.request(`/api/admin/instrument-groups/${groupId}`, { method: 'DELETE' })).status,
    ).toBe(409);
  });
});

describe('assignments (IB-4)', () => {
  it('assigns the plan to the partner and refuses one that would overlap later', async () => {
    const r = await admin.client.request('/api/admin/ib-assignments', {
      json: {
        planId,
        target: 'affiliate',
        targetId: sub.affiliate.referralCode,
        effectiveFrom: '2026-11-01T00:00:00Z',
      },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.assignment).toMatchObject({ target: 'affiliate', affiliateId: sub.affiliate.id });
    const earlier = await admin.client.request('/api/admin/ib-assignments', {
      json: {
        planId,
        target: 'affiliate',
        targetId: sub.affiliate.id,
        effectiveFrom: '2026-10-01T00:00:00Z',
      },
    });
    expect(earlier.status).toBe(409);
    const list = await finance.client.request(`/api/admin/ib-assignments?affiliateId=${sub.affiliate.id}`);
    expect(list.body.assignments).toHaveLength(1);
  });
});

describe('daily settlement (IB-2, IB-3, IB-7)', () => {
  let traderA = '';
  it('pays the partner and two masters for a day of trades, by record', async () => {
    traderA = await trader(sub);
    const day = '2026-11-10';
    await trade(traderA, 'acc1', { symbol: 'EURUSD', lots: 1.5, feeCents: 525, closed: at(day, 10) });
    await trade(traderA, 'acc1', {
      symbol: 'XAUUSD',
      lots: 0.5,
      feeCents: 175,
      heldSeconds: 60,
      closed: at(day, 11),
    });
    await trade(traderA, 'acc2', { symbol: 'EURUSD', lots: 1, feeCents: 350, closed: at(day, 12) });
    await stage('acc1', 'FUNDED');
    // Settled through the API, from the day (a recalculation of just this partner)
    const r = await admin.client.request('/api/admin/ib-settlement', {
      json: { from: day, affiliateId: sub.affiliate.id, dryRun: false },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // Lots 3 × $8 = 2400; fees on majors (525 + 350) × 50% = 437.5; funded acc1 once 2500;
    // trades held ≥ 2 min: 2 × 100 = 200. 5537.5 → 5538
    expect(await ib(sub.affiliate.id, 0, day)).toBe(5538);
    expect(await ib(m1.affiliate.id, 1, day)).toBe(600);
    expect(await ib(m2.affiliate.id, 2, day)).toBe(150);
    const row = await prisma.commission.findFirstOrThrow({
      where: { affiliateId: sub.affiliate.id, kind: 'IB', period: day },
    });
    expect(row).toMatchObject({
      ibPlanId: planId,
      planVersion: 1,
      tierLevel: 0,
      status: 'READY',
      planId: null,
    });
    const calc = row.calc as { trades: number; records: { record: number; cents: number }[] };
    expect(calc.trades).toBe(3);
    expect(calc.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ record: 1, cents: 2400 }),
        expect.objectContaining({ record: 2, cents: 437.5 }),
        expect.objectContaining({ record: 3, cents: 2500 }),
        expect.objectContaining({ record: 4, cents: 200 }),
      ]),
    );
    const master = await prisma.commission.findFirstOrThrow({
      where: { affiliateId: m1.affiliate.id, kind: 'IB', period: day },
    });
    expect(master.sourceAffiliateId).toBe(sub.affiliate.id);
  });

  it('changes nothing when run again, and pays only the difference for a late trade', async () => {
    const day = '2026-11-10';
    expect((await settle(day)).filter((s) => s.deltaCents !== 0)).toHaveLength(0);
    await trade(traderA, 'acc1', { symbol: 'EURUSD', lots: 1, feeCents: 350, closed: at(day, 15) });
    const again = await settle(day);
    // $8 + 50% of 350 + $1 (the account was paid once already)
    expect(again.find((s) => s.level === 0)).toMatchObject({ deltaCents: 1075 });
    expect(await ib(sub.affiliate.id, 0, day)).toBe(6613);
    expect(
      await prisma.commission.count({ where: { affiliateId: sub.affiliate.id, kind: 'IB', period: day } }),
    ).toBe(2);
  });

  it('pays an account once only, also on a later day', async () => {
    const day = '2026-11-11';
    await trade(traderA, 'acc1', { symbol: 'EURUSD', lots: 1, feeCents: 350, closed: at(day, 10) });
    await settle(day);
    expect(await ib(sub.affiliate.id, 0, day)).toBe(800 + 175 + 100);
  });

  it('leaves out traders from a blocked country', async () => {
    const used = new Set(
      (
        await prisma.countrySetting.findMany({
          where: { brandId: DEFAULT_BRAND_ID },
          select: { country: true },
        })
      ).map((c) => c.country),
    );
    blockedCountry = ['ZW', 'ZM', 'YE', 'VU'].find((c) => !used.has(c)) ?? null;
    if (!blockedCountry) return;
    const t = await trader(sub, blockedCountry);
    await prisma.countrySetting.create({
      data: { brandId: DEFAULT_BRAND_ID, country: blockedCountry, tradersBlocked: true },
    });
    const day = '2026-11-12';
    await trade(t, 'acc3', { symbol: 'EURUSD', lots: 5, closed: at(day, 10) });
    await settle(day);
    expect(await ib(sub.affiliate.id, 0, day)).toBe(0);
  });
});

describe('versions and recalculation (IB-1)', () => {
  it('adds a version from a past date and settles the days again from it', async () => {
    const recs = records();
    recs[0] = { kpi: 'LOTS', mode: 'PER_UNIT', rate: '1000', masterRates: ['200', '50'] };
    const r = await admin.client.request(`/api/admin/ib-plans/${planId}/versions`, {
      json: { effectiveFrom: '2026-11-11T00:00:00Z', note: '$10 a lot', records: recs },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ version: 2, recalculateFrom: '2026-11-11' });
    const preview = await admin.client.request('/api/admin/ib-settlement', {
      json: { from: '2026-11-10', affiliateId: sub.affiliate.id },
    });
    expect(preview.body).toMatchObject({ dryRun: true, changed: 1, deltaCents: 200 });
    await admin.client.request('/api/admin/ib-settlement', {
      json: { from: '2026-11-10', affiliateId: sub.affiliate.id, dryRun: false },
    });
    // Nov 10 stays on version 1; Nov 11 is paid $10 a lot now
    expect(await ib(sub.affiliate.id, 0, '2026-11-10')).toBe(6613);
    expect(await ib(sub.affiliate.id, 0, '2026-11-11')).toBe(1275);
    const latest = await prisma.commission.findFirstOrThrow({
      where: { affiliateId: sub.affiliate.id, period: '2026-11-11', kind: 'IB' },
      orderBy: { createdAt: 'desc' },
    });
    expect(latest).toMatchObject({ amountCents: 200, planVersion: 2 });
  });

  it('refuses a settlement by staff without commissions.adjust', async () => {
    const r = await analyst.client.request('/api/admin/ib-settlement', { json: { from: '2026-11-10' } });
    expect(r.status).toBe(403);
  });
});

describe('the trade simulator (IB-5)', () => {
  it('shows what each level earns, and why trades are not paid', async () => {
    const r = await finance.client.request(`/api/admin/ib-plans/${planId}/simulate`, {
      json: {
        affiliate: sub.affiliate.referralCode,
        at: '2026-11-20T12:00:00Z',
        trades: [
          { symbol: 'EURUSD', lots: 2, feeCents: 700, stage: 'FUNDED', durationSeconds: 600 },
          { symbol: 'XAUUSD', lots: 1, feeCents: 300, stage: 'PHASE_1', durationSeconds: 30, account: 'B' },
        ],
      },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.plan).toMatchObject({ version: 2 });
    // Partner: 3 lots × $10 + 50% of 700 + $25 + $1 = 3000 + 350 + 2500 + 100
    expect(r.body.levels.map((l: { cents: number }) => l.cents)).toEqual([5950, 600, 150]);
    expect(r.body.levels[1].affiliate.referralCode).toBe(m1.affiliate.referralCode);
    expect(r.body.totalCents).toBe(6700);
    expect(r.body.skipped.map((s: { reason: string }) => s.reason)).toEqual(
      expect.arrayContaining([expect.stringContaining('XAUUSD is not in the instrument groups')]),
    );
  });
});

describe('reports and the partner (IB-6, IB-7)', () => {
  it('shows the trades by symbol and account for staff, and as a CSV', async () => {
    const q = `from=2026-11-10&to=2026-11-12&partner=${sub.affiliate.referralCode}`;
    const bySymbol = await finance.client.request(`/api/admin/reports/trading?by=symbol&${q}`);
    expect(bySymbol.status, JSON.stringify(bySymbol.body)).toBe(200);
    const eur = bySymbol.body.rows.find((r: { label: string }) => r.label === 'EURUSD');
    // 1.5 + 1 + 1 + 1 lots, and 5 on the blocked trader's account (still a trade)
    expect(eur).toMatchObject({ trades: blockedCountry ? 5 : 4, feeCents: 525 + 350 + 350 + 350 });
    const byAccount = await finance.client.request(`/api/admin/reports/trading?by=account&${q}`);
    expect(byAccount.body.rows.map((r: { label: string }) => r.label)).toEqual(
      expect.arrayContaining([`${run}-acc1`, `${run}-acc2`]),
    );
    const csv = await finance.client.request(`/api/admin/reports/trading?by=trader&${q}&format=csv`);
    expect(csv.status).toBe(200);
    expect(String(csv.body)).toContain('trader,detail,trades');
  });

  it('adds IB commissions to the daily totals', async () => {
    await refreshDailyStats(prisma, { range: { from: '2026-11-10', to: '2026-11-13' } });
    const totals = await prisma.dailyStat.aggregate({
      where: { affiliateId: sub.affiliate.id },
      _sum: { ibCents: true },
    });
    expect(Number(totals._sum.ibCents)).toBe(await ib(sub.affiliate.id, 0));
  });

  it('shows the partner their IB plan on the dashboard', async () => {
    await pc.signIn(sub.email, sub.password);
    const d = await pc.request('/api/affiliate/dashboard');
    expect(d.status).toBe(200);
    expect(d.body.ibPlan).toMatchObject({
      name: `IB ${run}`,
      headline: expect.stringContaining('$10.00 per lot'),
    });
    const o = new TestClient();
    await o.signIn(other.email, other.password);
    expect((await o.request('/api/affiliate/dashboard')).body.ibPlan).toBeNull();
  });
});

describe('archiving (IB-1)', () => {
  it('ends the assignments and keeps earlier days as paid', async () => {
    const r = await admin.client.request(`/api/admin/ib-plans/${planId}`, {
      method: 'PATCH',
      json: { status: 'ARCHIVED' },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.assignmentsEnded).toBe(1);
    const a = await prisma.ibAssignment.findFirstOrThrow({ where: { planId } });
    expect(a.effectiveTo).not.toBeNull();
    // A recalculation of November changes nothing: those trades were under the assignment
    const again = await settleIbDays(prisma, {
      brandId: DEFAULT_BRAND_ID,
      from: at('2026-11-10', 0),
      affiliateId: sub.affiliate.id,
      dryRun: true,
    });
    expect(again.filter((s) => s.deltaCents !== 0)).toEqual([]);
    expect(
      (
        await admin.client.request(`/api/admin/ib-plans/${planId}/versions`, {
          json: { effectiveFrom: '2026-12-01', records: records() },
        })
      ).status,
    ).toBe(409);
  });
});
