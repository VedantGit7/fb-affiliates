/**
 * The KPI dictionary and plan engine v2 against the running app (SPEC COM-16, COM-17, COM-18):
 * formula KPIs checked as a set (unknown KPIs, loops, KPIs in use), the live preview, plans with
 * milestone bonuses, net-revenue options and partner KPI rules, and formula KPIs as report
 * columns for staff and (when marked for partners) for partners. Its own partners, May 2026.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let marketing: Staff;
let analyst: Staff;
const run = randomBytes(3).toString('hex');
const source = `kpi_${run}`;
const MAY = 'period=custom&from=2026-05-01&to=2026-05-31';
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
// Keys for this run's formula KPIs
const k = {
  perBuy: `perBuy${run}`,
  staffOnly: `staffOnly${run}`,
  base: `base${run}`,
  uses: `uses${run}`,
  loop: `loop${run}`,
};
const plans: string[] = [];
const pc = new TestClient();
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

const kpi = (key: string, formula: string, extra: Record<string, unknown> = {}) => ({
  key,
  label: `Test ${key}`,
  kind: 'money',
  formula,
  ...extra,
});

beforeAll(async () => {
  [admin, marketing, analyst] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('marketing'),
    signInStaff('analyst'),
  ]);
  [a, b] = await Promise.all([partner(), partner()]);
  // A sells $100 and $300 and refunds the $100; B sells $50
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const sale = async (who: typeof a, day: string, cents: number, id: string) => {
    const trader = { externalId: `tr-${id}-${run}` };
    await ingestEvent(
      prisma,
      {
        type: 'SIGNUP',
        externalId: `su-${id}-${run}`,
        occurredAt: at(day, 9),
        trader,
        attribution: { referralCode: who.affiliate.referralCode },
        raw: {},
      },
      ctx,
      { now: at(day, 10) },
    );
    await ingestEvent(
      prisma,
      {
        type: 'PURCHASE',
        externalId: `o-${id}-${run}`,
        orderId: `o-${id}-${run}`,
        occurredAt: at(day, 11),
        trader,
        amountCents: cents,
        currency: 'USD',
        raw: {},
      },
      ctx,
      { now: at(day, 12) },
    );
    return trader;
  };
  const t1 = await sale(a, '2026-05-04', 10_000, 'a1');
  await sale(a, '2026-05-05', 30_000, 'a2');
  await sale(b, '2026-05-05', 5_000, 'b1');
  await ingestEvent(
    prisma,
    {
      type: 'REFUND',
      externalId: `r-a1-${run}`,
      orderId: `o-a1-${run}`,
      occurredAt: at('2026-05-06'),
      trader: t1,
      amountCents: 10_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: at('2026-05-06', 13) },
  );
  await refreshDailyStats(prisma, { range: { from: '2026-05-01', to: '2026-06-01' } });
  await pc.signIn(a.email, a.password);
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commission.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.kpiDefinition.deleteMany({ where: { key: { in: Object.values(k) } } });
  await cleanup();
});

describe('the KPI dictionary (COM-16)', () => {
  it('lists the built-in KPIs; staff with plans.view can read it, only plans.manage can change it', async () => {
    const list = await marketing.client.request('/api/admin/kpis');
    expect(list.status).toBe(200);
    const keys = list.body.builtin.map((x: { key: string }) => x.key);
    expect(keys).toEqual(expect.arrayContaining(['clicks', 'refundRate', 'passRate', 'milestoneCents']));
    expect((await marketing.client.request('/api/admin/kpis', { json: kpi(k.base, '1') })).status).toBe(403);
    expect((await analyst.client.request('/api/admin/kpis')).status).toBe(200);
    expect((await analyst.client.request('/api/admin/kpis', { json: kpi(k.base, '1') })).status).toBe(403);
    expect((await pc.request('/api/admin/kpis')).status).toBe(403);
  });

  it('adds formula KPIs and refuses built-in keys, taken keys, unknown KPIs, loops and bad formulas', async () => {
    const made = await admin.client.request('/api/admin/kpis', {
      json: kpi(k.perBuy, '(revenueCents - refundCents) / purchases', { partner: true }),
    });
    expect(made.status).toBe(201);
    expect(made.body.kpi).toMatchObject({ key: k.perBuy, kind: 'money', partner: true, source: 'formula' });
    expect(
      (await admin.client.request('/api/admin/kpis', { json: kpi(k.staffOnly, 'purchases * 2') })).status,
    ).toBe(201);

    const clash = await admin.client.request('/api/admin/kpis', { json: kpi('clicks', '1') });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatch(/built-in/);
    expect((await admin.client.request('/api/admin/kpis', { json: kpi(k.perBuy, '1') })).status).toBe(409);

    const unknown = await admin.client.request('/api/admin/kpis', { json: kpi(k.base, 'clickz + 1') });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('unknown KPI "clickz"');
    const self = await admin.client.request('/api/admin/kpis', { json: kpi(k.loop, `${k.loop} + 1`) });
    expect(self.status).toBe(400);
    expect(self.body.error).toMatch(/uses itself/);
    const bad = await admin.client.request('/api/admin/kpis', { json: kpi(k.loop, 'clicks ^ 2') });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/not allowed/);
    const badKey = await admin.client.request('/api/admin/kpis', { json: kpi('Bad-Key', '1') });
    expect(badKey.status).toBe(400);
    expect(badKey.body.field).toBe('key');

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'kpi.created', objectId: made.body.kpi.id },
    });
    expect(audit).toBeTruthy();
  });

  it('previews a formula on the last 30 days and says where it is wrong', async () => {
    const ok = await admin.client.request('/api/admin/kpis/preview', {
      json: { formula: `${k.perBuy} * 2 + max(clicks, 1)` },
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, refs: [k.perBuy, 'clicks'] });
    expect(typeof ok.body.value).toBe('number');
    const wrong = await admin.client.request('/api/admin/kpis/preview', { json: { formula: '1 +' } });
    expect(wrong.body).toMatchObject({ ok: false, error: 'the formula ends too early', at: 3 });
    const own = await admin.client.request('/api/admin/kpis/preview', {
      json: { formula: `${k.perBuy} + 1`, key: k.perBuy },
    });
    expect(own.body.ok).toBe(false);
    expect(own.body.error).toMatch(/uses itself/);
  });

  it('will not break a KPI another KPI uses, nor archive one a plan uses', async () => {
    const base = await admin.client.request('/api/admin/kpis', { json: kpi(k.base, 'revenueCents') });
    const uses = await admin.client.request('/api/admin/kpis', { json: kpi(k.uses, `${k.base} * 10%`) });
    expect(uses.status).toBe(201);
    const id = base.body.kpi.id;

    // Changing base to use "uses" would make a loop
    const loop = await admin.client.request(`/api/admin/kpis/${id}`, {
      method: 'PATCH',
      json: { formula: `${k.uses} + 1` },
    });
    expect(loop.status).toBe(400);
    expect(loop.body.error).toMatch(/uses itself/);
    const archive = await admin.client.request(`/api/admin/kpis/${id}`, {
      method: 'PATCH',
      json: { status: 'ARCHIVED' },
    });
    expect(archive.status).toBe(409);
    expect(archive.body.error).toMatch(/Another KPI uses this one/);
    const edit = await admin.client.request(`/api/admin/kpis/${id}`, {
      method: 'PATCH',
      json: { formula: 'revenueCents - refundCents', label: 'Net sales' },
    });
    expect(edit.status).toBe(200);
    expect(edit.body.kpi).toMatchObject({ formula: 'revenueCents - refundCents', label: 'Net sales' });

    const listed = await admin.client.request('/api/admin/kpis');
    const row = listed.body.formulas.find((f: { key: string }) => f.key === k.base);
    expect(row).toMatchObject({ problem: null, usedBy: [`KPI ${k.uses}`] });

    // Archive "uses" first, then base can go, and come back
    expect(
      (
        await admin.client.request(`/api/admin/kpis/${uses.body.kpi.id}`, {
          method: 'PATCH',
          json: { status: 'ARCHIVED' },
        })
      ).status,
    ).toBe(200);
    for (const status of ['ARCHIVED', 'ACTIVE'])
      expect(
        (await admin.client.request(`/api/admin/kpis/${id}`, { method: 'PATCH', json: { status } })).status,
      ).toBe(200);
  });
});

describe('plans v2 (COM-17, COM-18)', () => {
  const revshare = {
    name: `Net ${run}`,
    type: 'REVSHARE',
    revSharePercent: 10,
    revShareScope: 'ALL_PURCHASES',
    holdDays: 0,
  };

  it('saves net revenue options, milestone bonuses and partner KPI rules', async () => {
    const res = await admin.client.request('/api/admin/plans', {
      json: {
        ...revshare,
        deductTraderPayouts: true,
        deductPaymentFees: true,
        paymentFeePercent: 3.5,
        milestones: [
          { event: 'CHALLENGE_PASSED', stage: 'PHASE_1', amountCents: 2_000 },
          { event: 'FUNDED', amountCents: 5_000, oncePerTrader: false },
        ],
        qualification: { partnerKpis: [{ kpi: k.perBuy, min: 5_000, days: 30 }] },
      },
    });
    expect(res.status).toBe(201);
    plans.push(res.body.plan.id);
    expect(res.body.plan).toMatchObject({
      deductTraderPayouts: true,
      deductPaymentFees: true,
      paymentFeePercent: 3.5,
      milestones: [
        { event: 'CHALLENGE_PASSED', stage: 'PHASE_1', amountCents: 2_000, oncePerTrader: true },
        { event: 'FUNDED', amountCents: 5_000, oncePerTrader: false },
      ],
      qualification: { partnerKpis: [{ kpi: k.perBuy, min: 5_000, days: 30 }] },
    });

    // The KPI is now in use
    const id = (await prisma.kpiDefinition.findFirstOrThrow({ where: { key: k.perBuy } })).id;
    const archive = await admin.client.request(`/api/admin/kpis/${id}`, {
      method: 'PATCH',
      json: { status: 'ARCHIVED' },
    });
    expect(archive.status).toBe(409);
    expect(archive.body.error).toMatch(/uses this KPI/);

    // A change keeps them, and can take them away
    const changed = await admin.client.request(`/api/admin/plans/${res.body.plan.id}`, {
      method: 'PATCH',
      json: { deductPaymentFees: false, milestones: [] },
    });
    expect(changed.status).toBe(200);
    expect(changed.body.plan).toMatchObject({
      deductTraderPayouts: true,
      deductPaymentFees: false,
      milestones: [],
    });
  });

  it('refuses unknown KPIs, bad rules and duplicate milestones; CPA plans take nothing off', async () => {
    const unknown = await admin.client.request('/api/admin/plans', {
      json: {
        ...revshare,
        name: `Bad ${run}`,
        qualification: { partnerKpis: [{ kpi: 'nope', min: 1, days: 30 }] },
      },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toMatch(/unknown KPI “nope”/);
    const noBound = await admin.client.request('/api/admin/plans', {
      json: {
        ...revshare,
        name: `Bad ${run}`,
        qualification: { partnerKpis: [{ kpi: 'clicks', days: 30 }] },
      },
    });
    expect(noBound.status).toBe(400);
    const twice = await admin.client.request('/api/admin/plans', {
      json: {
        ...revshare,
        name: `Bad ${run}`,
        milestones: [
          { event: 'FUNDED', amountCents: 1_000 },
          { event: 'FUNDED', amountCents: 2_000 },
        ],
      },
    });
    expect(twice.status).toBe(400);
    const fee = await admin.client.request('/api/admin/plans', {
      json: { ...revshare, name: `Bad ${run}`, deductPaymentFees: true, paymentFeePercent: 120 },
    });
    expect(fee.status).toBe(400);

    const cpa = await admin.client.request('/api/admin/plans', {
      json: {
        name: `CPA ${run}`,
        type: 'CPA',
        cpaCents: 2_000,
        holdDays: 0,
        deductTraderPayouts: true,
        deductPaymentFees: true,
        paymentFeePercent: 3,
        milestones: [{ event: 'FUNDED', amountCents: 1_000 }],
      },
    });
    expect(cpa.status).toBe(201);
    plans.push(cpa.body.plan.id);
    expect(cpa.body.plan).toMatchObject({
      deductTraderPayouts: false,
      deductPaymentFees: false,
      paymentFeePercent: null,
      milestones: [{ event: 'FUNDED', amountCents: 1_000 }],
    });
  });
});

describe('formula KPIs in reports', () => {
  const both = () => `affiliate=${a.affiliate.id},${b.affiliate.id}`;

  it('are columns staff can sort by, with totals worked out from the summed measures', async () => {
    const q = `groupBy=affiliate&measures=purchases,refundRate,${k.perBuy},${k.staffOnly}&${MAY}&${both()}`;
    const desc = await admin.client.request(`/api/admin/reports?${q}&sort=${k.perBuy}&dir=desc`);
    expect(desc.status).toBe(200);
    expect(desc.body.measures).toEqual(['purchases', 'refundRate', k.perBuy, k.staffOnly]);
    expect(desc.body.kpis.map((x: { key: string }) => x.key)).toEqual(
      expect.arrayContaining([k.perBuy, k.staffOnly]),
    );
    const rows = desc.body.rows as { keys: Record<string, string>; values: Record<string, number | null> }[];
    expect(rows.map((r) => r.keys.affiliate)).toEqual([a.affiliate.id, b.affiliate.id]);
    expect(rows[0].values).toMatchObject({
      purchases: 2,
      refundRate: 0.5,
      [k.perBuy]: 15_000,
      [k.staffOnly]: 4,
    });
    expect(rows[1].values).toMatchObject({ purchases: 1, [k.perBuy]: 5_000, [k.staffOnly]: 2 });
    expect(desc.body.totals[k.perBuy]).toBeCloseTo(35_000 / 3);

    const asc = await admin.client.request(`/api/admin/reports?${q}&sort=${k.perBuy}&dir=asc`);
    expect(asc.body.rows.map((r: { keys: Record<string, string> }) => r.keys.affiliate)).toEqual([
      b.affiliate.id,
      a.affiliate.id,
    ]);

    const csv = await admin.client.request(`/api/admin/reports?${q}&format=csv`);
    expect(csv.status).toBe(200);
    expect(String(csv.body)).toContain(`Test ${k.perBuy}`);
  });

  it('show partners only the KPIs marked for partners', async () => {
    const res = await pc.request(
      `/api/affiliate/reports?groupBy=day&measures=purchases,${k.perBuy},${k.staffOnly}&${MAY}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.measures).toEqual(['purchases', k.perBuy]);
    expect(res.body.kpis.map((x: { key: string }) => x.key)).not.toContain(k.staffOnly);
    expect(res.body.totals).toMatchObject({ purchases: 2, [k.perBuy]: 15_000 });
    expect(res.body.totals[k.staffOnly]).toBeUndefined();
    // Nor any staff-only measure, chosen or not
    expect(res.body.totals.botClicks).toBeUndefined();
    expect(res.body.totals.paymentFeeCents).toBeUndefined();
  });
});
