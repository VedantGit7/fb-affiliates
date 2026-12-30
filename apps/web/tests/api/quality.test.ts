/**
 * Customer quality rules against the running app (SPEC DRM-1; OPEN-ITEMS 4.2): staff manage the
 * rules (fraud.manage, audited); a matching sale waits out the window earning nothing and not
 * counting toward tiers; when the window ends it is released, sent to review or rejected by what
 * the customer did; staff decide with a message for the partner; the partner sees why and is
 * notified; a quality rejection does not count against the partner's fraud risk.
 *
 * Rules are brand-wide, so these only match customers from Antarctica (AQ), which no other test
 * uses. The window is ended by calling the worker's job with a later clock, so the running worker
 * (on the real clock) never settles these sales first.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { partnerTotals } from '@fb/engine';
import { ingestEvent, settleQualityHolds } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let risk: Staff;
let analyst: Staff;
const run = randomBytes(3).toString('hex');
const source = `qualityapi_${run}`;
const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const plans: string[] = [];
const ruleIds: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
const pp = new TestClient();
let p: Awaited<ReturnType<typeof partner>>;
const H = 3_600_000;
const t0 = Date.now();

async function partner() {
  const u = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!u.affiliate) throw new Error('No partner made');
  const plan = await prisma.commissionPlan.create({
    data: {
      name: uid('plan'),
      type: 'REVSHARE',
      revSharePercent: 10,
      revShareScope: 'ALL_PURCHASES',
      holdDays: 7,
    },
  });
  plans.push(plan.id);
  await prisma.planAssignment.create({
    data: { planId: plan.id, affiliateId: u.affiliate.id, effectiveFrom: new Date('2026-01-01') },
  });
  return { ...u, affiliate: u.affiliate };
}

async function trader(country = 'AQ') {
  const t = { externalId: uid('tr'), email: `${uid('cust')}@example.org`, country };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: uid('su'),
      occurredAt: new Date(t0 - 20 * H),
      trader: t,
      attribution: { referralCode: p.affiliate.referralCode },
      raw: {},
    },
    ctx,
  );
  return t;
}

async function purchase(t: { externalId: string }, cents: number, at: Date) {
  const order = uid('ord');
  const r = await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: order,
      orderId: order,
      occurredAt: at,
      trader: t,
      amountCents: cents,
      currency: 'USD',
      raw: {},
    },
    ctx,
  );
  return { eventId: r.eventId, order };
}

async function refund(t: { externalId: string }, order: string, cents: number, at: Date) {
  await ingestEvent(
    prisma,
    {
      type: 'REFUND',
      externalId: uid('rf'),
      orderId: order,
      occurredAt: at,
      trader: t,
      amountCents: cents,
      currency: 'USD',
      raw: {},
    },
    ctx,
  );
}

const reviewOf = (eventId: string) => prisma.fraudReview.findUniqueOrThrow({ where: { eventId } });
const earned = (eventId: string) =>
  prisma.commission.count({ where: { eventId, affiliateId: p.affiliate.id, tierLevel: 0 } });

const refundRule = {
  name: `Refunds ${run}`,
  event: 'FIRST_PURCHASE',
  check: 'REFUND',
  percent: '50',
  durationHours: 48,
  countries: ['aq'],
};
const tradingRule = {
  name: `Big buys trade ${run}`,
  event: 'PURCHASE',
  check: 'NO_TRADING',
  minTrades: 1,
  durationHours: 24,
  action: 'REJECT',
  countries: ['AQ'],
  minAmountCents: 50_000,
  partnerMessage: 'Big purchases count once the customer trades.',
};

beforeAll(async () => {
  [admin, risk, analyst] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('risk'),
    signInStaff('analyst'),
  ]);
  p = await partner();
  await pp.signIn(p.email, p.password);
});

afterAll(async () => {
  await prisma.qualityRule.deleteMany({ where: { id: { in: ruleIds } } });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
});

describe('quality rules', () => {
  it('only fraud staff see them and only fraud.manage changes them', async () => {
    expect((await analyst.client.request('/api/admin/fraud/quality-rules')).status).toBe(403);
    expect((await admin.client.request('/api/admin/fraud/quality-rules')).status).toBe(200);
    expect(
      (await analyst.client.request('/api/admin/fraud/quality-rules', { json: refundRule })).status,
    ).toBe(403);
  });

  it('checks a rule before saving it', async () => {
    const bad = async (json: Record<string, unknown>) => {
      const res = await risk.client.request('/api/admin/fraud/quality-rules', { json });
      expect(res.status).toBe(400);
      return res.body.error as string;
    };
    expect(await bad({ ...refundRule, percent: undefined })).toMatch(/percentage refunded/);
    expect(await bad({ ...tradingRule, minTrades: undefined })).toMatch(/trades needed/);
    expect(await bad({ ...refundRule, durationHours: 721 })).toMatch(/durationHours/);
    expect(await bad({ ...refundRule, countries: ['Antarctica'] })).toMatch(/countries/);
    expect(await bad({ ...refundRule, bogus: 1 })).toBeTruthy();
  });

  it('makes, changes and audits rules', async () => {
    for (const json of [refundRule, tradingRule]) {
      const res = await risk.client.request('/api/admin/fraud/quality-rules', { json });
      expect(res.status).toBe(201);
      const { rule } = res.body;
      ruleIds.push(rule.id);
    }
    const list = (await admin.client.request('/api/admin/fraud/quality-rules')).body;
    const mine = list.rules.filter((r: { id: string }) => ruleIds.includes(r.id));
    expect(mine.map((r: { text: string }) => r.text)).toEqual([
      'First purchases from AQ wait 2 days; sent to review if refunded 50% or more',
      'Purchases from AQ worth at least 500.00 wait 1 day; rejected if fewer than 1 trade opened',
    ]);
    expect(mine[0].partnerText).toBe(
      "We check new customers' first purchases for 2 days: the sale counts if, by then, the customer has not refunded 50% or more of it.",
    );
    expect(mine[1].partnerText).toBe('Big purchases count once the customer trades.');
    expect(list.canManage).toBe(true);

    // Off and on again
    const id = ruleIds[0] as string;
    const off = await risk.client.request(`/api/admin/fraud/quality-rules/${id}`, {
      method: 'PUT',
      json: { ...refundRule, enabled: false },
    });
    expect(off.status).toBe(200);
    expect(off.body.rule.enabled).toBe(false);
    await risk.client.request(`/api/admin/fraud/quality-rules/${id}`, { method: 'PUT', json: refundRule });
    const audit = await prisma.auditLog.findMany({ where: { objectId: id }, orderBy: { createdAt: 'asc' } });
    expect(audit.map((a) => a.action)).toEqual([
      'quality_rule.created',
      'quality_rule.updated',
      'quality_rule.updated',
    ]);
    expect(
      (await risk.client.request('/api/admin/fraud/quality-rules/nope', { method: 'PUT', json: refundRule }))
        .status,
    ).toBe(404);
  });
});

describe('a held sale', () => {
  let released: { eventId: string; order: string; t: Awaited<ReturnType<typeof trader>> };
  let refunded: { eventId: string };
  let bigBuy: { eventId: string };
  let waiting: { eventId: string };
  let outside: { eventId: string };

  beforeAll(async () => {
    // Held: a clean first purchase, a first purchase refunded inside the window, a big second
    // purchase without trading; and one still inside its window
    const a = await trader();
    released = { ...(await purchase(a, 20_000, new Date(t0 - 10 * H))), t: a };
    const b = await trader();
    const sale = await purchase(b, 20_000, new Date(t0 - 10 * H));
    await refund(b, sale.order, 15_000, new Date(t0 - 9 * H));
    refunded = sale;
    bigBuy = await purchase(a, 60_000, new Date(t0 - 9 * H));
    waiting = await purchase(await trader(), 20_000, new Date(t0 - H));
    // Not matched: a customer from elsewhere earns at once
    outside = await purchase(await trader('GB'), 20_000, new Date(t0 - 10 * H));
  });

  it('earns nothing and does not count toward tiers while it waits', async () => {
    expect(await earned(outside.eventId)).toBe(1);
    for (const s of [released, refunded, bigBuy, waiting]) {
      const r = await reviewOf(s.eventId);
      expect(r).toMatchObject({ status: 'PENDING', heldFor: 'quality_window' });
      expect(await earned(s.eventId)).toBe(0);
    }
    expect((await reviewOf(released.eventId)).holdUntil?.toISOString()).toBe(
      new Date(t0 - 10 * H + 48 * H).toISOString(),
    );
    const totals = await partnerTotals(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId: p.affiliate.id,
      from: new Date(t0 - 30 * H),
      to: new Date(t0 + H),
    });
    expect(totals.purchases).toBe(1);
    expect(totals.firstPurchases).toBe(1);
  });

  it('shows staff the window, not as a sale to decide', async () => {
    const q = `affiliateId=${p.affiliate.id}`;
    const waitingTab = (await risk.client.request(`/api/admin/fraud/reviews?status=WAITING&${q}`)).body;
    expect(waitingTab.counts).toMatchObject({ PENDING: 0, WAITING: 4 });
    const row = waitingTab.reviews.find((r: { event: { id: string } }) => r.event.id === released.eventId);
    expect(row).toMatchObject({ kind: 'quality', heldFor: 'quality_window', earnsCents: 2000 });
    expect(row.rules.map((r: { name: string }) => r.name)).toEqual([refundRule.name]);
    const fraudOnly = (await risk.client.request(`/api/admin/fraud/reviews?status=WAITING&held=fraud&${q}`))
      .body;
    expect(fraudOnly.total).toBe(0);
  });

  it('tells the partner what the check is and when it ends', async () => {
    const res = await pp.request('/api/affiliate/sale-reviews');
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.counts).toEqual({ checking: 4, in_review: 0, rejected: 0 });
    const first = body.sales.find((s: { netCents: number; state: string }) => s.netCents === 60_000);
    expect(first).toMatchObject({ state: 'checking', message: tradingRule.partnerMessage });
    expect(first.until).toBeTruthy();
    // Nothing about fraud scores
    expect(JSON.stringify(body)).not.toMatch(/score|reasons/);
  });

  it('when the window ends: released, to review, or rejected by the rule', async () => {
    await settleQualityHolds(prisma, { now: new Date(t0 + 40 * H) });

    const ok = await reviewOf(released.eventId);
    expect(ok).toMatchObject({ status: 'APPROVED', note: 'Passed the customer quality check' });
    expect(ok.reasons).toEqual([
      expect.objectContaining({ failed: false, detail: 'nothing refunded within 2 days' }),
    ]);
    expect(await earned(released.eventId)).toBe(1);

    const review = await reviewOf(refunded.eventId);
    expect(review).toMatchObject({ status: 'PENDING', heldFor: 'quality' });
    expect(review.reasons).toEqual([
      expect.objectContaining({
        failed: true,
        detail: '75% of the sale refunded or charged back within 2 days (fails from 50%)',
      }),
    ]);
    expect(await earned(refunded.eventId)).toBe(0);

    const rejected = await reviewOf(bigBuy.eventId);
    expect(rejected).toMatchObject({
      status: 'REJECTED',
      partnerNote: 'Big purchases count once the customer trades. This customer did not meet that.',
    });
    expect(rejected.note).toMatch(/0 trades opened within 1 day \(needs 1\)/);
    expect(await earned(bigBuy.eventId)).toBe(0);

    expect((await reviewOf(waiting.eventId)).heldFor).toBe('quality_window');

    // The partner heard about the review and the rejection; staff about the review
    const notes = await prisma.notification.findMany({
      where: { userId: p.user.id, category: 'sale_reviews' },
    });
    expect(notes.map((x) => x.kind).sort()).toEqual(['partner.sale_in_review', 'partner.sale_rejected']);
    // ...and by email too, with the reason, unless they turned it off (6.69)
    const mails = await prisma.emailMessage.findMany({
      where: { userId: p.user.id, kind: { in: ['sale_in_review', 'sale_rejected'] } },
      orderBy: { kind: 'asc' },
    });
    expect(mails.map((m) => [m.kind, m.status])).toEqual([
      ['sale_in_review', 'QUEUED'],
      ['sale_rejected', 'QUEUED'],
    ]);
    expect(mails[1].data).toMatchObject({
      reason: 'Big purchases count once the customer trades. This customer did not meet that.',
    });
    expect(mails[0].subject).toMatch(/in review/);
    const staffNote = await prisma.notification.findFirst({
      where: { kind: 'staff.quality_hold', body: { contains: refundRule.name } },
    });
    expect(staffNote?.url).toBe('/admin/fraud?held=quality');
  });

  it('staff decide the failed one, with a message for the partner', async () => {
    const list = (
      await risk.client.request(`/api/admin/fraud/reviews?held=quality&affiliateId=${p.affiliate.id}`)
    ).body;
    expect(list.counts).toMatchObject({ PENDING: 1, WAITING: 1, APPROVED: 1, REJECTED: 1 });
    const id = list.reviews[0].id as string;
    const res = await risk.client.request('/api/admin/fraud/reviews', {
      json: {
        ids: [id],
        decision: 'REJECTED',
        note: 'Refunded most of it the next morning',
        partnerNote: 'The customer refunded most of the purchase within two days.',
      },
    });
    expect(res.status).toBe(200);
    const done = await reviewOf(refunded.eventId);
    expect(done).toMatchObject({
      status: 'REJECTED',
      partnerNote: 'The customer refunded most of the purchase within two days.',
    });
    // A quality rejection says nothing about the partner's fraud
    const a = await prisma.affiliate.findUniqueOrThrow({ where: { id: p.affiliate.id } });
    expect(JSON.stringify(a.riskReasons ?? [])).not.toMatch(/rejected_sales/);
    // ...and the partner sees both rejections, and why
    const body = (await pp.request('/api/affiliate/sale-reviews')).body;
    expect(body.counts).toEqual({ checking: 1, in_review: 0, rejected: 2 });
    expect(body.sales.map((s: { message: string }) => s.message)).toEqual(
      expect.arrayContaining([
        'The customer refunded most of the purchase within two days.',
        'Big purchases count once the customer trades. This customer did not meet that.',
      ]),
    );
    const traders = (await pp.request('/api/affiliate/traders')).body;
    const t = traders.traders.find((x: { externalId: string }) => x.externalId === released.t.externalId);
    expect(t).toMatchObject({ rejected: 1, inReview: 0 });
  });

  it('staff can release a sale before its window ends', async () => {
    const list = (
      await risk.client.request(`/api/admin/fraud/reviews?status=WAITING&affiliateId=${p.affiliate.id}`)
    ).body;
    const res = await risk.client.request('/api/admin/fraud/reviews', {
      json: { ids: [list.reviews[0].id], decision: 'APPROVED' },
    });
    expect(res.body.done[0].commissions).toBe(1);
    expect(await earned(waiting.eventId)).toBe(1);
    // A decided sale is not settled again
    expect(await settleQualityHolds(prisma, { now: new Date(t0 + 100 * H) })).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ eventId: waiting.eventId })]),
    );
  });

  it('a deleted rule stops holding new sales; held ones keep their rule', async () => {
    for (const id of ruleIds) {
      const res = await risk.client.request(`/api/admin/fraud/quality-rules/${id}`, { method: 'DELETE' });
      expect(res.status).toBe(204);
    }
    const s = await purchase(await trader(), 20_000, new Date());
    expect(await earned(s.eventId)).toBe(1);
    expect(await prisma.fraudReview.count({ where: { eventId: s.eventId } })).toBe(0);
    expect((await reviewOf(refunded.eventId)).rules).toEqual([
      expect.objectContaining({ name: refundRule.name }),
    ]);
  });
});
