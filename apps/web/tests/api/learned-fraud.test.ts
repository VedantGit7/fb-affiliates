/**
 * The learned fraud score's staff screen (P4 step 4.15, BEY-11): permission-gated, every setting
 * checked, changed and seen again, audited; training refused without enough decided sales and
 * done with them; switching on refused until enough confirmed and cleared sales; the review
 * queue shows the learned score next to the rules. The engine's own behaviour is tested in
 * packages/ingest/tests/learned-fraud.test.ts, on a brand of its own.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, prisma } from '../helpers/db';
import { signInStaff } from '../helpers/http';
import { keepLearned, seedDecidedSales } from '../helpers/learned';

const run = randomBytes(3).toString('hex');
type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let risk: Staff;
let finance: Staff;
let marketing: Staff;
let restore: () => Promise<void>;
let seeded: Awaited<ReturnType<typeof seedDecidedSales>> | null = null;
const since = new Date();
const body = (over: Record<string, unknown> = {}) => ({
  maxPoints: 25,
  reviewScore: 80,
  minConfirmed: 30,
  minCleared: 30,
  trainEveryDays: 14,
  signals: ['click_to_sale', 'country_mismatch', 'partner_age', 'amount'],
  ...over,
});
const put = (s: Staff, path: string, json: unknown) => s.client.request(path, { method: 'PUT', json });

beforeAll(async () => {
  [admin, risk, finance, marketing] = await Promise.all([
    signInStaff(),
    signInStaff('risk'),
    signInStaff('finance'),
    signInStaff('marketing'),
  ]);
  restore = await keepLearned();
  // Start from off, with no model, so the order of things is known
  await prisma.learnedFraudSettings.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
}, 60_000);

afterAll(async () => {
  await restore();
  await seeded?.remove();
  await cleanup();
}, 60_000);

describe('the learned fraud score screen (BEY-11)', () => {
  it('is for staff who review fraud; changing it is for those who manage it', async () => {
    expect((await finance.client.request('/api/admin/fraud/learned')).status).toBe(403);
    const seen = await risk.client.request('/api/admin/fraud/learned');
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({
      canManage: true,
      settings: { mode: 'off' },
      models: [],
      comparison: null,
    });
    expect(seen.body.signals.map((s: { key: string }) => s.key)).toContain('click_to_sale');
    expect((await put(marketing, '/api/admin/fraud/learned', body())).status).toBe(403);
    expect((await put(finance, '/api/admin/fraud/learned/mode', { mode: 'watch' })).status).toBe(403);
    expect((await finance.client.request('/api/admin/fraud/learned/train', { method: 'POST' })).status).toBe(
      403,
    );
    expect((await put(finance, '/api/admin/fraud/learned/model', { modelId: 'x' })).status).toBe(403);
  });

  it('checks every setting, saves it, shows it again and audits it', async () => {
    const bad = async (over: Record<string, unknown>) => {
      const r = await put(risk, '/api/admin/fraud/learned', body(over));
      expect(r.status).toBe(400);
      return r.body.error as string;
    };
    expect(await bad({ maxPoints: 101 })).toMatch(/Points it adds at most: a whole number from 0 to 100/);
    expect(await bad({ reviewScore: 0 })).toMatch(/Review from learned score/);
    expect(await bad({ minConfirmed: 5 })).toMatch(/Confirmed sales needed: a whole number from 10/);
    expect(await bad({ trainEveryDays: 2.5 })).toMatch(/Train every/);
    expect(await bad({ signals: [] })).toMatch(/at least one signal/);
    expect(await bad({ signals: ['astrology'] })).toMatch(/no signal astrology/);
    expect(await bad({ mode: 'on' })).toBeTruthy();
    const ok = await put(risk, '/api/admin/fraud/learned', body());
    expect(ok.status).toBe(200);
    const seen = await risk.client.request('/api/admin/fraud/learned');
    expect(seen.body.settings).toEqual({ mode: 'off', ...body() });
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'fraud.learned_settings_changed', createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ after: { maxPoints: 25, reviewScore: 80, trainEveryDays: 14 } });
  });

  it('training needs enough decided sales; with them it trains, measured against the rules', async () => {
    const { counts } = (await risk.client.request('/api/admin/fraud/learned')).body;
    if (counts.confirmed < 10 || counts.cleared < 10) {
      const r = await risk.client.request('/api/admin/fraud/learned/train', { method: 'POST' });
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(/at least 10 confirmed and 10 cleared/);
    }
    seeded = await seedDecidedSales(80, run);
    const t = await risk.client.request('/api/admin/fraud/learned/train', { method: 'POST' });
    expect(t.status).toBe(200);
    expect(t.body.trained).toMatchObject({ ok: true, becameActive: true });
    const m = t.body.models[0];
    expect(m).toMatchObject({ active: true, trigger: 'staff', signals: body().signals });
    expect(m.confirmed).toBeGreaterThanOrEqual(40);
    expect(m.modelRank).toBeGreaterThan(m.rulesRank);
    expect(t.body.counts.confirmed).toBeGreaterThanOrEqual(40);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'fraud.learned_trained', createdAt: { gte: since } },
    });
    expect(audit?.payload).toMatchObject({ modelId: m.id, becameActive: true });
  }, 120_000);

  it('switching on is refused until enough confirmed and cleared sales; watching is always allowed', async () => {
    expect(
      (await put(risk, '/api/admin/fraud/learned', body({ minConfirmed: 5000, minCleared: 5000 }))).status,
    ).toBe(200);
    const on = await put(risk, '/api/admin/fraud/learned/mode', { mode: 'on' });
    expect(on.status).toBe(409);
    expect(on.body.error).toMatch(/cannot be switched on yet: .*5000 are needed/);
    expect((await put(risk, '/api/admin/fraud/learned/mode', { mode: 'maybe' })).status).toBe(400);
    const watch = await put(risk, '/api/admin/fraud/learned/mode', { mode: 'watch' });
    expect(watch.status).toBe(200);
    expect(watch.body.settings.mode).toBe('watch');
    expect(watch.body.models[0].cannotSwitchOn[0]).toMatch(/5000 are needed/);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'fraud.learned_mode_changed', createdAt: { gte: since } },
    });
    expect(audit?.payload).toEqual({ from: 'off', to: 'watch' });
    expect((await put(risk, '/api/admin/fraud/learned/model', { modelId: 'nope' })).status).toBe(404);
    await put(risk, '/api/admin/fraud/learned/mode', { mode: 'off' });
  });

  it('the review queue shows the learned score next to the rules', async () => {
    const affiliateId = seeded?.affiliates[0] as string;
    const model = await prisma.fraudModel.findFirstOrThrow({
      where: { brandId: DEFAULT_BRAND_ID },
      orderBy: { createdAt: 'desc' },
    });
    const ev = await prisma.platformEvent.create({
      data: {
        source: `learned_${run}`,
        type: 'PURCHASE',
        externalId: `held-${run}`,
        affiliateId,
        occurredAt: new Date(),
        status: 'PROCESSED',
        riskScore: 0,
        riskReasons: [],
        reviewStatus: 'PENDING',
        learnedScore: 91,
        learnedReasons: [{ input: 'click_to_sale', raises: true, text: 'Bought 3 minutes after the click' }],
        learnedModelId: model.id,
      },
    });
    await prisma.fraudReview.create({
      data: { eventId: ev.id, affiliateId, score: 0, heldFor: 'learned', threshold: 85, reasons: [] },
    });
    const r = await admin.client.request(`/api/admin/fraud/reviews?affiliateId=${affiliateId}`);
    expect(r.status).toBe(200);
    const row = (r.body.reviews as { event: { id: string }; learned: unknown; heldFor: string }[]).find(
      (x) => x.event.id === ev.id,
    );
    expect(row).toMatchObject({
      heldFor: 'learned',
      learned: {
        score: 91,
        added: null,
        reasons: [{ text: 'Bought 3 minutes after the click', raises: true }],
      },
    });
  });
});
