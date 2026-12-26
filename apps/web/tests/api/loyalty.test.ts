/**
 * Step 4.3 against the running app (SPEC GAM-1, PRT-15): the loyalty screens' API. Everything in
 * a plan is editable; what partners read changes at once, the rules from a date; staff give a
 * level with a reason; a second person approves when that is on; the portal shows the result.
 * Plans here only take this file's own partners, so nobody else in the database gets a level.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { NO_REWARDS } from '@fb/shared/loyalty';
import { reconcile, refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';
import { waitForEmail } from '../helpers/mailpit';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
const run = randomBytes(3).toString('hex');
const source = `loya_${run}`;
let admin: Staff;
let second: Staff;
let analyst: Staff;
let p: Awaited<ReturnType<typeof createTestUser>>;
let q: Awaited<ReturnType<typeof createTestUser>>;
const portal = new TestClient();
const plans: string[] = [];
let commissionPlanId = '';
let kpiId = '';
let n = 0;

const code = (x: typeof p) => x.affiliate?.referralCode as string;
const idOf = (x: typeof p) => x.affiliate?.id as string;
const url = (id: string, rest = '') => `/api/admin/loyalty/${id}${rest}`;

/** A plan as the form sends it */
const docOf = (plan: any, change: Record<string, unknown> = {}) => {
  const { levels, ...rules } = plan.editing.rules;
  return {
    name: plan.name,
    names: plan.names,
    description: plan.description,
    descriptions: plan.descriptions,
    priority: plan.priority,
    notify: plan.notify,
    affiliates: plan.affiliates.map((a: any) => a.referralCode),
    excluded: plan.excluded.map((a: any) => a.referralCode),
    partnerGroupIds: plan.partnerGroupIds,
    countries: plan.countries,
    ...rules,
    levels: levels.map((l: any) => {
      const { name, names, description, descriptions, colour, icon } = plan.levels.find(
        (x: any) => x.id === l.id,
      );
      return { ...l, name, names, description, descriptions, colour, icon };
    }),
    ...change,
  };
};
const withLevel = (doc: any, i: number, patch: Record<string, unknown>) => ({
  ...doc,
  levels: doc.levels.map((l: any, j: number) => (j === i ? { ...l, ...patch } : l)),
});
const put = (id: string, json: unknown, who = admin) => who.client.request(url(id), { method: 'PUT', json });
async function create(json: Record<string, unknown> = {}) {
  const r = await admin.client.request('/api/admin/loyalty', { json });
  expect(r.status).toBe(201);
  plans.push(r.body.plan.id);
  return r.body.plan;
}
/** The example for this file's partners, first in line */
async function ownPlan(change: (doc: any) => any = (d) => d) {
  const plan = await create();
  const r = await put(
    plan.id,
    change({ ...docOf(plan), priority: 1, affiliates: [code(p), code(q)], placement: 'NONE' }),
  );
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.plan;
}
const start = async (id: string) => {
  const r = await admin.client.request(url(id, '/actions'), { json: { action: 'start' } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const end = (id: string) => admin.client.request(url(id, '/actions'), { json: { action: 'end', at: 'now' } });
const mine = async () => (await portal.request('/api/affiliate/loyalty')).body.loyalty;

async function sale(who: typeof p, at: Date, amountCents = 10_000) {
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${run}-${++n}`, country: 'GB' };
  const now = new Date(at.getTime() + 60_000);
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${run}-${n}`,
      occurredAt: new Date(at.getTime() - 60_000),
      trader,
      attribution: { referralCode: code(who) },
      raw: {},
    },
    ctx,
    { now },
  );
  const r = await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `or-${run}-${n}`,
      orderId: `or-${run}-${n}`,
      occurredAt: at,
      trader,
      amountCents,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now },
  );
  expect(r.status).toBe('PROCESSED');
  return r.eventId as string;
}

beforeAll(async () => {
  [admin, second, analyst] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('super_admin'),
    signInStaff('analyst'),
  ]);
  [p, q] = await Promise.all([
    createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' }),
    createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' }),
  ]);
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: false } });
  const plan = await prisma.commissionPlan.create({
    data: { name: `loy ${run}`, type: 'REVSHARE', revSharePercent: '10', revShareScope: 'ALL_PURCHASES' },
  });
  commissionPlanId = plan.id;
  for (const x of [p, q])
    await prisma.planAssignment.create({
      data: { planId: plan.id, affiliateId: idOf(x), effectiveFrom: new Date('2026-01-01') },
    });
  await portal.signIn(p.email, p.password);
});

afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: false } });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { loyaltyPlanId: { in: plans } } });
  await prisma.loyaltyDecision.deleteMany({ where: { planId: { in: plans } } });
  await prisma.loyaltyStanding.deleteMany({ where: { planId: { in: plans } } });
  await prisma.loyaltyPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.planAssignment.deleteMany({ where: { planId: commissionPlanId } });
  await cleanup();
  await prisma.commissionPlan.deleteMany({ where: { id: commissionPlanId } });
  if (kpiId) await prisma.kpiDefinition.deleteMany({ where: { id: kpiId } });
  await prisma.$disconnect();
});

describe('a draft', () => {
  it('starts as the example, for staff who manage plans', async () => {
    const plan = await create();
    expect(plan.state).toBe('DRAFT');
    expect(plan.levels.map((l: any) => l.name)).toEqual(['Bronze', 'Silver', 'Gold']);
    expect(plan.editing.rules.levels[1].rewards).toMatchObject({ revSharePercent: '2', bonusCents: 10_000 });
    expect((await analyst.client.request('/api/admin/loyalty', { json: {} })).status).toBe(403);
    expect((await put(plan.id, docOf(plan), analyst)).status).toBe(403);
    expect((await portal.request('/api/admin/loyalty')).status).toBe(403);
    expect((await admin.client.request(url(plan.id), { method: 'DELETE' })).status).toBe(200);
    expect((await admin.client.request(url(plan.id))).status).toBe(404);
  });

  it('takes every setting, any number of levels in any order, and says what is wrong', async () => {
    const plan = await create();
    const doc = docOf(plan);
    const [bronze, silver, gold] = doc.levels;
    const changed = {
      ...doc,
      name: 'Beyond Club',
      names: { es: 'Club Beyond', xx: 'ignored' },
      description: 'Grow with us.',
      descriptions: { es: 'Crece con nosotros.' },
      priority: 7,
      notify: false,
      affiliates: [code(p)],
      excluded: [code(q)],
      countries: ['gb'],
      period: 'QUARTER',
      window: 2,
      grace: 3,
      down: 'ONE',
      placement: 'LEVELS_AND_BONUS',
      passedBonuses: false,
      bonusHoldDays: 5,
      planForExisting: false,
      planOverOwn: true,
      levels: [
        { ...bronze, name: 'Starter', names: { es: 'Inicio' }, colour: '#112233', icon: 'star' },
        { ...gold, name: 'Pro', description: 'For the best.' },
        {
          id: 'new-1',
          name: 'Legend',
          names: {},
          description: null,
          descriptions: {},
          colour: '#ABCDEF',
          icon: 'trophy',
          enter: { match: 'ANY', rules: [{ kpi: 'netRevenueCents', op: 'gt', value: 5_000_000 }] },
          keep: { match: 'ALL', rules: [] },
          rewards: {
            ...NO_REWARDS,
            cpaCents: 2_500,
            bonusCents: 99_900,
            bonusWhen: 'EACH_PERIOD',
            planId: commissionPlanId,
          },
        },
      ],
    };
    const r = await put(plan.id, changed);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.rules).toBe('saved');
    const s = (await admin.client.request(url(plan.id))).body.plan;
    const back = docOf(s);
    expect(back).toEqual({
      ...changed,
      names: { es: 'Club Beyond' },
      countries: ['GB'],
      levels: changed.levels.map((l: any, i: number) => ({ ...l, id: back.levels[i].id })),
    });
    // Silver was taken out of a draft: it is gone
    expect(s.levels.some((l: any) => l.id === silver.id)).toBe(false);
    expect(s.versions).toHaveLength(1);

    const bad = async (json: unknown, text: RegExp) => {
      const x = await put(plan.id, json);
      expect(x.status).toBe(400);
      expect(x.body.error).toMatch(text);
    };
    const rule = (kpi: string) => ({ match: 'ALL', rules: [{ kpi, op: 'gte', value: 1 }] });
    await bad(withLevel(back, 1, { enter: rule('earnedCents') }), /cannot depend on commission/);
    await bad(withLevel(back, 1, { enter: rule('noSuchKpi') }), /no KPI “noSuchKpi”/);
    await bad(withLevel(back, 2, { enter: { match: 'ALL', rules: [] } }), /^Legend: needs a condition/);
    await bad(withLevel(back, 0, { name: ' ' }), /Every level needs a name/);
    await bad(withLevel(back, 0, { colour: 'red' }), /^Starter: Pick a colour/);
    await bad({ ...back, affiliates: ['NOBODY-HERE'] }, /NOBODY-HERE/);
    await bad({ ...back, countries: ['Narnia'] }, /Narnia|3/);
    await bad(withLevel(back, 1, { id: 'other' }), /does not belong/);
    await bad(
      withLevel(back, 1, { rewards: { ...NO_REWARDS, planId: 'gone' } }),
      /commission plan that is archived or gone/,
    );
    await bad({ ...back, levels: [] }, /at least one level/);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'loyalty.update', objectId: plan.id, actorId: admin.user.id },
    });
    expect((audit.payload as any).changes.name).toEqual({ from: 'Partner levels', to: 'Beyond Club' });
    expect((audit.payload as any).changes['Bronze: colour'].to).toBe('#112233');
  });

  it('previews what is in the form on past results, and writes nothing', async () => {
    const plan = await ownPlan();
    const last = new Date();
    last.setUTCDate(1);
    last.setUTCHours(0, 0, 0, 0);
    const lastMonth = new Date(last.getTime() - 5 * 86_400_000);
    await sale(q, lastMonth);
    const before = await prisma.commission.count();
    const doc = withLevel(docOf(plan), 1, {
      enter: { match: 'ALL', rules: [{ kpi: 'purchases', op: 'gte', value: 1 }] },
      rewards: { ...NO_REWARDS, bonusCents: 12_345 },
    });
    const r = await admin.client.request(url(plan.id, '/preview'), { json: { doc, periods: 1 } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.proposed).toMatchObject({ totalCents: 12_345, partners: 2, active: 1 });
    expect(r.body.proposed.levels.map((l: any) => l.name)).toEqual(['Bronze', 'Silver', 'Gold']);
    expect(r.body.current).toBeNull();
    expect(await prisma.commission.count()).toBe(before);
    // Staff with a smaller scope get their own partners' figures
    const scoped = await signInStaff('super_admin');
    await prisma.user.update({ where: { id: scoped.user.id }, data: { dataScope: 'ASSIGNED' } });
    const less = await scoped.client.request(url(plan.id, '/preview'), { json: { doc, periods: 1 } });
    expect(less.body).toMatchObject({ partial: true, proposed: { totalCents: 0, partners: 0 } });
  });
});

describe('a running plan', () => {
  let plan: any;
  it('places partners when it starts, and they see it in their portal', async () => {
    expect(await mine()).toBeNull();
    plan = await ownPlan((d) => ({ ...d, name: 'Run club', names: { es: 'Club Run' } }));
    expect(await mine()).toBeNull(); // a draft is staff's own
    const s = await start(plan.id);
    expect(s).toMatchObject({ result: 'started', plan: { state: 'RUNNING', partners: 2 } });
    plan = s.plan;
    expect((await portal.request('/api/affiliate/loyalty?brief=1')).body).toEqual({ inPlan: true });
    const l = await mine();
    expect(l).toMatchObject({ name: 'Run club', level: 0, ifEndedNow: { outcome: 'KEPT' }, upcoming: null });
    expect(l.levels[1].enter.rules[0]).toMatchObject({ kpi: 'purchases', value: 10, now: 0, met: false });
    await sale(p, new Date(Date.now() - 1_000));
    expect((await mine()).levels[1].enter.rules[0].now).toBe(1);
  });

  it('changes names, looks and texts at once', async () => {
    const doc = docOf(plan);
    const r = await put(
      plan.id,
      withLevel({ ...doc, description: 'New text' }, 0, {
        name: 'Copper',
        names: { es: 'Cobre' },
        colour: '#B87333',
        icon: 'shield',
        description: 'Welcome.',
      }),
    );
    expect(r.body.rules).toBe('unchanged');
    expect(r.body.plan.versions).toHaveLength(1);
    expect(await mine()).toMatchObject({
      description: 'New text',
      levels: [
        {
          name: 'Copper',
          names: { es: 'Cobre' },
          colour: '#B87333',
          icon: 'shield',
          description: 'Welcome.',
        },
        {},
        {},
      ],
    });
    plan = r.body.plan;
  });

  it('changes the rules from a date: the next month unless staff pick one, never the past', async () => {
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const doc = withLevel(docOf(plan), 1, {
      enter: { match: 'ALL', rules: [{ kpi: 'purchases', op: 'gte', value: 4 }] },
    });
    const r = await put(plan.id, { ...doc, note: 'Easier for new partners' });
    expect(r.body).toMatchObject({ rules: 'planned', effectiveFrom: next.toISOString() });
    let l = await mine();
    expect(l.levels[1].enter.rules[0].value).toBe(10);
    expect(l.upcoming).toMatchObject({ from: next.toISOString() });
    expect(l.upcoming.levels[1].enter.rules[0].value).toBe(4);

    // A newer change takes its place; cancelling it leaves the rules as they are
    const again = await put(plan.id, { ...docOf(r.body.plan), grace: 2 });
    expect(again.body.plan.planned.rules).toMatchObject({ grace: 2 });
    expect(again.body.plan.versions.filter((v: any) => v.status === 'APPROVED')).toHaveLength(2);
    const back = await admin.client.request(url(plan.id, '/actions'), {
      json: { action: 'withdraw', versionId: again.body.plan.planned.id },
    });
    expect(back.body.plan.planned).toBeNull();
    expect(back.body.plan.editing.rules.grace).toBe(1);
    expect((await mine()).upcoming).toBeNull();

    const past = await put(plan.id, { ...doc, effectiveFrom: '2026-01-01T00:00:00Z' });
    expect(past.status).toBe(400);
    expect(past.body.error).toMatch(/not from a day in the past/);

    const today = await put(plan.id, { ...doc, effectiveFrom: new Date().toISOString() });
    expect(today.body.rules).toBe('planned');
    plan = today.body.plan;
    l = await mine();
    expect(l.levels[1].enter.rules[0].value).toBe(4);
  });

  it('lets staff give a level with a reason, in their own scope, and tells the partner', async () => {
    const silver = plan.levels.find((l: any) => l.name === 'Silver');
    const give = (json: Record<string, unknown>, who = admin) =>
      who.client.request(url(plan.id, '/partners'), { json });
    expect((await give({ affiliateId: idOf(p), levelId: silver.id, fixed: true, note: '' })).status).toBe(
      400,
    );
    await prisma.user.update({ where: { id: p.user.id }, data: { locale: 'es' } });
    const langs = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
    const r = await give({
      affiliateId: idOf(p),
      levelId: silver.id,
      fixed: true,
      payBonus: true,
      note: 'agreed on the phone',
    });
    await prisma.brand.update({
      where: { id: DEFAULT_BRAND_ID },
      data: { portalLanguages: langs.portalLanguages },
    });
    expect(r.body).toMatchObject({ bonusCents: 10_000, levelName: 'Silver' });
    const l = await mine();
    expect(l).toMatchObject({ level: 1, fixed: true, bonusCents: 10_000 });
    expect(JSON.stringify(l)).not.toContain('agreed on the phone');
    const mail = await prisma.emailMessage.findFirstOrThrow({
      where: { affiliateId: idOf(p), kind: 'loyalty_level_up' },
    });
    expect(mail.data).toMatchObject({ plan: 'Club Run', previousLevel: 'Cobre', bonusCents: 10_000 });
    const notice = await prisma.notification.findFirstOrThrow({
      where: { userId: p.user.id, category: 'loyalty' },
    });
    expect(notice.title).toContain('Silver');

    // The next sale earns the 2 points on top
    const eventId = await sale(p, new Date());
    expect(await prisma.commission.findFirst({ where: { eventId, kind: 'LOYALTY' } })).toMatchObject({
      amountCents: 200,
      loyaltyLevelId: silver.id,
    });

    // And the reports have both, the same as the commissions
    const range = {
      from: new Date().toISOString().slice(0, 10),
      to: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
    };
    await refreshDailyStats(prisma, { range });
    const sums = await reconcile(prisma, { ...range, affiliateId: idOf(p) });
    expect(sums).toMatchObject({ ok: true, aggregate: { loyaltyCents: 10_200 } });

    const list = await admin.client.request(url(plan.id, `/partners?level=${silver.id}`));
    expect(list.body).toMatchObject({
      total: 1,
      partners: [{ id: idOf(p), fixed: true, note: 'agreed on the phone', by: admin.user.name }],
    });
    expect((await admin.client.request(url(plan.id, `/partners?q=${code(q)}`))).body.total).toBe(1);
    const page = await admin.client.request(`/api/admin/affiliates/${idOf(p)}/loyalty`);
    expect(page.body).toMatchObject({ loyalty: { level: 1 }, standing: { note: 'agreed on the phone' } });

    const scoped = await signInStaff('super_admin');
    await prisma.user.update({ where: { id: scoped.user.id }, data: { dataScope: 'ASSIGNED' } });
    expect((await scoped.client.request(url(plan.id, '/partners'))).body.total).toBe(0);
    expect((await scoped.client.request(url(plan.id, '/history'))).body.total).toBe(0);
    expect((await give({ affiliateId: idOf(p), fixed: false, note: 'no right' }, scoped)).status).toBe(404);
    expect((await scoped.client.request(`/api/admin/affiliates/${idOf(p)}/loyalty`)).status).toBe(404);
    expect((await give({ affiliateId: idOf(p), fixed: false, note: 'no right' }, analyst)).status).toBe(403);

    const free = await give({ affiliateId: idOf(p), fixed: false, note: 'results decide again' });
    expect(free.body).toMatchObject({ levelName: 'Silver', bonusCents: 0 });
    expect((await mine()).fixed).toBe(false);
    const history = await admin.client.request(url(plan.id, '/history'));
    expect(history.body.changes.map((c: any) => c.cause)).toEqual(['STAFF', 'STAFF', 'START', 'START']);
    expect(await prisma.auditLog.count({ where: { action: 'loyalty.set_level', objectId: idOf(p) } })).toBe(
      2,
    );
  });

  it('keeps a KPI it uses from being archived', async () => {
    const made = await admin.client.request('/api/admin/kpis', {
      json: { key: `loy${run}`, label: `Loy ${run}`, formula: 'purchases * 2', kind: 'number' },
    });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    kpiId = (await prisma.kpiDefinition.findFirstOrThrow({ where: { key: `loy${run}` } })).id;
    const r = await put(
      plan.id,
      withLevel(docOf(plan), 2, {
        enter: { match: 'ALL', rules: [{ kpi: `loy${run}`, op: 'gte', value: 100 }] },
      }),
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const archive = await admin.client.request(`/api/admin/kpis/${kpiId}`, {
      method: 'PATCH',
      json: { status: 'ARCHIVED' },
    });
    expect(archive.status).toBe(409);
    expect(archive.body.error).toContain('loyalty plan Run club');
  });

  it('ends, keeps its history, and can be copied', async () => {
    expect((await admin.client.request(url(plan.id), { method: 'DELETE' })).status).toBe(409);
    const later = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const on = await admin.client.request(url(plan.id, '/actions'), { json: { action: 'end', at: later } });
    expect(on.body.plan).toMatchObject({ state: 'RUNNING', endsAt: later });
    expect((await mine()).endsAt).toBe(later);
    const off = await admin.client.request(url(plan.id, '/actions'), { json: { action: 'end', at: null } });
    expect(off.body.plan.endsAt).toBeNull();
    expect((await end(plan.id)).body.plan).toMatchObject({ state: 'ENDED', partners: 0, bonusCents: 10_000 });
    expect(await mine()).toBeNull();
    expect((await put(plan.id, docOf(plan))).status).toBe(409);
    const copy = await create({ copyOf: plan.id });
    expect(copy).toMatchObject({ name: 'Run club (copy)', state: 'DRAFT' });
    expect(copy.levels.map((l: any) => l.name)).toEqual(['Copper', 'Silver', 'Gold']);
    expect(copy.levels[0].id).not.toBe(plan.levels[0].id);
  });
});

describe('a second person (COM-13)', () => {
  const decide = (id: string, versionId: string, decision: string, who: Staff) =>
    who.client.request(url(id, '/decision'), { json: { versionId, decision } });

  it('approves the start and every change of the rules, never their own', async () => {
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: true } });
    let plan = await ownPlan();
    const asked = await start(plan.id);
    expect(asked).toMatchObject({ result: 'waiting', plan: { state: 'WAITING' } });
    const v1 = asked.plan.waiting.id;
    expect((await put(plan.id, docOf(asked.plan))).status).toBe(409);
    expect((await decide(plan.id, v1, 'approve', admin)).status).toBe(403);
    expect((await decide(plan.id, v1, 'approve', analyst)).status).toBe(403);
    // Rejected: a draft again. Asked again and approved: it runs
    expect((await decide(plan.id, v1, 'reject', second)).body.plan.state).toBe('DRAFT');
    await start(plan.id);
    const ok = await decide(plan.id, v1, 'approve', second);
    expect(ok.body.plan).toMatchObject({ state: 'RUNNING', partners: 2 });
    expect((await decide(plan.id, v1, 'approve', second)).status).toBe(409);

    // Names at once; new rules wait, and nothing moves until they are approved
    plan = ok.body.plan;
    const r = await put(plan.id, {
      ...withLevel(docOf(plan), 0, { name: 'Basic' }),
      grace: 4,
      effectiveFrom: new Date().toISOString(),
    });
    expect(r.body.rules).toBe('waiting');
    expect(r.body.plan.levels[0].name).toBe('Basic');
    expect((await mine()).grace).toBe(1);
    const more = await put(plan.id, { ...docOf(r.body.plan), grace: 5 });
    expect(more.status).toBe(409);
    expect(more.body.error).toMatch(/already waits for approval/);
    const yes = await decide(plan.id, r.body.plan.waiting.id, 'approve', second);
    expect(yes.body.plan).toMatchObject({ waiting: null, inForce: { rules: { grace: 4 } } });
    expect((await mine()).grace).toBe(4);
    expect(await prisma.auditLog.count({ where: { action: 'loyalty.approve', objectId: plan.id } })).toBe(2);
    await end(plan.id);
  });
});

// Only with the real worker running (WITH_WORKER=1), which settles when it starts and every
// TIER_SETTLEMENT_MINUTES: start the worker after this test, on its own: -t "real worker"
describe.runIf(process.env.WITH_WORKER === '1')('with the real worker running', () => {
  it('a month is decided, paid and told to the partner', { timeout: 420_000 }, async () => {
    const since = new Date();
    const month = (back: number) => new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth() - back, 1));
    const w = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
    await sale(w, new Date(month(1).getTime() + 9 * 86_400_000));
    const made = await create();
    const doc = withLevel({ ...docOf(made), affiliates: [code(w)], priority: 1 }, 1, {
      enter: { match: 'ALL', rules: [{ kpi: 'purchases', op: 'gte', value: 1 }] },
    });
    expect((await put(made.id, doc)).status).toBe(200);
    // Started at the beginning of last month, as far as the worker can see
    await prisma.$transaction([
      prisma.loyaltyPlanVersion.updateMany({
        where: { planId: made.id },
        data: { status: 'APPROVED', effectiveFrom: month(1) },
      }),
      prisma.loyaltyPlan.update({
        where: { id: made.id },
        data: { status: 'ACTIVE', startsAt: month(1) },
      }),
    ]);
    // After the ordinary email about the sale's commission
    await expect
      .poll(
        () =>
          prisma.emailMessage.count({
            where: { userId: w.user.id, kind: 'loyalty_level_up', status: 'SENT' },
          }),
        { timeout: 400_000, interval: 1_000 },
      )
      .toBe(1);
    const mail = await waitForEmail(w.email, since);
    expect(mail.Subject).toContain('You reached Silver');
    const bonus = await prisma.commission.findFirstOrThrow({
      where: { affiliateId: idOf(w), kind: 'LOYALTY_BONUS' },
    });
    expect(bonus).toMatchObject({ amountCents: 10_000, loyaltyPlanId: made.id });
    const changes = await prisma.loyaltyStanding.findMany({ where: { planId: made.id } });
    expect(changes.map((c) => c.cause).sort()).toEqual(['PERIOD', 'START']);
    await end(made.id);
  });
});
