/**
 * Commission plans admin against the running app (SPEC COM-1..8): plans with product rules and
 * versions, dated assignments with history, commissions made by the engine, rejecting one, the
 * hold setting, and permissions.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
let marketing: Staff;
let risk: Staff;
const run = randomBytes(3).toString('hex');
const source = `pln_${run}`;
const plans: string[] = [];
let holdBefore = 14;

beforeAll(async () => {
  [admin, analyst, marketing, risk] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('analyst'),
    signInStaff('marketing'),
    signInStaff('risk'),
  ]);
  holdBefore = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).commissionHoldDays;
});

afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { commissionHoldDays: holdBefore } });
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions cascade
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commission.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await cleanup();
});

const hybrid = {
  name: `Hybrid ${run}`,
  type: 'HYBRID',
  cpaCents: 2_500,
  revSharePercent: 10,
  revShareScope: 'ALL_PURCHASES',
  holdDays: 0,
  qualification: { blockCountries: ['us'] },
  productRules: [{ productType: 'CHALLENGE', accountSize: 100_000, cpaCents: 9_000 }],
};

describe('plans', () => {
  it('creates, validates, versions and lists plans', async () => {
    const bad = await admin.client.request('/api/admin/plans', { json: { ...hybrid, cpaCents: null } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/needs a CPA amount/);
    expect(
      (await admin.client.request('/api/admin/plans', { json: { ...hybrid, revSharePercent: 12.34567 } }))
        .status,
    ).toBe(400);

    const created = await admin.client.request('/api/admin/plans', { json: hybrid });
    expect(created.status).toBe(201);
    const plan = created.body.plan;
    plans.push(plan.id);
    expect(plan).toMatchObject({
      type: 'HYBRID',
      currency: 'USD',
      cpaCents: 2_500,
      revSharePercent: 10,
      version: 1,
      status: 'ACTIVE',
      qualification: { blockCountries: ['US'] },
      productRules: [{ productType: 'CHALLENGE', accountSize: 100_000, cpaCents: 9_000, excluded: false }],
    });

    // A change makes a new version; product rules sent replace the old ones
    const changed = await admin.client.request(`/api/admin/plans/${plan.id}`, {
      method: 'PATCH',
      json: { revSharePercent: 12.5, productRules: [] },
    });
    expect(changed.status).toBe(200);
    expect(changed.body.plan).toMatchObject({
      revSharePercent: 12.5,
      version: 2,
      productRules: [],
      cpaCents: 2_500,
    });
    // Switching to CPA clears the RevShare fields
    const cpa = await admin.client.request(`/api/admin/plans/${plan.id}`, {
      method: 'PATCH',
      json: { type: 'CPA' },
    });
    expect(cpa.body.plan).toMatchObject({
      type: 'CPA',
      revSharePercent: null,
      revShareScope: null,
      version: 3,
    });
    await admin.client.request(`/api/admin/plans/${plan.id}`, {
      method: 'PATCH',
      json: { ...hybrid, name: undefined },
    });

    const list = await analyst.client.request('/api/admin/plans');
    expect(list.status).toBe(200);
    expect(list.body.plans.map((p: { id: string }) => p.id)).toEqual(
      expect.arrayContaining(['plan_default', plan.id]),
    );
    expect(list.body).toMatchObject({ baseCurrency: 'USD', defaultHoldDays: expect.any(Number) });

    const audit = await prisma.auditLog.findMany({
      where: { objectId: plan.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual(['plan.create', 'plan.update', 'plan.update', 'plan.update']);
  });
});

describe('assignments and commissions', () => {
  it('assigns a plan, keeps history, pays it, and lets staff reject a commission', async () => {
    const planId = plans[0];
    const { affiliate } = await createTestUser({ role: 'AFFILIATE', prefix: 'plan' });
    if (!affiliate) throw new Error('no affiliate');

    const assign = (body: Record<string, unknown>) =>
      admin.client.request('/api/admin/plan-assignments', { json: body });
    const first = await assign({
      planId: 'plan_default',
      target: 'affiliate',
      targetId: affiliate.referralCode,
      effectiveFrom: '2026-01-01T00:00:00Z',
    });
    expect(first.status).toBe(201);
    const second = await assign({
      planId,
      target: 'affiliate',
      targetId: affiliate.id,
      effectiveFrom: '2026-06-01T00:00:00Z',
      appliesToExisting: true,
    });
    expect(second.status).toBe(201);
    expect(second.body.ended).toEqual([first.body.assignment.id]);
    expect(
      (
        await assign({
          planId,
          target: 'affiliate',
          targetId: affiliate.id,
          effectiveFrom: '2026-03-01T00:00:00Z',
        })
      ).status,
    ).toBe(409);
    expect((await assign({ planId, target: 'affiliate', targetId: 'NOPE-NOPE' })).status).toBe(400);
    expect(
      (await assign({ planId, target: 'country', targetId: 'usa', effectiveFrom: '2026-06-01' })).status,
    ).toBe(400);

    const history = await admin.client.request(`/api/admin/plans/${planId}`);
    expect(history.body.assignments).toEqual([
      expect.objectContaining({ id: second.body.assignment.id, state: 'ACTIVE', appliesToExisting: true }),
    ]);
    const old = await prisma.planAssignment.findUniqueOrThrow({ where: { id: first.body.assignment.id } });
    expect(old.effectiveTo?.toISOString()).toBe('2026-06-01T00:00:00.000Z');

    // Archiving a plan in use is refused
    expect(
      (
        await admin.client.request(`/api/admin/plans/${planId}`, {
          method: 'PATCH',
          json: { status: 'ARCHIVED' },
        })
      ).status,
    ).toBe(409);

    // A purchase from the affiliate's trader earns on the new plan (CPA + 10%, no hold)
    const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
    const trader = { externalId: `tr-${run}`, country: 'GB' };
    await ingestEvent(
      prisma,
      {
        type: 'SIGNUP',
        externalId: `su-${run}`,
        occurredAt: new Date(),
        trader,
        attribution: { referralCode: affiliate.referralCode },
        raw: {},
      },
      ctx,
    );
    const p = await ingestEvent(
      prisma,
      {
        type: 'PURCHASE',
        externalId: `ord-${run}`,
        occurredAt: new Date(),
        trader,
        amountCents: 30_000,
        currency: 'USD',
        raw: {},
      },
      ctx,
    );
    expect(p.status).toBe('PROCESSED');

    const list = await admin.client.request(`/api/admin/commissions?q=${affiliate.referralCode}`);
    expect(list.status).toBe(200);
    expect(
      list.body.commissions.map((c: { kind: string; amountCents: number; status: string }) => [
        c.kind,
        c.amountCents,
        c.status,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['CPA', 2_500, 'READY'],
        ['REVSHARE', 3_000, 'READY'],
      ]),
    );
    expect(list.body.totals.READY).toMatchObject({ count: 2, netCents: 5_500 });
    expect((await admin.client.request('/api/admin/commissions?status=NOPE')).status).toBe(400);

    const cpa = list.body.commissions.find((c: { kind: string }) => c.kind === 'CPA');
    expect(
      (await analyst.client.request(`/api/admin/commissions/${cpa.id}/reject`, { json: { reason: 'test' } }))
        .status,
    ).toBe(403);
    expect(
      (await risk.client.request(`/api/admin/commissions/${cpa.id}/reject`, { json: { reason: 'x' } }))
        .status,
    ).toBe(400);
    const rejected = await risk.client.request(`/api/admin/commissions/${cpa.id}/reject`, {
      json: { reason: 'duplicate trader' },
    });
    expect(rejected.status).toBe(200);
    expect(
      (await risk.client.request(`/api/admin/commissions/${cpa.id}/reject`, { json: { reason: 'again' } }))
        .status,
    ).toBe(409);
    expect(await prisma.commission.findUniqueOrThrow({ where: { id: cpa.id } })).toMatchObject({
      status: 'REJECTED',
      reason: 'duplicate trader',
    });

    // Ending the assignment keeps it as history; then the plan can be archived
    const end = await admin.client.request(`/api/admin/plan-assignments/${second.body.assignment.id}`, {
      method: 'PATCH',
      json: { effectiveTo: new Date().toISOString() },
    });
    expect(end.status).toBe(200);
    expect(end.body.assignment.state).toBe('ENDED');
    const archived = await admin.client.request(`/api/admin/plans/${planId}`, {
      method: 'PATCH',
      json: { status: 'ARCHIVED' },
    });
    expect(archived.body.plan.status).toBe('ARCHIVED');
    expect((await assign({ planId, target: 'default' })).status).toBe(400); // no effectiveFrom
    expect(
      (await assign({ planId, target: 'default', effectiveFrom: new Date().toISOString() })).status,
    ).toBe(409); // archived
  });
});

describe('settings and permissions', () => {
  it('changes the default hold period', async () => {
    expect(
      (
        await admin.client.request('/api/admin/commission-settings', {
          method: 'PATCH',
          json: { commissionHoldDays: 400 },
        })
      ).status,
    ).toBe(400);
    const ok = await admin.client.request('/api/admin/commission-settings', {
      method: 'PATCH',
      json: { commissionHoldDays: 21 },
    });
    expect(ok.body).toMatchObject({ commissionHoldDays: 21 });
    expect((await analyst.client.request('/api/admin/commission-settings')).body.commissionHoldDays).toBe(21);
  });

  it('follows the permissions', async () => {
    expect((await analyst.client.request('/api/admin/plans', { json: hybrid })).status).toBe(403);
    expect((await analyst.client.request('/api/admin/plan-assignments')).status).toBe(200);
    expect((await marketing.client.request('/api/admin/plans')).status).toBe(200);
    expect((await marketing.client.request('/api/admin/plans', { json: hybrid })).status).toBe(403);
    expect((await marketing.client.request('/api/admin/commissions')).status).toBe(403);
    expect(
      (
        await risk.client.request('/api/admin/commission-settings', {
          method: 'PATCH',
          json: { commissionHoldDays: 1 },
        })
      ).status,
    ).toBe(403);
  });
});
