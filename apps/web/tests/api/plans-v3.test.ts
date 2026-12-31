/**
 * Plan engine v3 against the running app (SPEC COM-10, COM-11, COM-15, BEY-13, MTR-7): plans with
 * tiers and AND/OR conditions (and what is refused), the simulator, boosts and bounties with their
 * permissions and locks, recalculation preview and apply (audited, idempotent, refused when
 * stale), and the partner's offers with bounty and tier progress. Its own partners, December 2026.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let marketing: Staff;
let finance: Staff;
const run = randomBytes(3).toString('hex');
const source = `v3_${run}`;
const formulaKey = `paid${run}`;
const plans: string[] = [];
const promotions: string[] = [];
const runs: string[] = [];
const pa = new TestClient();
const pb = new TestClient();
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;
let planId = '';
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
let n = 0;
async function sale(who: typeof a, day: string, cents: number) {
  const id = `${run}-${++n}`;
  const trader = { externalId: `tr-${id}` };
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
  return ingestEvent(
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
}

const plan = (extra: Record<string, unknown> = {}) => ({
  name: `v3 plan ${run} ${++n}`,
  type: 'REVSHARE',
  revSharePercent: 15,
  revShareScope: 'ALL_PURCHASES',
  ...extra,
});
const tiers = {
  kpi: 'firstPurchases',
  period: 'MONTH',
  mode: 'RETROACTIVE',
  levels: [{ from: 2, revSharePercent: '20' }],
};
const conditions = [
  {
    appliesTo: ['REVSHARE'],
    match: 'ANY',
    rules: [
      { kpi: 'refundRate', op: 'lt', value: 0.5, days: 30 },
      { kpi: 'firstPurchases', op: 'gte', value: 10, days: 30 },
    ],
  },
];

beforeAll(async () => {
  [admin, marketing, finance] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('marketing'),
    signInStaff('finance'),
  ]);
  [a, b] = await Promise.all([partner(), partner()]);
  await Promise.all([pa.signIn(a.email, a.password), pb.signIn(b.email, b.password)]);
});

afterAll(async () => {
  const affiliateIds = [a.affiliate.id, b.affiliate.id];
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.promotion.deleteMany({ where: { id: { in: promotions } } });
  await prisma.recalculationRun.deleteMany({ where: { id: { in: runs } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.kpiDefinition.deleteMany({ where: { key: formulaKey } });
  await cleanup();
});

describe('plans with tiers and conditions (COM-10, COM-11)', () => {
  it('saves tiers and AND/OR condition groups, and clears tiers with null', async () => {
    const made = await admin.client.request('/api/admin/plans', {
      json: plan({ tiers, qualification: { conditions } }),
    });
    expect(made.status).toBe(201);
    planId = made.body.plan.id;
    plans.push(planId);
    expect(made.body.plan.tiers).toMatchObject(tiers);
    expect(made.body.plan.qualification.conditions[0]).toMatchObject({
      appliesTo: ['REVSHARE'],
      match: 'ANY',
    });
    const audit = await prisma.auditLog.findFirst({ where: { action: 'plan.create', objectId: planId } });
    expect(audit?.payload).toMatchObject({
      kpis: ['refundRate', 'firstPurchases'],
      tiers: 'RETROACTIVE firstPurchases 1',
    });

    const other = await admin.client.request('/api/admin/plans', { json: plan({ tiers }) });
    plans.push(other.body.plan.id);
    const cleared = await admin.client.request(`/api/admin/plans/${other.body.plan.id}`, {
      method: 'PATCH',
      json: { tiers: null },
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.plan.tiers).toBeNull();
  });

  it('refuses unknown KPIs, marginal tiers on rates, tiers on commission KPIs and bad thresholds', async () => {
    const bad = async (body: Record<string, unknown>) => {
      const r = await admin.client.request('/api/admin/plans', { json: plan(body) });
      expect(r.status).toBe(400);
      return r.body.error as string;
    };
    expect(
      await bad({
        qualification: { conditions: [{ rules: [{ kpi: 'nope', op: 'gte', value: 1, days: 30 }] }] },
      }),
    ).toBe('unknown KPI “nope”');
    expect(await bad({ tiers: { ...tiers, mode: 'MARGINAL', kpi: 'refundRate' } })).toMatch(
      /marginal tiers work on/,
    );
    expect(await bad({ tiers: { ...tiers, kpi: 'earnedCents' } })).toMatch(/worked out from commissions/);
    expect(
      await bad({
        tiers: {
          ...tiers,
          levels: [
            { from: 5, revSharePercent: '20' },
            { from: 5, revSharePercent: '25' },
          ],
        },
      }),
    ).toBe('each tier starts above the one before');
    expect(await bad({ tiers: { ...tiers, levels: [{ from: 5 }] } })).toBe(
      'a tier needs a RevShare % or a CPA amount',
    );
    // A formula KPI that uses a commission KPI cannot be a tier either
    const k = await admin.client.request('/api/admin/kpis', {
      json: { key: formulaKey, label: `Paid ${run}`, kind: 'money', formula: 'commissionCents / 2' },
    });
    expect(k.status).toBe(201);
    expect(await bad({ tiers: { ...tiers, kpi: formulaKey } })).toMatch(/worked out from commissions/);
    // Marketing may look, not change
    expect((await marketing.client.request('/api/admin/plans', { json: plan({ tiers }) })).status).toBe(403);
  });
});

describe('the simulator (COM-15)', () => {
  it('shows what a sample sale earns, for staff who can see plans only', async () => {
    await prisma.planAssignment.create({
      data: { planId, affiliateId: a.affiliate.id, effectiveFrom: at('2026-01-01') },
    });
    const r = await marketing.client.request('/api/admin/plans/simulate', {
      json: {
        affiliate: a.affiliate.referralCode,
        type: 'PURCHASE',
        amountCents: 20_000,
        at: '2026-12-03T12:00:00Z',
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.chain).toHaveLength(1);
    expect(r.body.chain[0]).toMatchObject({
      level: 0,
      affiliate: { referralCode: a.affiliate.referralCode },
      plan: { id: planId },
      lines: [{ kind: 'REVSHARE', amountCents: 3_000 }],
      tier: { level: -1, next: { level: 0, from: 2 } },
    });
    expect(await prisma.commission.count({ where: { affiliateId: a.affiliate.id } })).toBe(0);
    expect(
      (
        await pa.request('/api/admin/plans/simulate', {
          json: { affiliate: 'x', type: 'PURCHASE', amountCents: 1 },
        })
      ).status,
    ).toBe(403);
    const missing = await marketing.client.request('/api/admin/plans/simulate', {
      json: { affiliate: `NOPE${run}`, type: 'PURCHASE', amountCents: 1 },
    });
    expect(missing.status).toBe(404);
  });
});

describe('boosts and bounties (BEY-13)', () => {
  it('are made by plans.manage, checked, audited, and locked once they paid', async () => {
    const boost = {
      kind: 'BOOST',
      name: `Weekend ${run}`,
      startsAt: '2026-12-01T00:00:00Z',
      endsAt: '2036-01-01T00:00:00Z',
      revSharePercent: 5,
      affiliates: [a.affiliate.referralCode],
    };
    expect((await marketing.client.request('/api/admin/promotions', { json: boost })).status).toBe(403);
    expect((await marketing.client.request('/api/admin/promotions')).status).toBe(200);
    const refused = async (body: Record<string, unknown>) =>
      (await admin.client.request('/api/admin/promotions', { json: { ...boost, ...body } })).body.error;
    expect(await refused({ revSharePercent: null })).toBe(
      'a boost needs extra RevShare points or an extra CPA amount',
    );
    expect(await refused({ endsAt: '2026-11-01T00:00:00Z' })).toBe('it must end after it starts');
    expect(await refused({ affiliates: [`NOPE${run}`] })).toMatch(/not found/);
    expect(
      await refused({ kind: 'BOUNTY', revSharePercent: null, kpi: 'nope', target: 1, amountCents: 100 }),
    ).toBe('unknown KPI “nope”');

    const made = await admin.client.request('/api/admin/promotions', { json: boost });
    expect(made.status).toBe(201);
    promotions.push(made.body.promotion.id);
    expect(made.body.promotion).toMatchObject({
      kind: 'BOOST',
      revSharePercent: 5,
      affiliates: [{ referralCode: a.affiliate.referralCode }],
      state: 'RUNNING',
    });
    const bounty = await admin.client.request('/api/admin/promotions', {
      json: {
        kind: 'BOUNTY',
        name: `First two ${run}`,
        startsAt: '2026-12-01T00:00:00Z',
        endsAt: '2036-01-01T00:00:00Z',
        kpi: 'firstPurchases',
        target: 2,
        amountCents: 50_000,
        affiliates: [a.affiliate.referralCode],
      },
    });
    expect(bounty.status).toBe(201);
    promotions.push(bounty.body.promotion.id);
    expect(
      await prisma.auditLog.count({ where: { action: 'promotion.create', objectId: { in: promotions } } }),
    ).toBe(2);

    // Unpaid: anything changes, and it can be deleted
    const spare = await admin.client.request('/api/admin/promotions', {
      json: { ...boost, name: `Spare ${run}` },
    });
    const id = spare.body.promotion.id;
    expect(
      (
        await admin.client.request(`/api/admin/promotions/${id}`, {
          method: 'PATCH',
          json: { revSharePercent: 7 },
        })
      ).body.promotion.revSharePercent,
    ).toBe(7);
    expect((await admin.client.request(`/api/admin/promotions/${id}`, { method: 'DELETE' })).status).toBe(
      200,
    );

    // Two sales: the boost pays on each, the bounty on the second
    await sale(a, '2026-12-02', 10_000);
    await sale(a, '2026-12-03', 20_000);
    const kinds = await prisma.commission.findMany({
      where: { affiliateId: a.affiliate.id },
      select: { kind: true },
    });
    expect(kinds.map((k) => k.kind).sort()).toEqual(['BOOST', 'BOOST', 'BOUNTY', 'REVSHARE', 'REVSHARE']);
    const paid = made.body.promotion.id;
    const locked = await admin.client.request(`/api/admin/promotions/${paid}`, {
      method: 'PATCH',
      json: { revSharePercent: 9 },
    });
    expect(locked.status).toBe(409);
    expect((await admin.client.request(`/api/admin/promotions/${paid}`, { method: 'DELETE' })).status).toBe(
      409,
    );
    const renamed = await admin.client.request(`/api/admin/promotions/${paid}`, {
      method: 'PATCH',
      json: { name: `Renamed ${run}`, endsAt: '2035-12-31T00:00:00Z' },
    });
    expect(renamed.status).toBe(200);
    const list = await admin.client.request('/api/admin/promotions');
    expect(list.body.promotions.find((p: { id: string }) => p.id === paid)).toMatchObject({
      name: `Renamed ${run}`,
      commissions: 2,
      paidCents: 500 + 1_000,
    });
  });
});

describe("the partner's offers (BEY-13, COM-10)", () => {
  it('shows their boost, their won bounty and their tier, and nothing of another partner’s', async () => {
    const mine = await pa.request('/api/affiliate/offers');
    expect(mine.status).toBe(200);
    const names = mine.body.offers.map((o: { name: string }) => o.name);
    expect(names).toEqual(expect.arrayContaining([`Renamed ${run}`, `First two ${run}`]));
    const bounty = mine.body.offers.find((o: { kind: string }) => o.kind === 'BOUNTY');
    expect(bounty).toMatchObject({
      state: 'RUNNING',
      target: 2,
      amountCents: 50_000,
      kpi: { key: 'firstPurchases' },
    });
    expect(bounty.wonAt).not.toBeNull();
    expect(mine.body.tier).toMatchObject({
      mode: 'RETROACTIVE',
      value: 2,
      level: 0,
      next: null,
      period: { key: '2026-12' },
    });

    const theirs = await pb.request('/api/affiliate/offers');
    expect(theirs.status).toBe(200);
    expect(theirs.body.offers.map((o: { name: string }) => o.name)).not.toContain(`Renamed ${run}`);
    expect(theirs.body.tier).toBeNull();
    expect((await admin.client.request('/api/affiliate/offers')).status).toBe(403);
  });
});

describe('recalculation from a date (MTR-7)', () => {
  it('previews and applies once, for commissions.adjust only; refuses a stale preview', async () => {
    const scope = { fromDate: '2026-12-01T00:00:00Z', affiliate: a.affiliate.referralCode };
    expect((await marketing.client.request('/api/admin/recalculations')).status).toBe(403);
    expect(
      (
        await admin.client.request('/api/admin/recalculations', {
          json: { fromDate: '2030-01-01T00:00:00Z' },
        })
      ).body.error,
    ).toBe('the start is in the future');
    const none = await finance.client.request('/api/admin/recalculations', { json: scope });
    expect(none.status).toBe(201);
    runs.push(none.body.run.id);
    // Two sales: their sign-ups are looked at too (a CPL plan pays on them, COM-14)
    expect(none.body.run).toMatchObject({ status: 'PREVIEW', events: 4, changes: 0, deltaCents: 0 });

    // The plan goes to 18%: 3% more of 300 in sales; the boost stays as it was
    await admin.client.request(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      json: { revSharePercent: 18 },
    });
    const up = await finance.client.request('/api/admin/recalculations', { json: scope });
    runs.push(up.body.run.id);
    expect(up.body.run).toMatchObject({
      changes: 2,
      deltaCents: 900,
      affiliate: { referralCode: a.affiliate.referralCode },
    });
    expect(up.body.run.list.map((c: { kind: string; deltaCents: number }) => [c.kind, c.deltaCents])).toEqual(
      [
        ['REVSHARE', 300],
        ['REVSHARE', 600],
      ],
    );
    expect(
      await prisma.auditLog.count({ where: { action: 'recalculation.preview', objectId: up.body.run.id } }),
    ).toBe(1);

    // A preview made before another plan change is refused
    const stale = await finance.client.request('/api/admin/recalculations', { json: scope });
    runs.push(stale.body.run.id);
    await admin.client.request(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      json: { revSharePercent: 17 },
    });
    const refused = await finance.client.request(`/api/admin/recalculations/${stale.body.run.id}`, {
      json: { action: 'apply' },
    });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('changed');
    await admin.client.request(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      json: { revSharePercent: 18 },
    });

    const applied = await finance.client.request(`/api/admin/recalculations/${up.body.run.id}`, {
      json: { action: 'apply' },
    });
    expect(applied.status).toBe(200);
    expect(applied.body.result).toMatchObject({ alreadyApplied: false, written: 2, deltaCents: 900 });
    expect(applied.body.run).toMatchObject({ status: 'APPLIED', appliedBy: expect.any(String) });
    const again = await finance.client.request(`/api/admin/recalculations/${up.body.run.id}`, {
      json: { action: 'apply' },
    });
    expect(again.body.result).toMatchObject({ alreadyApplied: true, written: 2 });
    expect(
      await prisma.auditLog.count({ where: { action: 'recalculation.apply', objectId: up.body.run.id } }),
    ).toBe(1);
    expect(await prisma.commission.count({ where: { recalculationId: up.body.run.id, revision: 1 } })).toBe(
      2,
    );

    const after = await finance.client.request('/api/admin/recalculations', { json: scope });
    runs.push(after.body.run.id);
    expect(after.body.run.changes).toBe(0);
    const listed = await finance.client.request('/api/admin/recalculations');
    expect(listed.body.runs.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining(runs));
  });
});
