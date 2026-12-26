/**
 * The learned fraud score (P4 step 4.15, BEY-11) against the real database, on made-up cases in a
 * brand of its own: training needs enough decided sales and is measured against the rules on
 * sales it never saw; watching stores a score and changes nothing; switching on needs enough
 * cases and a better result than the rules, adds at most the points staff set and sends a sale to
 * review from the score they set, never rejects it; staff go back to an older model; the worker
 * trains when due.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, type Prisma } from '@fb/db';
import {
  assessEvent,
  compareWithStaff,
  decidedCounts,
  fraudContext,
  LEARNED_KEY,
  LearnedError,
  setLearnedMode,
  trainDueModels,
  trainModel,
  useModel,
} from '@fb/engine';
import { FRAUD_RULE_KEYS } from '@fb/shared/fraud';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const brandId = `lf${run}`;
const DAY = 86_400_000;
const T0 = new Date('2026-06-01T12:00:00Z');
const users: string[] = [];
const young: string[] = [];
const old: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

/** A seeded generator, so the made-up cases are the same every run */
let seed = 42;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};

async function partner(createdAt: Date) {
  const u = await prisma.user.create({
    data: { email: `lf.${run}.${++n}@fb.test`, name: `Learned ${n}`, role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(u.id);
  const a = await prisma.affiliate.create({
    data: {
      brandId,
      userId: u.id,
      status: 'ACTIVE',
      referralCode: `LF${randomBytes(4).toString('hex')}`,
      createdAt,
    },
  });
  return a.id;
}

/**
 * A processed sale. Fraud-like: bought minutes after the click, from another country, through a
 * young partner. Clean: days after the click, same country, a partner of long standing.
 */
async function sale(opts: { risky: boolean; at: Date; affiliateId: string; ruleFired?: boolean }) {
  const { risky, at, affiliateId } = opts;
  const click = await prisma.click.create({
    data: {
      brandId,
      affiliateId,
      country: risky && rnd() < 0.8 ? 'NG' : 'GB',
      createdAt: new Date(at.getTime() - (risky ? (2 + rnd() * 15) * 60_000 : (1 + rnd() * 6) * DAY)),
    },
  });
  const trader = await prisma.trader.create({
    data: {
      brandId,
      platform: 'sim',
      externalId: uid('tr'),
      country: 'GB',
      affiliateId,
      clickId: click.id,
      signedUpAt: new Date(at.getTime() - (risky ? 60_000 * (1 + rnd() * 5) : DAY * (1 + rnd() * 3))),
    },
  });
  const reasons = opts.ruleFired
    ? [{ key: 'fast_conversion', label: 'Fast conversion', points: 30, detail: 'made up' }]
    : [];
  return prisma.platformEvent.create({
    data: {
      brandId,
      source: 'sim',
      type: 'PURCHASE',
      externalId: uid('ord'),
      traderId: trader.id,
      affiliateId,
      occurredAt: at,
      status: 'PROCESSED',
      netBaseCents: Math.round(5000 + rnd() * 40_000),
      isFirstPurchase: true,
      riskScore: reasons.reduce((s, r) => s + r.points, 0),
      riskReasons: reasons as unknown as Prisma.InputJsonArray,
    },
  });
}

/** `count` decided sales, half confirmed as fraud and half cleared; the rules catch both alike */
async function decided(count: number, from: Date) {
  for (let i = 0; i < count; i++) {
    const risky = i % 2 === 0;
    const at = new Date(from.getTime() + i * 3_600_000);
    const pool = risky ? young : old;
    const affiliateId = pool[i % pool.length] as string;
    const ev = await sale({ risky, at, affiliateId, ruleFired: rnd() < 0.4 });
    await prisma.fraudReview.create({
      data: {
        brandId,
        eventId: ev.id,
        affiliateId,
        score: ev.riskScore ?? 0,
        heldFor: 'score',
        threshold: 30,
        status: risky ? 'REJECTED' : 'APPROVED',
        decidedAt: new Date(at.getTime() + DAY),
      },
    });
  }
}

const settings = (data: Prisma.LearnedFraudSettingsUncheckedUpdateInput) =>
  prisma.learnedFraudSettings.upsert({
    where: { brandId },
    create: { ...(data as Prisma.LearnedFraudSettingsUncheckedCreateInput), brandId },
    update: data,
  });

async function assess(eventId: string) {
  const context = await fraudContext(prisma, brandId);
  const a = await prisma.$transaction((tx) => assessEvent(tx, eventId, { context, secret: null }));
  const ev = await prisma.platformEvent.findUniqueOrThrow({ where: { id: eventId } });
  const review = await prisma.fraudReview.findUnique({ where: { eventId } });
  return { a, ev, review };
}

beforeAll(async () => {
  await prisma.brand.create({ data: { id: brandId, name: `Learned fraud ${run}` } });
  // The rule pack is switched off in this brand, so what holds a sale here is the learned score
  await prisma.fraudRule.createMany({
    data: FRAUD_RULE_KEYS.map((key) => ({ brandId, key, enabled: false, weight: 0 })),
  });
  for (let i = 0; i < 4; i++) young.push(await partner(new Date(T0.getTime() - 3 * DAY)));
  for (let i = 0; i < 4; i++) old.push(await partner(new Date(T0.getTime() - 500 * DAY)));
}, 60_000);

afterAll(async () => {
  await prisma.fraudReview.deleteMany({ where: { brandId } });
  await prisma.platformEvent.deleteMany({ where: { brandId } });
  await prisma.trader.deleteMany({ where: { brandId } });
  await prisma.click.deleteMany({ where: { brandId } });
  await prisma.fraudModel.deleteMany({ where: { brandId } });
  await prisma.affiliate.deleteMany({ where: { brandId } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  // The worker's integrity check may have looked at the brand while the test ran
  await prisma.integrityCheck.deleteMany({ where: { brandId } });
  await prisma.systemIncident.deleteMany({ where: { brandId } });
  await prisma.brand.delete({ where: { id: brandId } }).catch((e) => console.warn('brand left behind', e));
  await prisma.$disconnect();
}, 60_000);

describe('the learned fraud score (BEY-11)', () => {
  let first = '';

  it('needs enough decided sales to train at all', async () => {
    await decided(10, T0);
    const r = await trainModel(prisma, brandId, { trigger: 'staff' });
    expect(r).toEqual({
      ok: false,
      reason: expect.stringMatching(/at least 10 confirmed and 10 cleared.*5 and 5/),
    });
    expect(await prisma.fraudModel.count({ where: { brandId } })).toBe(0);
  }, 60_000);

  it('trains on what staff decided and is measured against the rules on sales it never saw', async () => {
    await decided(110, new Date(T0.getTime() + 2 * DAY));
    expect(await decidedCounts(prisma, brandId)).toEqual({ confirmed: 60, cleared: 60 });
    const r = await trainModel(prisma, brandId, { trigger: 'staff' });
    if (!r.ok) throw new Error(r.reason);
    expect(r.version).toBe(1);
    expect(r.becameActive).toBe(true);
    first = r.modelId;
    const m = await prisma.fraudModel.findUniqueOrThrow({ where: { id: r.modelId } });
    expect(m).toMatchObject({ brandId, confirmed: 60, cleared: 60, trigger: 'staff' });
    expect(m.heldBack).toBeGreaterThan(10);
    expect(m.modelRank).toBeGreaterThan(0.9);
    expect(m.rulesRank).toBeLessThan(0.75);
    expect(m.modelRank as number).toBeGreaterThan(m.rulesRank as number);
    expect((await prisma.learnedFraudSettings.findUniqueOrThrow({ where: { brandId } })).activeModelId).toBe(
      m.id,
    );
  }, 120_000);

  it('off: nothing is scored', async () => {
    const ev = await sale({
      risky: true,
      at: new Date(T0.getTime() + 20 * DAY),
      affiliateId: young[0] as string,
    });
    const { a, ev: after } = await assess(ev.id);
    expect(a?.learnedScore).toBeNull();
    expect(after.learnedScore).toBeNull();
  });

  it('watching: the score and its reasons are stored next to the rules and change nothing', async () => {
    await setLearnedMode(prisma, brandId, 'watch');
    const ev = await sale({
      risky: true,
      at: new Date(T0.getTime() + 21 * DAY),
      affiliateId: young[1] as string,
    });
    const { a, ev: after, review } = await assess(ev.id);
    expect(a?.learnedScore).toBeGreaterThanOrEqual(85);
    expect(after.learnedScore).toBe(a?.learnedScore);
    expect(after.learnedModelId).toBe(first);
    const reasons = after.learnedReasons as { text: string; raises: boolean }[];
    expect(reasons.length).toBeGreaterThan(0);
    expect(
      reasons.some((r) => /after the click|another country|joined \d+ days? before|rejected/.test(r.text)),
    ).toBe(true);
    // Changes nothing: no points, not held
    expect(after.riskScore).toBe(0);
    expect((after.riskReasons as { key: string }[]).some((r) => r.key === LEARNED_KEY)).toBe(false);
    expect(a?.heldFor).toBeNull();
    expect(review).toBeNull();
    const calm = await sale({
      risky: false,
      at: new Date(T0.getTime() + 21 * DAY),
      affiliateId: old[1] as string,
    });
    expect((await assess(calm.id)).a?.learnedScore).toBeLessThan(20);
  });

  it('switching on needs the confirmed and cleared sales staff set, and a better result than the rules', async () => {
    await settings({ minConfirmed: 200, minCleared: 200 });
    await expect(setLearnedMode(prisma, brandId, 'on')).rejects.toThrow(/60 confirmed sales; 200 are needed/);
    await settings({ minConfirmed: 50, minCleared: 50 });
    await setLearnedMode(prisma, brandId, 'on');
    expect((await prisma.learnedFraudSettings.findUniqueOrThrow({ where: { brandId } })).mode).toBe('on');
  });

  it('on: adds at most the points staff set and sends to review from their score, never rejects', async () => {
    await settings({ maxPoints: 20, reviewScore: 85 });
    const ev = await sale({
      risky: true,
      at: new Date(T0.getTime() + 22 * DAY),
      affiliateId: young[2] as string,
    });
    const { a, ev: after, review } = await assess(ev.id);
    const added = (after.riskReasons as { key: string; points: number; detail: string }[]).find(
      (r) => r.key === LEARNED_KEY,
    );
    expect(added?.points).toBeGreaterThan(15);
    expect(added?.points).toBeLessThanOrEqual(20);
    expect(added?.detail).toMatch(/^Scored \d+ of 100 \(model 1\): .*(raises it)/);
    expect(after.riskScore).toBe(added?.points);
    expect(a?.heldFor).toBe('learned');
    expect(after.reviewStatus).toBe('PENDING');
    expect(review).toMatchObject({ heldFor: 'learned', threshold: 85, status: 'PENDING' });

    // Staff change the points and the review score; the next sale sees them
    await settings({ maxPoints: 50, reviewScore: 100 });
    const next = await sale({
      risky: true,
      at: new Date(T0.getTime() + 22 * DAY),
      affiliateId: young[3] as string,
    });
    const b = await assess(next.id);
    const points = (b.ev.riskReasons as { key: string; points: number }[]).find(
      (r) => r.key === LEARNED_KEY,
    )?.points;
    expect(points).toBeGreaterThan(40);
    expect(points).toBeLessThanOrEqual(50);
    if ((b.a?.learnedScore ?? 0) < 100) expect(b.a?.heldFor).toBeNull();

    // A clean sale gets next to nothing and earns as usual
    const calm = await sale({
      risky: false,
      at: new Date(T0.getTime() + 22 * DAY),
      affiliateId: old[2] as string,
    });
    const c = await assess(calm.id);
    expect(c.a?.heldFor).toBeNull();
    expect(c.ev.riskScore).toBeLessThan(10);
    await settings({ maxPoints: 20, reviewScore: 85 });
  });

  it('compares its scores with what staff then decided', async () => {
    const held = await prisma.fraudReview.findFirstOrThrow({ where: { brandId, heldFor: 'learned' } });
    await prisma.fraudReview.update({
      where: { id: held.id },
      data: { status: 'REJECTED', decidedAt: new Date() },
    });
    const cmp = await compareWithStaff(prisma, brandId);
    expect(cmp).toMatchObject({ cases: 1, confirmed: 1, cleared: 0, confirmedCaught: 1, clearedFlagged: 0 });
    expect(cmp.learnedRank).toBeNull();
  });

  it('while on, a new model waits for staff; they choose it or go back to an older one', async () => {
    const r = await trainModel(prisma, brandId, { trigger: 'staff' });
    if (!r.ok) throw new Error(r.reason);
    expect(r).toMatchObject({ version: 2, becameActive: false });
    const s = () => prisma.learnedFraudSettings.findUniqueOrThrow({ where: { brandId } });
    expect((await s()).activeModelId).toBe(first);
    await useModel(prisma, brandId, r.modelId);
    expect((await s()).activeModelId).toBe(r.modelId);
    await useModel(prisma, brandId, first);
    expect((await s()).activeModelId).toBe(first);
    // While on, a model that does not qualify is refused
    await settings({ minConfirmed: 1000 });
    await expect(useModel(prisma, brandId, r.modelId)).rejects.toBeInstanceOf(LearnedError);
    await expect(useModel(prisma, brandId, 'nope')).rejects.toThrow(/no such model/);
    // Going back to watching is always allowed
    await setLearnedMode(prisma, brandId, 'watch');
    await useModel(prisma, brandId, r.modelId);
    await settings({ minConfirmed: 50 });
  }, 120_000);

  it('the worker trains when it is due, as often as staff set', async () => {
    await settings({ trainEveryDays: 7, lastTriedAt: null });
    const latest = await prisma.fraudModel.findFirstOrThrow({
      where: { brandId },
      orderBy: { version: 'desc' },
    });
    const soon = new Date(latest.createdAt.getTime() + 3 * DAY);
    expect(await trainDueModels(prisma, { now: soon })).toBe(0);
    const later = new Date(latest.createdAt.getTime() + 8 * DAY);
    await trainDueModels(prisma, { now: later });
    const mine = await prisma.fraudModel.findFirstOrThrow({
      where: { brandId },
      orderBy: { version: 'desc' },
    });
    expect(mine).toMatchObject({ version: 3, trigger: 'schedule' });
    const s = await prisma.learnedFraudSettings.findUniqueOrThrow({ where: { brandId } });
    expect(s.lastResult).toMatch(/Trained model 3; it now scores sales/);
    expect(s.activeModelId).toBe(mine.id);
    // Tried just now: not again until the days have passed; 0 days is only when staff ask
    await trainDueModels(prisma, { now: new Date(later.getTime() + DAY) });
    expect(await prisma.fraudModel.count({ where: { brandId } })).toBe(3);
    await settings({ trainEveryDays: 0 });
    await trainDueModels(prisma, { now: new Date(later.getTime() + 30 * DAY) });
    expect(await prisma.fraudModel.count({ where: { brandId } })).toBe(3);
  }, 120_000);
});
