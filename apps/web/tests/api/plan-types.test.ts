/**
 * P3 step 1 against the running app (SPEC COM-13, COM-14, COM-19, COM-20): CPL paid on sign-up
 * within its caps, CPC settled per day from the clicks, the high-water mark across months, formula
 * plans worked out from the partner's KPIs, recalculation and the simulator for the new types,
 * daily totals that reconcile with the commissions, and four-eyes approval of plan changes.
 * Its own partners, autumn 2026.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { formulaAmount, partnerKpis, readFormula, settlePlanPeriods } from '@fb/engine';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let manager: Staff;
let finance: Staff;
const run = randomBytes(3).toString('hex');
const source = `pt_${run}`;
const plans: string[] = [];
const runs: string[] = [];
const requests: string[] = [];
const pc = new TestClient();
type Partner = Awaited<ReturnType<typeof partner>>;
let cpl: Partner;
let cpc: Partner;
let hwm: Partner;
let formula: Partner;
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
let n = 0;
async function signup(who: Partner, day: string, country = 'GB') {
  const id = `${run}-${++n}`;
  const trader = { externalId: `tr-${id}`, country };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${id}`,
      occurredAt: at(day, 9),
      trader,
      attribution: { referralCode: who.affiliate.referralCode },
      raw: {},
    },
    ctx,
    { now: at(day, 10) },
  );
  return { id, trader };
}
async function sale(who: Partner, day: string, cents: number) {
  const { id, trader } = await signup(who, day);
  await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `o-${id}`,
      orderId: `o-${id}`,
      occurredAt: at(day, 11),
      trader,
      amountCents: cents,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: at(day, 12) },
  );
  return { id, trader };
}
async function refund(s: { id: string; trader: { externalId: string } }, day: string, cents: number) {
  await ingestEvent(
    prisma,
    {
      type: 'REFUND',
      externalId: `r-${s.id}`,
      orderId: `o-${s.id}`,
      occurredAt: at(day),
      trader: s.trader,
      amountCents: cents,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: at(day, 13) },
  );
}

async function makePlan(body: Record<string, unknown>, who: Partner | null) {
  const made = await admin.client.request('/api/admin/plans', {
    json: { name: `P3 ${body.type} ${run} ${++n}`, ...body },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  plans.push(made.body.plan.id);
  if (who)
    await prisma.planAssignment.create({
      data: { planId: made.body.plan.id, affiliateId: who.affiliate.id, effectiveFrom: at('2026-01-01') },
    });
  return made.body.plan as { id: string; version: number };
}

const sumOf = async (affiliateId: string, kind: string) =>
  (
    await prisma.commission.aggregate({
      where: { affiliateId, kind: kind as never, status: { notIn: ['REJECTED', 'CANCELLED'] } },
      _sum: { amountCents: true },
    })
  )._sum.amountCents ?? 0;

beforeAll(async () => {
  [admin, manager, finance] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('affiliate_manager'),
    signInStaff('finance'),
  ]);
  [cpl, cpc, hwm, formula] = await Promise.all([partner(), partner(), partner(), partner()]);
});

afterAll(async () => {
  // Leave approval off for every other test file
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: false } });
  const affiliateIds = [cpl, cpc, hwm, formula].map((p) => p.affiliate.id);
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
  await prisma.click.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
  await prisma.dailyStat.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.recalculationRun.deleteMany({ where: { id: { in: runs } } });
  await prisma.planChangeRequest.deleteMany({
    where: { OR: [{ id: { in: requests } }, { planId: { in: plans } }] },
  });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await cleanup();
});

describe('plan types are checked (COM-14, COM-19, COM-20)', () => {
  it('refuses a type without its amount, commission KPIs in formulas, and a high-water mark on CPA', async () => {
    const bad = async (body: Record<string, unknown>) =>
      (await admin.client.request('/api/admin/plans', { json: { name: `bad ${run}`, ...body } })).status;
    expect(await bad({ type: 'CPL' })).toBe(400);
    expect(await bad({ type: 'CPC', cpcCents: 2, caps: { perDay: 10, perMonth: 5 } })).toBe(400);
    expect(await bad({ type: 'FORMULA' })).toBe(400);
    expect(await bad({ type: 'FORMULA', formula: { expression: '10% * earnedCents' } })).toBe(400);
    expect(await bad({ type: 'FORMULA', formula: { expression: '2 * nope' } })).toBe(400);
    expect(await bad({ type: 'CPA', cpaCents: 1000, highWaterMark: true })).toBe(400);
    expect(
      await bad({
        type: 'CPC',
        cpcCents: 2,
        tiers: { kpi: 'clicks', period: 'MONTH', mode: 'RETROACTIVE', levels: [{ from: 10, cpaCents: 100 }] },
      }),
    ).toBe(400);
  });
});

describe('CPL (COM-14)', () => {
  let planId = '';
  it('pays once per qualified sign-up, up to the day cap, and only for allowed countries', async () => {
    const plan = await makePlan(
      {
        type: 'CPL',
        cplCents: 500,
        caps: { perDay: 2 },
        qualification: { blockCountries: ['US'] },
      },
      cpl,
    );
    planId = plan.id;
    await signup(cpl, '2026-11-03');
    await signup(cpl, '2026-11-03', 'US');
    await signup(cpl, '2026-11-03');
    await signup(cpl, '2026-11-03');
    await signup(cpl, '2026-11-04');
    const rows = await prisma.commission.findMany({
      where: { affiliateId: cpl.affiliate.id, kind: 'CPL' },
      include: { event: { select: { occurredAt: true } } },
      orderBy: { event: { occurredAt: 'asc' } },
    });
    // Two on the 3rd (the US sign-up does not count, the third GB one is over the cap), one on the 4th
    expect(rows.map((r) => [r.event?.occurredAt.toISOString().slice(0, 10), r.amountCents])).toEqual([
      ['2026-11-03', 500],
      ['2026-11-03', 500],
      ['2026-11-04', 500],
    ]);
    expect(rows[0]?.calc).toMatchObject({ cplCents: 500, caps: '2 a day' });
  });

  it('is recalculated when the amount changes, and shown by the simulator', async () => {
    await admin.client.request(`/api/admin/plans/${planId}`, { method: 'PATCH', json: { cplCents: 700 } });
    const preview = await finance.client.request('/api/admin/recalculations', {
      json: { fromDate: '2026-11-01T00:00:00Z', affiliate: cpl.affiliate.referralCode },
    });
    expect(preview.status).toBe(201);
    runs.push(preview.body.run.id);
    expect(preview.body.run).toMatchObject({ changes: 3, deltaCents: 600 });
    const applied = await finance.client.request(`/api/admin/recalculations/${preview.body.run.id}`, {
      json: { action: 'apply' },
    });
    expect(applied.status).toBe(200);
    expect(await sumOf(cpl.affiliate.id, 'CPL')).toBe(2100);

    const sim = await admin.client.request('/api/admin/plans/simulate', {
      json: {
        affiliate: cpl.affiliate.referralCode,
        type: 'SIGNUP',
        amountCents: 0,
        at: '2026-11-20T12:00:00Z',
      },
    });
    expect(sim.status).toBe(200);
    expect(sim.body.chain[0]).toMatchObject({
      plan: { id: planId },
      lines: [{ kind: 'CPL', amountCents: 700 }],
    });
  });
});

describe('CPC (COM-14)', () => {
  it('pays unique, non-bot clicks per ended day within the cap, and settles only the difference', async () => {
    const plan = await makePlan({ type: 'CPC', cpcCents: 2, caps: { perDay: 3 } }, cpc);
    const day = '2026-11-20';
    const click = (extra: Record<string, unknown> = {}) =>
      prisma.click.create({
        data: { affiliateId: cpc.affiliate.id, country: 'GB', createdAt: at(day, 15), ...extra },
      });
    await Promise.all([
      click(),
      click(),
      click(),
      click(),
      click(),
      click({ isBot: true, botReason: 'test' }),
      click({ isUnique: false }),
    ]);
    const settle = () => settlePlanPeriods(prisma, { planId: plan.id, periodKey: day });
    const first = await settle();
    expect(first.clicks).toEqual([
      expect.objectContaining({ affiliateId: cpc.affiliate.id, period: day, targetCents: 6, deltaCents: 6 }),
    ]);
    // Again: nothing changes
    expect((await settle()).clicks[0]).toMatchObject({ deltaCents: 0, commissionId: null });

    // The cap goes up: only the difference is written
    await admin.client.request(`/api/admin/plans/${plan.id}`, {
      method: 'PATCH',
      json: { caps: { perDay: 10 } },
    });
    expect((await settle()).clicks[0]).toMatchObject({ targetCents: 10, deltaCents: 4 });
    expect(await sumOf(cpc.affiliate.id, 'CPC')).toBe(10);

    const preview = await admin.client.request(
      `/api/admin/plans/${plan.id}/preview?affiliate=${cpc.affiliate.referralCode}&period=${day}`,
    );
    expect(preview.status).toBe(200);
    expect(preview.body.preview).toMatchObject({ kind: 'CPC', targetCents: 10, paidCents: 10 });
    expect(preview.body.preview.detail).toMatchObject({ clicks: 5, units: 5 });
    // The running day is not settled
    expect((await settlePlanPeriods(prisma, { planId: plan.id, periodKey: '2099-01-01' })).clicks).toEqual(
      [],
    );
  });
});

describe('the high-water mark (COM-19)', () => {
  it('holds back a month’s loss and takes it back from later RevShare', async () => {
    const plan = await makePlan(
      { type: 'REVSHARE', revSharePercent: 10, revShareScope: 'ALL_PURCHASES', highWaterMark: true },
      hwm,
    );
    const september = await sale(hwm, '2026-09-10', 10_000); // 1,000 RevShare
    await refund(september, '2026-10-05', 10_000); // −1,000 in October
    await sale(hwm, '2026-11-10', 15_000); // 1,500 in November
    const settle = (month: string) => settlePlanPeriods(prisma, { planId: plan.id, periodKey: month });
    expect((await settle('2026-09')).highWater).toEqual([
      expect.objectContaining({ period: '2026-09', targetCents: 0, deltaCents: 0 }),
    ]);
    expect((await settle('2026-10')).highWater[0]).toMatchObject({ targetCents: 1000, deltaCents: 1000 });
    expect((await settle('2026-11')).highWater[0]).toMatchObject({ targetCents: -1000, deltaCents: -1000 });
    // The partner keeps the peak, 1,000, plus 500 above it; nothing is taken twice
    const reversed = await prisma.commissionReversal.aggregate({
      where: { commission: { affiliateId: hwm.affiliate.id, kind: 'REVSHARE' } },
      _sum: { amountCents: true },
    });
    expect(reversed._sum.amountCents).toBe(1_000);
    const kept =
      (await sumOf(hwm.affiliate.id, 'REVSHARE')) -
      (reversed._sum.amountCents ?? 0) +
      (await sumOf(hwm.affiliate.id, 'HWM_ADJUSTMENT'));
    expect(kept).toBe(1_500);
    expect((await settle('2026-11')).highWater[0]).toMatchObject({ deltaCents: 0 });

    const preview = await admin.client.request(
      `/api/admin/plans/${plan.id}/preview?affiliate=${hwm.affiliate.id}&period=2026-11`,
    );
    expect(preview.body.preview.detail.months.slice(-3)).toEqual([
      expect.objectContaining({ key: '2026-09', adjustmentCents: 0 }),
      expect.objectContaining({ key: '2026-10', adjustmentCents: 1000 }),
      expect.objectContaining({ key: '2026-11', adjustmentCents: -1000 }),
    ]);
  });
});

describe('formula plans (COM-20)', () => {
  it('pay the formula over the partner’s KPIs for the ended month, once', async () => {
    const plan = await makePlan(
      {
        type: 'FORMULA',
        formula: { expression: '10% * revenueCents + 100 * firstPurchases', period: 'MONTH' },
      },
      formula,
    );
    await sale(formula, '2026-11-12', 20_000);
    await sale(formula, '2026-11-13', 30_000);
    await refreshDailyStats(prisma, { range: { from: '2026-11-01', to: '2026-12-01' } });
    const settled = await settlePlanPeriods(prisma, { planId: plan.id, periodKey: '2026-11' });
    const kpis = await partnerKpis(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId: formula.affiliate.id,
      from: at('2026-11-01', 0),
      to: at('2026-12-01', 0),
    });
    const f = readFormula({ expression: '10% * revenueCents + 100 * firstPurchases', period: 'MONTH' });
    const expected = f && formulaAmount(f, kpis);
    expect(expected && 'amountCents' in expected && expected.amountCents).toBeGreaterThan(0);
    expect(settled.formulas).toEqual([
      expect.objectContaining({
        affiliateId: formula.affiliate.id,
        period: '2026-11',
        targetCents: expected && 'amountCents' in expected ? expected.amountCents : -1,
      }),
    ]);
    expect(
      (await settlePlanPeriods(prisma, { planId: plan.id, periodKey: '2026-11' })).formulas[0],
    ).toMatchObject({
      deltaCents: 0,
    });
    // A formula plan pays nothing per sale
    expect(await sumOf(formula.affiliate.id, 'REVSHARE')).toBe(0);
  });
});

describe('daily totals and the partner (COM-14, COM-20)', () => {
  it('reconcile with the commissions, and the partner sees their plan in words', async () => {
    await refreshDailyStats(prisma, { range: { from: '2026-09-01', to: '2026-12-01' } });
    const totals = async (affiliateId: string) =>
      prisma.dailyStat.aggregate({
        where: { affiliateId },
        _sum: { cplCents: true, cpcCents: true, formulaCents: true, hwmCents: true },
      });
    expect(Number((await totals(cpl.affiliate.id))._sum.cplCents)).toBe(await sumOf(cpl.affiliate.id, 'CPL'));
    expect(Number((await totals(cpc.affiliate.id))._sum.cpcCents)).toBe(await sumOf(cpc.affiliate.id, 'CPC'));
    expect(Number((await totals(hwm.affiliate.id))._sum.hwmCents)).toBe(
      await sumOf(hwm.affiliate.id, 'HWM_ADJUSTMENT'),
    );
    expect(Number((await totals(formula.affiliate.id))._sum.formulaCents)).toBe(
      await sumOf(formula.affiliate.id, 'FORMULA'),
    );

    await pc.signIn(cpl.email, cpl.password);
    const me = await pc.request('/api/affiliate/profile');
    expect(me.status).toBe(200);
    expect(me.body.plan.headline).toContain('signs up');
    expect(me.body.plan.headline).toContain('2 a day');
  });
});

describe('four-eyes approval of plan changes (COM-13)', () => {
  let planId = '';
  it('is switched on by settings.manage only, and audited', async () => {
    const plan = await makePlan({ type: 'CPA', cpaCents: 5_000 }, null);
    planId = plan.id;
    const refused = await manager.client.request('/api/admin/commission-settings', {
      method: 'PATCH',
      json: { planChangeApproval: true },
    });
    expect(refused.status).toBe(403);
    const on = await admin.client.request('/api/admin/commission-settings', {
      method: 'PATCH',
      json: { planChangeApproval: true },
    });
    expect(on.status).toBe(200);
    expect(on.body.planChangeApproval).toBe(true);
    expect(
      await prisma.auditLog.count({
        where: { action: 'settings.plan_change_approval', actorId: admin.user.id },
      }),
    ).toBe(1);
  });

  it('turns a change into a request that its own author cannot approve', async () => {
    const asked = await manager.client.request(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      json: { cpaCents: 6_000 },
    });
    expect(asked.status).toBe(202);
    const id = asked.body.request.id;
    requests.push(id);
    expect(asked.body.request).toMatchObject({
      status: 'PENDING',
      action: 'UPDATE',
      mine: true,
      changes: [expect.objectContaining({ field: 'cpaCents' })],
    });
    // Nothing applied yet
    expect((await prisma.commissionPlan.findUniqueOrThrow({ where: { id: planId } })).cpaCents).toBe(5_000);
    // One request per plan at a time
    const second = await admin.client.request(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      json: { cpaCents: 6_500 },
    });
    expect(second.status).toBe(409);
    // The approvers hear of it
    expect(
      await prisma.notification.count({ where: { userId: finance.user.id, url: { contains: 'approvals' } } }),
    ).toBe(1);
    // The manager may not approve at all; the asker may not approve their own
    const self = await manager.client.request(`/api/admin/plan-changes/${id}`, {
      json: { decision: 'APPROVE' },
    });
    expect(self.status).toBe(403);
    const pending = await finance.client.request('/api/admin/plan-changes');
    expect(pending.body.requests.map((r: { id: string }) => r.id)).toContain(id);

    const ok = await finance.client.request(`/api/admin/plan-changes/${id}`, {
      json: { decision: 'APPROVE' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.plan).toMatchObject({ cpaCents: 6_000, version: 2 });
    expect(ok.body.request).toMatchObject({ status: 'APPROVED' });
    const trail = await prisma.auditLog.findFirst({ where: { action: 'plan.update', objectId: planId } });
    expect(trail?.payload).toMatchObject({ approvedRequest: id });
    expect(
      (await finance.client.request(`/api/admin/plan-changes/${id}`, { json: { decision: 'APPROVE' } }))
        .status,
    ).toBe(409);
  });

  it('refuses a request made stale by another change; rejects with a note; cancels', async () => {
    const asked = await manager.client.request(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      json: { cpaCents: 7_000 },
    });
    requests.push(asked.body.request.id);
    // A change made while approval was briefly off
    await prisma.commissionPlan.update({ where: { id: planId }, data: { version: { increment: 1 } } });
    const stale = await finance.client.request(`/api/admin/plan-changes/${asked.body.request.id}`, {
      json: { decision: 'APPROVE' },
    });
    expect(stale.status).toBe(409);
    const noNote = await finance.client.request(`/api/admin/plan-changes/${asked.body.request.id}`, {
      json: { decision: 'REJECT' },
    });
    expect(noNote.status).toBe(400);
    const rejected = await finance.client.request(`/api/admin/plan-changes/${asked.body.request.id}`, {
      json: { decision: 'REJECT', note: 'Too high for this market' },
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body.request).toMatchObject({ status: 'REJECTED', note: 'Too high for this market' });

    const created = await manager.client.request('/api/admin/plans', {
      json: { name: `P3 asked ${run}`, type: 'CPA', cpaCents: 1_000 },
    });
    expect(created.status).toBe(202);
    requests.push(created.body.request.id);
    expect(
      (
        await finance.client.request(`/api/admin/plan-changes/${created.body.request.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(403);
    const cancelled = await manager.client.request(`/api/admin/plan-changes/${created.body.request.id}`, {
      method: 'DELETE',
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.request.status).toBe('CANCELLED');
    expect(await prisma.commissionPlan.count({ where: { name: `P3 asked ${run}` } })).toBe(0);

    const off = await admin.client.request('/api/admin/commission-settings', {
      method: 'PATCH',
      json: { planChangeApproval: false },
    });
    expect(off.body.planChangeApproval).toBe(false);
    const direct = await manager.client.request(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      json: { cpaCents: 5_500 },
    });
    expect(direct.status).toBe(200);
  });
});
