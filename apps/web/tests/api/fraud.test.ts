/**
 * Fraud review against the running app (SPEC FRD-2, FRD-3, FRD-4, BEY-10): who may see and decide
 * the queue, approving and rejecting held sales (the partner earns only on approval), the rule
 * pack and its settings, a partner's risk and trust levels, the partners grid's risk filter, the
 * dashboard count, and what the partner sees. Its own partners and events.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let risk: Staff;
let analyst: Staff;
let marketing: Staff;
const run = randomBytes(3).toString('hex');
const source = `fraudapi_${run}`;
const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const plans: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
let savedRules: Prisma.FraudRuleCreateManyInput[] = [];
let savedSettings: Prisma.InputJsonValue = {};
const pp = new TestClient();
let p: Awaited<ReturnType<typeof partner>>;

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

/** A self-referral ("+tag" alias of the partner's email): 60 points, held for review */
async function heldSale(who: Awaited<ReturnType<typeof partner>>) {
  const [local, domain] = who.email.split('@');
  const trader = { externalId: uid('tr'), email: `${local}+t${++n}@${domain}`, country: 'GB' };
  const now = Date.now();
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: uid('su'),
      occurredAt: new Date(now - 7_200_000),
      trader,
      attribution: { referralCode: who.affiliate.referralCode },
      raw: {},
    },
    ctx,
  );
  const order = uid('ord');
  const r = await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: order,
      orderId: order,
      occurredAt: new Date(now - 3_600_000),
      trader,
      amountCents: 20_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
  );
  const review = await prisma.fraudReview.findUniqueOrThrow({ where: { eventId: r.eventId } });
  return { eventId: r.eventId, reviewId: review.id };
}

beforeAll(async () => {
  [admin, risk, analyst, marketing] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('risk'),
    signInStaff('analyst'),
    signInStaff('marketing'),
  ]);
  p = await partner();
  await pp.signIn(p.email, p.password);
  savedRules = (await prisma.fraudRule.findMany({ where: { brandId: DEFAULT_BRAND_ID } })).map((r) => ({
    ...r,
    params: (r.params ?? {}) as Prisma.InputJsonValue,
  }));
  savedSettings = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } }))
    .fraudSettings as Prisma.InputJsonValue;
});

afterAll(async () => {
  await prisma.fraudRule.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
  if (savedRules.length) await prisma.fraudRule.createMany({ data: savedRules });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { fraudSettings: savedSettings } });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
});

describe('the review queue (FRD-3)', () => {
  it('only roles with fraud.review see it', async () => {
    expect((await marketing.client.request('/api/admin/fraud/reviews')).status).toBe(403);
    expect((await analyst.client.request('/api/admin/fraud/reviews')).status).toBe(403);
    expect((await pp.request('/api/admin/fraud/reviews')).status).toBeGreaterThanOrEqual(401);
    expect((await risk.client.request('/api/admin/fraud/reviews')).status).toBe(200);
  });

  it('lists a held sale with why it was held and what it would earn; approving pays it', async () => {
    const s = await heldSale(p);
    const r = await risk.client.request(`/api/admin/fraud/reviews?affiliateId=${p.affiliate.id}`);
    expect(r.status).toBe(200);
    const row = r.body.reviews.find((x: { id: string }) => x.id === s.reviewId);
    expect(row).toMatchObject({
      status: 'PENDING',
      heldFor: 'score',
      threshold: 50,
      earnsCents: 2000,
      partner: { id: p.affiliate.id, referralCode: p.affiliate.referralCode },
      event: { type: 'PURCHASE', amountCents: 20_000, currency: 'USD' },
    });
    expect(row.score).toBeGreaterThanOrEqual(60);
    expect(row.reasons.map((x: { key: string }) => x.key)).toContain('self_referral');
    expect(r.body.counts.PENDING).toBeGreaterThanOrEqual(1);
    expect(await prisma.commission.count({ where: { eventId: s.eventId } })).toBe(0);

    // The partner sees it is being checked
    const mine = await pp.request('/api/affiliate/traders');
    expect(mine.body.traders.some((t: { inReview: number }) => t.inReview === 1)).toBe(true);

    const ok = await risk.client.request('/api/admin/fraud/reviews', {
      json: { ids: [s.reviewId], decision: 'APPROVED' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.done).toEqual([{ id: s.reviewId, commissions: 1 }]);
    expect(await prisma.commission.count({ where: { eventId: s.eventId } })).toBe(1);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'fraud_review.approved', objectId: s.eventId },
    });
    expect(audit?.actorId).toBe(risk.user.id);
    // Not twice
    const again = await risk.client.request('/api/admin/fraud/reviews', {
      json: { ids: [s.reviewId], decision: 'APPROVED' },
    });
    expect(again.status).toBe(409);
  });

  it('rejecting needs a reason, works on many at once, and never pays', async () => {
    const [a, b] = [await heldSale(p), await heldSale(p)];
    const noNote = await admin.client.request('/api/admin/fraud/reviews', {
      json: { ids: [a.reviewId], decision: 'REJECTED' },
    });
    expect(noNote.status).toBe(400);
    expect(noNote.body.error).toBe('Say why the sale is rejected');
    const r = await admin.client.request('/api/admin/fraud/reviews', {
      json: { ids: [a.reviewId, b.reviewId], decision: 'REJECTED', note: 'The partner’s own accounts' },
    });
    expect(r.status).toBe(200);
    expect(r.body.done).toHaveLength(2);
    expect(await prisma.commission.count({ where: { eventId: { in: [a.eventId, b.eventId] } } })).toBe(0);
    const rejected = await admin.client.request(
      `/api/admin/fraud/reviews?status=REJECTED&affiliateId=${p.affiliate.id}`,
    );
    expect(rejected.body.reviews).toHaveLength(2);
    expect(rejected.body.reviews[0]).toMatchObject({
      note: 'The partner’s own accounts',
      decidedBy: admin.user.name,
    });
  });

  it('the dashboard counts what is waiting', async () => {
    await heldSale(p);
    const d = await admin.client.request('/api/admin/dashboard');
    expect(d.body.queues.fraudReviews).toBe(await prisma.fraudReview.count({ where: { status: 'PENDING' } }));
  });
});

describe('rules and thresholds (FRD-2, BEY-10)', () => {
  it('reviewers see the rules; only fraud.manage changes them', async () => {
    const r = await risk.client.request('/api/admin/fraud/rules');
    expect(r.status).toBe(200);
    expect(r.body.rules).toHaveLength(14);
    expect(r.body.hashing).toBe(true);
    expect(r.body.canManage).toBe(true);
    const put = { rules: r.body.rules, settings: r.body.settings };
    expect((await marketing.client.request('/api/admin/fraud/rules')).status).toBe(403);
    expect(
      (await analyst.client.request('/api/admin/fraud/rules', { method: 'PUT', json: put })).status,
    ).toBe(403);
  });

  it('saves a rule change, the thresholds and staff’s own domains, and audits it', async () => {
    const r = await admin.client.request('/api/admin/fraud/rules');
    type Rule = {
      key: string;
      enabled: boolean;
      weight: number;
      params: Record<string, number>;
      domains: string[];
    };
    const rules = (r.body.rules as Rule[]).map((x) => ({
      key: x.key,
      enabled: x.key === 'country_mismatch' ? false : x.enabled,
      weight: x.key === 'click_flooding' ? 35 : x.weight,
      params: x.key === 'click_flooding' ? { ...x.params, clicks: 12 } : x.params,
      domains: x.key === 'disposable_email' ? ['@Burner-Test.example', 'burner-test.example'] : [],
    }));
    const settings = { ...r.body.settings, thresholds: { NEW: 35, STANDARD: 55, TRUSTED: 90 } };
    const saved = await admin.client.request('/api/admin/fraud/rules', {
      method: 'PUT',
      json: { rules, settings },
    });
    expect(saved.status).toBe(200);
    const after = await admin.client.request('/api/admin/fraud/rules');
    const by = (k: string) => (after.body.rules as Rule[]).find((x) => x.key === k);
    expect(by('country_mismatch')?.enabled).toBe(false);
    expect(by('click_flooding')).toMatchObject({ weight: 35, params: { clicks: 12, hours: 24 } });
    expect(by('disposable_email')?.domains).toEqual(['burner-test.example']);
    expect(after.body.settings.thresholds).toEqual({ NEW: 35, STANDARD: 55, TRUSTED: 90 });
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'fraud.rules_changed', actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit?.payload)).toContain('click_flooding');

    // Out of limits, or not a domain
    const bad = rules.map((x) =>
      x.key === 'click_flooding' ? { ...x, params: { clicks: 1, hours: 24 } } : x,
    );
    const r1 = await admin.client.request('/api/admin/fraud/rules', {
      method: 'PUT',
      json: { rules: bad, settings },
    });
    expect(r1.status).toBe(400);
    expect(r1.body.error).toContain('from 2 to 100000');
    const badDomain = rules.map((x) =>
      x.key === 'disposable_email' ? { ...x, domains: ['not a domain'] } : x,
    );
    const r2 = await admin.client.request('/api/admin/fraud/rules', {
      method: 'PUT',
      json: { rules: badDomain, settings },
    });
    expect(r2.status).toBe(400);
    const upside = { ...settings, bands: { medium: 70, high: 40 } };
    expect(
      (
        await admin.client.request('/api/admin/fraud/rules', {
          method: 'PUT',
          json: { rules, settings: upside },
        })
      ).status,
    ).toBe(400);
  });
});

describe('a partner’s risk and trust (FRD-4)', () => {
  it('shows the score and what it means; staff lock a level with a reason, then hand it back', async () => {
    const q = await partner();
    const v = await admin.client.request(`/api/admin/affiliates/${q.affiliate.id}/risk`);
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ level: 'LOW', locked: false, trustLevel: 'STANDARD', canManage: true });

    const noReason = await admin.client.request(`/api/admin/affiliates/${q.affiliate.id}/risk`, {
      method: 'PUT',
      json: { riskLevel: 'HIGH', reason: '' },
    });
    expect(noReason.status).toBe(400);
    const locked = await admin.client.request(`/api/admin/affiliates/${q.affiliate.id}/risk`, {
      method: 'PUT',
      json: { riskLevel: 'HIGH', trustLevel: 'NEW', reason: 'Chargebacks reported by the processor' },
    });
    expect(locked.status).toBe(200);
    expect(locked.body).toMatchObject({
      level: 'HIGH',
      locked: true,
      trustLevel: 'NEW',
      reviewEverySale: true,
      paymentsHeld: true,
    });
    expect(locked.body.holdDays).toBe(locked.body.baseHoldDays + 30 + 7);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'partner.risk_changed', objectId: q.affiliate.id },
    });
    expect(audit?.payload).toMatchObject({ reason: 'Chargebacks reported by the processor' });

    // The grid finds them by risk, and shows it
    const grid = await admin.client.request(
      `/api/admin/affiliates?risk=HIGH&q=${encodeURIComponent(q.email)}`,
    );
    expect(grid.body.rows).toHaveLength(1);
    expect(grid.body.rows[0].risk).toMatchObject({ level: 'HIGH', trust: 'NEW' });
    const low = await admin.client.request(`/api/admin/affiliates?risk=LOW&q=${encodeURIComponent(q.email)}`);
    expect(low.body.rows).toHaveLength(0);

    // Back to automatic: the rules set it again
    const auto = await admin.client.request(`/api/admin/affiliates/${q.affiliate.id}/risk`, {
      method: 'PUT',
      json: { riskLevel: null, reason: 'Cleared after checks' },
    });
    expect(auto.body).toMatchObject({ level: 'LOW', locked: false });
  });

  it('the risk team rechecks; others cannot change levels', async () => {
    const q = await partner();
    const re = await risk.client.request(`/api/admin/affiliates/${q.affiliate.id}/risk`, { method: 'POST' });
    expect(re.status).toBe(200);
    expect(re.body.updatedAt).toBeTruthy();
    const view = await analyst.client.request(`/api/admin/affiliates/${q.affiliate.id}/risk`);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ canManage: false, canReview: false, recent: [] });
    const change = await analyst.client.request(`/api/admin/affiliates/${q.affiliate.id}/risk`, {
      method: 'PUT',
      json: { trustLevel: 'TRUSTED', reason: 'Looks fine' },
    });
    expect(change.status).toBe(403);
  });
});
