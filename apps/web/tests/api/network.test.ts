/**
 * Network depth against the running app (SPEC MT-4, BEY-12, IB-6): a sub's split with their master
 * (replacing the level-1 override, reversed on a refund, rejected with its source, ended when the
 * master changes), the binary tree (placement rules, the brand's automatic placement on sign-up),
 * binary bonuses settled per month with pairing, cap, carry, idempotence and clawback, daily totals,
 * and the partner's IB dashboard. Its own partners.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { settleBinaryPeriods } from '@fb/engine';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, signupFields, trackUser } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
type Partner = Awaited<ReturnType<typeof partner>>;
let admin: Staff;
let analyst: Staff;
const run = randomBytes(3).toString('hex');
const source = `net_${run}`;
const plans: string[] = [];
let wasPlacement = 'OFF';
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
const today = () => new Date().toISOString().slice(0, 10);

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

async function makePlan(body: Record<string, unknown>, who: Partner[]) {
  const made = await admin.client.request('/api/admin/plans', {
    json: {
      name: `Network ${run} ${plans.length}`,
      type: 'REVSHARE',
      revSharePercent: 20,
      revShareScope: 'ALL_PURCHASES',
      ...body,
    },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  plans.push(made.body.plan.id);
  for (const p of who)
    await prisma.planAssignment.create({
      data: { planId: made.body.plan.id, affiliateId: p.affiliate.id, effectiveFrom: at('2026-01-01') },
    });
  return made.body.plan;
}

const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
let n = 0;
/** A sign-up and a purchase by a new trader of the partner, at `when` (default now). */
async function sale(who: Partner, cents: number, when?: Date) {
  const id = `${run}-${++n}`;
  const occurred = when ?? new Date(Date.now() - 60_000);
  const trader = { externalId: `tr-${id}`, country: 'GB' };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${id}`,
      occurredAt: new Date(occurred.getTime() - 60_000),
      trader,
      attribution: { referralCode: who.affiliate.referralCode },
      raw: {},
    },
    ctx,
    { now: occurred },
  );
  await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `o-${id}`,
      orderId: `o-${id}`,
      occurredAt: occurred,
      trader,
      amountCents: cents,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: new Date(occurred.getTime() + 1000) },
  );
  return { id, trader };
}
async function refund(s: { id: string; trader: { externalId: string } }, cents: number, when?: Date) {
  const occurred = when ?? new Date();
  await ingestEvent(
    prisma,
    {
      type: 'REFUND',
      externalId: `r-${s.id}`,
      orderId: `o-${s.id}`,
      occurredAt: occurred,
      trader: s.trader,
      amountCents: cents,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: new Date(occurred.getTime() + 1000) },
  );
}

const rowsOf = (affiliateId: string, where: Record<string, unknown> = {}) =>
  prisma.commission.findMany({ where: { affiliateId, ...where }, orderBy: { createdAt: 'asc' } });
const net = (rows: { amountCents: number; reversedCents: number }[]) =>
  rows.reduce((s, r) => s + r.amountCents - r.reversedCents, 0);

beforeAll(async () => {
  [admin, analyst] = await Promise.all([signInStaff('super_admin'), signInStaff('analyst')]);
  wasPlacement = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).binaryPlacement;
});

afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { binaryPlacement: wasPlacement as never },
  });
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.binaryPeriod.deleteMany({ where: { planId: { in: plans } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await cleanup();
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.$disconnect();
});

describe('split commission with the master (MT-4)', () => {
  let m: Partner;
  let s: Partner;
  const ps = new TestClient();
  const pm = new TestClient();
  const split = (id: string, body: unknown, who = admin) =>
    who.client.request(`/api/admin/affiliates/${id}/split`, { json: body });

  beforeAll(async () => {
    [m, s] = await Promise.all([partner(), partner()]);
    await makePlan({ overrides: { basis: 'COMMISSION', levels: ['10'] } }, [m, s]);
    await Promise.all([ps.signIn(s.email, s.password), pm.signIn(m.email, m.password)]);
  });

  it('needs a master, a share between 0 and 100 and a day from today', async () => {
    expect((await split(s.affiliate.id, { percent: '25', from: today() })).status).toBe(409);
    const moved = await admin.client.request(`/api/admin/affiliates/${s.affiliate.id}/master`, {
      method: 'PUT',
      json: { masterCode: m.affiliate.referralCode, reason: 'Network test' },
    });
    expect(moved.status).toBe(200);
    expect((await split(s.affiliate.id, { percent: '25', from: today() }, analyst)).status).toBe(403);
    for (const percent of ['0', '100', '-5', 'x'])
      expect((await split(s.affiliate.id, { percent, from: today() })).status, percent).toBe(400);
    expect((await split(s.affiliate.id, { percent: '25', from: '2020-01-01' })).status).toBe(400);
  });

  it('pays the level-1 override until a split starts, then the split instead', async () => {
    await sale(s, 10_000);
    const before = await rowsOf(m.affiliate.id, { tierLevel: 1 });
    expect(before.map((r) => [r.kind, r.amountCents])).toEqual([['REVSHARE', 200]]);

    const set = await split(s.affiliate.id, { percent: '25', from: today(), note: 'Agreed' });
    expect(set.status, JSON.stringify(set.body)).toBe(201);
    expect(set.body.splits).toEqual([
      expect.objectContaining({ percent: '25', state: 'current', note: 'Agreed', to: null }),
    ]);
    // An upcoming split can be removed; the current one cannot
    const later = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const upcoming = await split(s.affiliate.id, { percent: '30', from: later });
    expect(upcoming.status).toBe(201);
    const next = upcoming.body.splits.find((x: { state: string }) => x.state === 'upcoming');
    expect(next.percent).toBe('30');
    const del = (id: string) =>
      admin.client.request(`/api/admin/affiliates/${s.affiliate.id}/split?splitId=${id}`, {
        method: 'DELETE',
      });
    expect((await del(next.id)).status).toBe(200);
    const cur = set.body.splits[0];
    expect((await del(cur.id)).status).toBe(409);

    const s2 = await sale(s, 10_000);
    const event = await prisma.platformEvent.findFirstOrThrow({ where: { externalId: `o-${s2.id}` } });
    const source = await prisma.commission.findFirstOrThrow({
      where: { eventId: event.id, affiliateId: s.affiliate.id, tierLevel: 0 },
    });
    expect(source.amountCents).toBe(2_000);
    const subSide = await rowsOf(s.affiliate.id, { kind: 'SPLIT' });
    const masterSide = await rowsOf(m.affiliate.id, { kind: 'SPLIT' });
    expect(subSide.map((r) => [r.tierLevel, r.amountCents, r.sourceCommissionId])).toEqual([
      [0, -500, source.id],
    ]);
    expect(masterSide.map((r) => [r.tierLevel, r.amountCents, r.sourceAffiliateId])).toEqual([
      [1, 500, s.affiliate.id],
    ]);
    // No override on top of the split
    expect(await rowsOf(m.affiliate.id, { sourceCommissionId: source.id })).toHaveLength(1);

    await refreshDailyStats(prisma, { range: { from: today(), to: today() } });
    const total = async (id: string) =>
      (
        await analyst.client.request(
          `/api/admin/reports?groupBy=affiliate&measures=splitCents,overrideCents&period=custom&from=${today()}&to=${today()}&affiliate=${id}`,
        )
      ).body.totals;
    expect(await total(s.affiliate.id)).toMatchObject({ splitCents: -500 });
    expect(await total(m.affiliate.id)).toMatchObject({ splitCents: 500, overrideCents: 200 });

    // A refund reverses both sides with the source
    await refund(s2, 10_000);
    const after = await prisma.commission.findMany({
      where: { OR: [{ id: source.id }, { sourceCommissionId: source.id }] },
    });
    expect(after).toHaveLength(3);
    expect(net(after.filter((r) => r.affiliateId === s.affiliate.id))).toBe(0);
    expect(net(after.filter((r) => r.affiliateId === m.affiliate.id))).toBe(0);
  });

  it('rejects both sides with the source, and never one side alone', async () => {
    const s3 = await sale(s, 4_000);
    const event = await prisma.platformEvent.findFirstOrThrow({ where: { externalId: `o-${s3.id}` } });
    const source = await prisma.commission.findFirstOrThrow({
      where: { eventId: event.id, affiliateId: s.affiliate.id, tierLevel: 0 },
    });
    const sides = await prisma.commission.findMany({
      where: { sourceCommissionId: source.id, kind: 'SPLIT' },
    });
    expect(sides.map((r) => r.amountCents).sort((a, b) => a - b)).toEqual([-200, 200]);
    const reject = (id: string) =>
      admin.client.request(`/api/admin/commissions/${id}/reject`, { json: { reason: 'Test reject' } });
    expect((await reject(sides[0].id)).status).toBe(409);
    expect((await reject(source.id)).status).toBe(200);
    const now = await prisma.commission.findMany({ where: { sourceCommissionId: source.id } });
    expect(now.map((r) => r.status)).toEqual(['REJECTED', 'REJECTED']);
  });

  it('shows the split to both partners and on the IB dashboard', async () => {
    const mine = await ps.request('/api/affiliate/subs');
    expect(mine.body.split).toEqual({ percent: '25' });
    const theirs = await pm.request('/api/affiliate/subs');
    expect(theirs.body.splitsFromSubs).toEqual([{ referralCode: s.affiliate.referralCode, percent: '25' }]);

    const dash = await pm.request('/api/affiliate/ib-dashboard?days=7');
    expect(dash.status).toBe(200);
    expect(dash.body.days).toBe(7);
    expect(dash.body.series).toHaveLength(7);
    expect(dash.body.subs.map((x: { id: string; splitPercent: string }) => [x.id, x.splitPercent])).toEqual([
      [s.affiliate.id, '25'],
    ]);
    expect(dash.body.totals.splitCents).toBe(500);
    expect((await ps.request('/api/affiliate/ib-dashboard?days=13')).body.days).toBe(30);
    expect((await ps.request('/api/affiliate/ib-dashboard')).body.split).toMatchObject({ percent: '25' });
    expect((await admin.client.request('/api/affiliate/ib-dashboard')).status).toBe(403);
    // The switch shows on the regular dashboard of a partner with subs
    expect((await pm.request('/api/affiliate/dashboard')).body.ibDashboard).toBe(true);
  });

  it('ends the split when the sub moves to another master', async () => {
    const moved = await admin.client.request(`/api/admin/affiliates/${s.affiliate.id}/master`, {
      method: 'PUT',
      json: { masterCode: null, reason: 'Left the team' },
    });
    expect(moved.status).toBe(200);
    const list = await analyst.client.request(`/api/admin/affiliates/${s.affiliate.id}/split`);
    expect(list.status).toBe(200);
    expect(list.body.splits.map((x: { state: string }) => x.state)).toEqual(['ended']);
    const audits = await prisma.auditLog.findMany({
      where: { objectId: s.affiliate.id, action: { startsWith: 'partner.split' } },
    });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'partner.split_removed',
      'partner.split_set',
      'partner.split_set',
    ]);
  });
});

describe('binary tree and bonus (BEY-12)', () => {
  let root: Partner;
  let left: Partner;
  let right: Partner;
  let extra: Partner;
  const pr = new TestClient();
  const place = (id: string, body: unknown, who = admin) =>
    who.client.request(`/api/admin/affiliates/${id}/binary`, { method: 'PUT', json: body });

  beforeAll(async () => {
    [root, left, right, extra] = await Promise.all([partner(), partner(), partner(), partner()]);
    await pr.signIn(root.email, root.password);
  });

  it('places partners on free sides only, without loops', async () => {
    expect(
      (await place(left.affiliate.id, { parentCode: root.affiliate.referralCode, side: 'LEFT' }, analyst))
        .status,
    ).toBe(403);
    expect(
      (await place(left.affiliate.id, { parentCode: root.affiliate.referralCode, side: 'UP' })).status,
    ).toBe(400);
    expect(
      (await place(root.affiliate.id, { parentCode: root.affiliate.referralCode, side: 'LEFT' })).status,
    ).toBe(409);
    expect((await place(left.affiliate.id, { parentCode: `nope-${run}`, side: 'LEFT' })).status).toBe(404);
    const ok = await place(left.affiliate.id, { parentCode: root.affiliate.referralCode, side: 'LEFT' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.parent).toMatchObject({ id: root.affiliate.id, side: 'LEFT' });
    expect(
      (await place(extra.affiliate.id, { parentCode: root.affiliate.referralCode, side: 'LEFT' })).status,
    ).toBe(409);
    expect(
      (await place(root.affiliate.id, { parentCode: left.affiliate.referralCode, side: 'LEFT' })).status,
    ).toBe(409);
    // Automatic: the bottom of the smaller leg under a code
    const auto = await place(right.affiliate.id, { auto: 'WEAKER', underCode: root.affiliate.referralCode });
    expect(auto.body.parent).toMatchObject({ id: root.affiliate.id, side: 'RIGHT' });
    const view = await analyst.client.request(`/api/admin/affiliates/${root.affiliate.id}/binary`);
    expect(view.body.legs).toEqual({ LEFT: 1, RIGHT: 1 });
    expect(view.body.tree.map((t: { id: string }) => t.id).sort()).toEqual(
      [left.affiliate.id, right.affiliate.id].sort(),
    );
    // Only a partner with nobody below can be taken out
    expect(
      (await admin.client.request(`/api/admin/affiliates/${root.affiliate.id}/binary`, { method: 'DELETE' }))
        .status,
    ).toBe(409);
  });

  it('places partners who join through a sub link as the programme says', async () => {
    const put = (binaryPlacement: string, who = admin) =>
      who.client.request('/api/admin/partner-settings', { method: 'PUT', json: { binaryPlacement } });
    expect((await put('WEAKER', analyst)).status).toBe(403);
    expect((await put('SIDEWAYS')).status).toBe(400);
    const on = await put('LEFT');
    expect(on.body.binaryPlacement).toBe('LEFT');
    const email = uniqueEmail(`bin-${run}`);
    const r = await new TestClient().request('/api/auth/register', {
      json: {
        name: 'Bea Binary',
        email,
        password: 'a-long-password-1',
        ...(await signupFields()),
        sub: root.affiliate.referralCode,
      },
    });
    expect(r.status).toBe(200);
    const joined = await prisma.user.findUniqueOrThrow({ where: { email }, include: { affiliates: true } });
    trackUser(joined.id);
    // The bottom of the master's left leg: under `left`
    expect(joined.affiliates[0]).toMatchObject({ binaryParentId: left.affiliate.id, binarySide: 'LEFT' });
    await put('OFF');
  });

  it('pays the weaker leg each month with a cap and carry, once, and claws back', async () => {
    const bad = await admin.client.request('/api/admin/plans', {
      json: {
        name: `bad ${run}`,
        type: 'REVSHARE',
        revSharePercent: 20,
        revShareScope: 'ALL_PURCHASES',
        binary: { basis: 'NET_REVENUE', percent: '0', period: 'MONTH' },
      },
    });
    expect(bad.status).toBe(400);
    const plan = await makePlan(
      { binary: { basis: 'NET_REVENUE', percent: '10', period: 'MONTH', capCents: 1_500, carry: true } },
      [root],
    );
    expect(plan.binary).toMatchObject({
      basis: 'NET_REVENUE',
      percent: '10',
      period: 'MONTH',
      capCents: 1_500,
    });

    await sale(left, 30_000, at('2026-09-10'));
    const rightSept = await sale(right, 10_000, at('2026-09-12'));
    await sale(right, 25_000, at('2026-10-08'));
    await refreshDailyStats(prisma, { range: { from: '2026-09-01', to: '2026-10-31' } });
    const settle = () =>
      settleBinaryPeriods(prisma, { now: at('2026-11-05'), affiliateId: root.affiliate.id });

    const first = await settle();
    expect(first.map((x) => [x.period, x.targetCents, x.deltaCents])).toEqual([
      ['2026-09', 1_000, 1_000],
      // October: 200 carried left + 0 against 250 right → 200 paired → 20.00, capped at 15.00
      ['2026-10', 1_500, 1_500],
    ]);
    const periods = await prisma.binaryPeriod.findMany({
      where: { affiliateId: root.affiliate.id },
      orderBy: { period: 'asc' },
    });
    expect(
      periods.map((p) => [
        p.period,
        Number(p.pairedCents),
        Number(p.carryOutLeft),
        Number(p.carryOutRight),
        p.capped,
      ]),
    ).toEqual([
      ['2026-09', 10_000, 20_000, 0, false],
      ['2026-10', 20_000, 0, 5_000, true],
    ]);
    // Again: nothing more
    expect((await settle()).map((x) => x.deltaCents)).toEqual([0, 0]);

    // The right leg's September sale is refunded: September's bonus is taken back
    await refund(rightSept, 10_000, at('2026-09-20'));
    await refreshDailyStats(prisma, { range: { from: '2026-09-01', to: '2026-10-31' } });
    expect((await settle()).map((x) => [x.period, x.deltaCents])).toEqual([
      ['2026-09', -1_000],
      ['2026-10', 0],
    ]);
    const bonus = await rowsOf(root.affiliate.id, { kind: 'BINARY' });
    expect(net(bonus)).toBe(1_500);
    expect(bonus.every((b) => b.eventId === null && b.planId === plan.id)).toBe(true);

    await refreshDailyStats(prisma, { range: { from: '2026-09-01', to: '2026-11-05' } });
    const totals = (
      await analyst.client.request(
        `/api/admin/reports?groupBy=affiliate&measures=binaryCents&period=custom&from=2026-09-01&to=2026-11-30&affiliate=${root.affiliate.id}`,
      )
    ).body.totals;
    expect(totals.binaryCents).toBe(1_500);

    const dash = await pr.request('/api/affiliate/ib-dashboard?days=7');
    expect(dash.status).toBe(200);
    expect(dash.body.binary).toMatchObject({ legs: { LEFT: 2, RIGHT: 1 } });
    expect(dash.body.binary.text).toMatch(/10%/);
  });
});
