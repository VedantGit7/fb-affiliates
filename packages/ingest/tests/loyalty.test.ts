/**
 * Loyalty levels (step 4.3, GAM-1) against the real database: placing partners, deciding a period,
 * the three kinds of reward down to the ledger, grace and moving down, corrections for late sales
 * and reviews, staff's fixed levels, changes of the rules from a date, recalculation, and the
 * preview on past months, which must come to exactly what is then written.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import {
  applyRecalculation,
  approvePayment,
  closeCycle,
  type LoyaltyChange,
  loyaltyStatus,
  markCompliant,
  matureCommissions,
  previewLoyalty,
  previewRecalculation,
  rejectCommission,
  setLoyaltyLevel,
  setMaster,
  settleLoyalty,
  simulate,
} from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import {
  type LoyaltyConditions,
  type LoyaltyRewards,
  type LoyaltyRules,
  NO_REWARDS,
} from '@fb/shared/loyalty';
import { afterAll, describe, expect, it } from 'vitest';
import { type IngestContext, ingestEvent } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `loy_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
const loyalty: string[] = [];
const cycles: string[] = [];
const runs: string[] = [];
const day = (d: string) => new Date(d.length === 10 ? `${d}T12:00:00Z` : d);
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

async function commissionPlan(data: Omit<Prisma.CommissionPlanUncheckedCreateInput, 'name'>) {
  const p = await prisma.commissionPlan.create({ data: { name: uid('plan'), holdDays: 7, ...data } });
  plans.push(p.id);
  return p;
}
const revShare = (revSharePercent: string, more: Partial<Prisma.CommissionPlanUncheckedCreateInput> = {}) =>
  commissionPlan({ type: 'REVSHARE', revSharePercent, revShareScope: 'ALL_PURCHASES', ...more });

async function partner(planId: string) {
  const user = await prisma.user.create({
    data: { email: `loy.${run}.${++n}@fb.test`, name: 'Loyalty test', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `LY${randomBytes(4).toString('hex').toUpperCase()}`,
    },
  });
  affiliates.push(a.id);
  await markCompliant(prisma, a.id);
  await prisma.planAssignment.create({
    data: { planId, partnerGroupId: null, affiliateId: a.id, effectiveFrom: day('2026-01-01') },
  });
  const method = await prisma.payoutMethodSetting.findUniqueOrThrow({
    where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'usdt_trc20' } },
  });
  await prisma.affiliatePayoutAccount.create({
    data: {
      verifiedAt: new Date(),
      affiliateId: a.id,
      methodId: method.id,
      detailsEncrypted: 'test-not-encrypted',
      preview: `usdt · TR…${run.slice(0, 4)}`,
      isDefault: true,
    },
  });
  return a;
}

interface LevelSpec {
  name: string;
  /** Sales to enter (0: none needed) and to stay (null: the same) */
  from: number;
  keep?: number | null;
  rewards?: Partial<LoyaltyRewards>;
}
const needs = (value: number): LoyaltyConditions => ({
  match: 'ALL',
  rules: value ? [{ kpi: 'purchases', op: 'gte', value }] : [],
});
const THREE: LevelSpec[] = [
  { name: 'Bronze', from: 0 },
  { name: 'Silver', from: 2, rewards: { revSharePercent: '2', bonusCents: 5_000 } },
  { name: 'Gold', from: 4, keep: 3, rewards: { revSharePercent: '5', bonusCents: 20_000 } },
];
const rulesOf = (ids: string[], specs: LevelSpec[], more: Partial<LoyaltyRules> = {}): LoyaltyRules => ({
  period: 'MONTH',
  window: 1,
  grace: 1,
  down: 'RESULTS',
  placement: 'NONE',
  passedBonuses: true,
  bonusHoldDays: null,
  planForExisting: true,
  planOverOwn: false,
  levels: specs.map((s, i) => ({
    id: ids[i] as string,
    enter: needs(s.from),
    keep: s.keep == null ? null : needs(s.keep),
    rewards: { ...NO_REWARDS, ...s.rewards },
  })),
  ...more,
});

/** A running plan for these partners only, and its levels by name */
async function loyaltyPlan(
  partners: { id: string }[],
  o: {
    starts?: string;
    specs?: LevelSpec[];
    rules?: Partial<LoyaltyRules>;
    priority?: number;
    more?: Partial<Prisma.LoyaltyPlanUncheckedCreateInput>;
  } = {},
) {
  const specs = o.specs ?? THREE;
  const p = await prisma.loyaltyPlan.create({
    data: {
      name: uid('club'),
      status: 'ACTIVE',
      startsAt: day(o.starts ?? '2026-10-01T00:00:00Z'),
      priority: o.priority ?? 1,
      affiliateIds: partners.map((a) => a.id),
      ...o.more,
    },
  });
  loyalty.push(p.id);
  const levels: { id: string; name: string }[] = [];
  for (const s of specs)
    levels.push(await prisma.loyaltyLevel.create({ data: { planId: p.id, name: s.name } }));
  const ids = levels.map((l) => l.id);
  const version = await prisma.loyaltyPlanVersion.create({
    data: {
      planId: p.id,
      version: 1,
      effectiveFrom: p.startsAt as Date,
      rules: rulesOf(ids, specs, o.rules) as unknown as Prisma.InputJsonObject,
    },
  });
  return {
    id: p.id,
    version,
    specs,
    ids,
    id_: Object.fromEntries(levels.map((l) => [l.name, l.id])) as Record<string, string>,
    nameOf: (id: string | null | undefined) => levels.find((l) => l.id === id)?.name ?? null,
  };
}
type Club = Awaited<ReturnType<typeof loyaltyPlan>>;
const settle = (p: Club, at: string, more: Partial<Parameters<typeof settleLoyalty>[1]> = {}) =>
  settleLoyalty(prisma, { planId: p.id, brandId: DEFAULT_BRAND_ID, now: day(at), ...more });

const ingest = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type' | 'occurredAt' | 'trader'>) =>
  ingestEvent(prisma, { externalId: uid('ev'), raw: {}, ...e }, ctx, {
    now: new Date(e.occurredAt.getTime() + 3_600_000),
  });

/** A purchase by a new trader */
async function sale(a: { referralCode: string }, at: string, amountCents = 10_000) {
  const trader = { externalId: uid('tr'), country: 'GB' };
  const r0 = await ingest({
    type: 'SIGNUP',
    occurredAt: day('2026-06-01'),
    trader,
    attribution: { referralCode: a.referralCode },
  });
  expect(r0.status).toBe('PROCESSED');
  const order = uid('ord');
  const r = await ingest({
    type: 'PURCHASE',
    occurredAt: day(at),
    trader,
    amountCents,
    currency: 'USD',
    externalId: order,
    orderId: order,
  });
  expect(r.status).toBe('PROCESSED');
  return { trader, order, eventId: r.eventId as string };
}
const sales = async (a: { referralCode: string }, at: string, count: number) => {
  const out = [];
  for (let i = 0; i < count; i++) out.push(await sale(a, at));
  return out;
};

const kindsOf = async (eventId: string) =>
  Object.fromEntries(
    (
      await prisma.commission.findMany({ where: { eventId, tierLevel: 0 }, orderBy: { revision: 'asc' } })
    ).map((c) => [c.revision ? `${c.kind}#${c.revision}` : c.kind, c.amountCents]),
  );
const bonusesOf = async (p: Club, affiliateId: string) =>
  (
    await prisma.commission.findMany({
      where: { affiliateId, kind: 'LOYALTY_BONUS', tierLevel: 0 },
      orderBy: [{ createdAt: 'asc' }, { amountCents: 'asc' }],
    })
  ).map((c) => [c.period, p.nameOf(c.loyaltyLevelId), c.amountCents] as const);
const levelOf = async (p: Club, affiliateId: string) => {
  const s = await prisma.loyaltyStanding.findFirst({ where: { planId: p.id, affiliateId, toAt: null } });
  return s ? p.nameOf(s.levelId) : undefined;
};
const decision = (p: Club, affiliateId: string, period: string) =>
  prisma.loyaltyDecision.findUnique({
    where: { planId_affiliateId_period: { planId: p.id, affiliateId, period } },
  });

async function payOut(affiliateId: string, cutoff: string) {
  await matureCommissions(prisma, { now: day(cutoff) });
  const c = await closeCycle(prisma, {
    brandId: DEFAULT_BRAND_ID,
    frequency: 'ADHOC',
    label: uid('cycle'),
    cutoff: day(cutoff),
    affiliateIds: [affiliateId],
    now: day(cutoff),
  });
  cycles.push(c.cycleId);
  const payment = await prisma.payment.findUniqueOrThrow({
    where: { cycleId_affiliateId: { cycleId: c.cycleId, affiliateId } },
  });
  await approvePayment(prisma, payment.id, { now: day(cutoff) });
  return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
}

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions cascade
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.loyaltyDecision.deleteMany({ where: { planId: { in: loyalty } } });
  await prisma.loyaltyStanding.deleteMany({ where: { planId: { in: loyalty } } });
  await prisma.loyaltyPlan.deleteMany({ where: { id: { in: loyalty } } });
  await prisma.recalculationRun.deleteMany({ where: { id: { in: runs } } });
  await prisma.invoice.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentPart.deleteMany({ where: { payment: { affiliateId: { in: affiliates } } } });
  await prisma.payment.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.paymentCycle.deleteMany({ where: { id: { in: cycles } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.affiliatePayoutAccount.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('reaching and losing levels', () => {
  it('pays the bonus and the higher rate, gives a month of grace, and pays a first-time bonus once', async () => {
    const a = await partner((await revShare('10')).id);
    const club = await loyaltyPlan([a]);
    const told: LoyaltyChange[] = [];
    const notify = async (_: unknown, c: LoyaltyChange) => told.push(c);

    // The plan starts: everybody is on the level that asks nothing
    expect(await settle(club, '2026-10-01T00:05:00Z', { notify })).toMatchObject({ placed: 1, moved: 0 });
    expect(await levelOf(club, a.id)).toBe('Bronze');
    expect(told).toEqual([]);

    // October: two sales at the plan's own rate
    const [early] = await sales(a, '2026-10-10', 2);
    expect(await kindsOf(early?.eventId as string)).toEqual({ REVSHARE: 1_000 });
    // Not decided before the month is over
    expect(await settle(club, '2026-10-31T23:59:00Z')).toMatchObject({ decided: 0 });

    expect(await settle(club, '2026-11-01T00:10:00Z', { notify })).toMatchObject({
      decided: 1,
      moved: 1,
      bonuses: 1,
      bonusCents: 5_000,
    });
    expect(await levelOf(club, a.id)).toBe('Silver');
    expect(await decision(club, a.id, '2026-10')).toMatchObject({
      outcome: 'UP',
      kpiValues: { purchases: 2 },
    });
    expect(told).toEqual([
      expect.objectContaining({ kind: 'UP', toLevelId: club.id_.Silver, bonusCents: 5_000 }),
    ]);
    const bonus = await prisma.commission.findFirstOrThrow({
      where: { affiliateId: a.id, kind: 'LOYALTY_BONUS' },
    });
    expect(bonus).toMatchObject({
      eventId: null,
      period: '2026-10',
      earnedAt: new Date('2026-10-31T23:59:59.999Z'),
      status: 'PENDING',
      calc: expect.objectContaining({ level: 'Silver', bonusCents: 5_000 }),
    });

    // Again: nothing more
    expect(await settle(club, '2026-11-01T00:30:00Z', { notify, recheck: true })).toMatchObject({
      decided: 0,
      moved: 0,
      bonuses: 0,
    });
    expect(told).toHaveLength(1);

    // November: the level's 2 points on top, and a refund takes them back with the rest
    const nov = await sale(a, '2026-11-05');
    expect(await kindsOf(nov.eventId)).toEqual({ REVSHARE: 1_000, LOYALTY: 200 });
    await ingest({
      type: 'REFUND',
      occurredAt: day('2026-11-07'),
      trader: nov.trader,
      amountCents: 5_000,
      currency: 'USD',
      orderId: nov.order,
    });
    expect(
      await prisma.commission.findFirstOrThrow({ where: { eventId: nov.eventId, kind: 'LOYALTY' } }),
    ).toMatchObject({ reversedCents: 100, loyaltyPlanId: club.id, loyaltyLevelId: club.id_.Silver });

    // One sale in November is too few: a month of grace, then down
    expect(await settle(club, '2026-12-01T00:10:00Z', { notify })).toMatchObject({ decided: 1, moved: 0 });
    expect(await decision(club, a.id, '2026-11')).toMatchObject({ outcome: 'GRACE', missed: 1 });
    expect(await settle(club, '2027-01-01T00:10:00Z', { notify })).toMatchObject({ decided: 1, moved: 1 });
    expect(await levelOf(club, a.id)).toBe('Bronze');
    expect(told.map((c) => [c.kind, c.periodsLeft])).toEqual([
      ['UP', null],
      ['AT_RISK', 1],
      ['DOWN', null],
    ]);

    // Silver again in January, and Gold on the way: Silver's bonus was paid before, Gold's was not
    await sales(a, '2027-01-12', 4);
    await settle(club, '2027-02-01T00:10:00Z', { notify });
    expect(await levelOf(club, a.id)).toBe('Gold');
    expect(await bonusesOf(club, a.id)).toEqual([
      ['2026-10', 'Silver', 5_000],
      ['2027-01', 'Gold', 20_000],
    ]);
  });

  it('goes through the hold, the payment and the ledger like any commission, and masters earn on it', async () => {
    const master = await partner(
      (await revShare('10', { overrides: { basis: 'COMMISSION', levels: ['10'] } })).id,
    );
    const a = await partner((await revShare('10')).id);
    await prisma.$transaction((tx) =>
      setMaster(tx, { affiliateId: a.id, masterId: master.id, reason: 'test' }),
    );
    const club = await loyaltyPlan([a], {
      specs: [
        { name: 'Bronze', from: 0 },
        { name: 'Silver', from: 1, rewards: { commissionPercent: '50', bonusCents: 5_000 } },
      ],
      rules: { bonusHoldDays: 3 },
    });
    await settle(club, '2026-10-01T00:05:00Z');
    await sale(a, '2026-10-10');
    await settle(club, '2026-11-01T00:10:00Z');
    const nov = await sale(a, '2026-11-02');
    expect(await kindsOf(nov.eventId)).toEqual({ REVSHARE: 1_000, LOYALTY: 500 });
    const bonus = await prisma.commission.findFirstOrThrow({
      where: { affiliateId: a.id, kind: 'LOYALTY_BONUS' },
      include: { overrides: true },
    });
    expect(bonus.maturesAt).toEqual(new Date('2026-11-03T23:59:59.999Z'));
    expect(bonus.overrides).toEqual([
      expect.objectContaining({ affiliateId: master.id, amountCents: 500, tierLevel: 1 }),
    ]);

    const payment = await payOut(a.id, '2026-11-20');
    expect(payment.amountBaseCents).toBe(1_000 + 5_000 + 1_000 + 500);
    const entries = await prisma.ledgerEntry.findMany({ where: { commissionId: bonus.id } });
    expect(entries.map((e) => [e.type, e.amountBaseCents])).toEqual([['COMMISSION', 5_000]]);
  });

  it('places partners by their results when the plan starts, and later ones on the open level', async () => {
    const plan = (await revShare('10')).id;
    const [good, quiet] = [await partner(plan), await partner(plan)];
    await sales(good, '2026-09-10', 4);
    const club = await loyaltyPlan([good, quiet], { rules: { placement: 'LEVELS' } });
    await settle(club, '2026-10-01T00:05:00Z');
    expect([await levelOf(club, good.id), await levelOf(club, quiet.id)]).toEqual(['Gold', 'Bronze']);
    expect(await bonusesOf(club, good.id)).toEqual([]);
    const oct = await sale(good, '2026-10-02');
    expect(await kindsOf(oct.eventId)).toMatchObject({ LOYALTY: 500 });

    // Joins in the middle of the plan, with good results before: the open level first
    const late = await partner(plan);
    await sales(late, '2026-10-03', 4);
    await prisma.loyaltyPlan.update({
      where: { id: club.id },
      data: { affiliateIds: [good.id, quiet.id, late.id] },
    });
    await settle(club, '2026-10-05');
    expect(await levelOf(club, late.id)).toBe('Bronze');
    expect(await prisma.loyaltyStanding.findFirst({ where: { affiliateId: late.id } })).toMatchObject({
      cause: 'JOIN',
    });

    // With the bonuses as well, when staff want that
    const other = await partner(plan);
    await sales(other, '2026-09-10', 4);
    const paying = await loyaltyPlan([other], { rules: { placement: 'LEVELS_AND_BONUS' } });
    await settle(paying, '2026-10-01T00:05:00Z');
    expect((await bonusesOf(paying, other.id)).map((b) => [b[0], b[1]]).sort()).toEqual([
      ['start:2026-10-01', 'Gold'],
      ['start:2026-10-01', 'Silver'],
    ]);
  });

  it('decides the periods that ended while nothing ran since the start, at once', async () => {
    const a = await partner((await revShare('10')).id);
    const club = await loyaltyPlan([a], { rules: { placement: 'LEVELS' } });
    await sales(a, '2026-10-10', 4);
    await settle(club, '2026-11-02');
    expect(await levelOf(club, a.id)).toBe('Gold');
    expect(await decision(club, a.id, '2026-10')).toMatchObject({ outcome: 'UP' });
    expect((await bonusesOf(club, a.id)).every((b) => b[0] === '2026-10')).toBe(true);
    expect((await settle(club, '2026-11-02T13:00:00Z', { recheck: true })).moved).toBe(0);
  });

  it('counts results over several quarters when the plan says so', async () => {
    const a = await partner((await revShare('10')).id);
    const club = await loyaltyPlan([a], {
      starts: '2026-04-01T00:00:00Z',
      rules: { period: 'QUARTER', window: 2 },
    });
    await settle(club, '2026-04-01T00:05:00Z');
    await sale(a, '2026-05-10');
    await settle(club, '2026-07-01T00:05:00Z');
    expect(await levelOf(club, a.id)).toBe('Bronze');
    await sale(a, '2026-08-10');
    await settle(club, '2026-10-01T00:05:00Z');
    // One sale in each of the two quarters
    expect(await levelOf(club, a.id)).toBe('Silver');
    expect(await decision(club, a.id, '2026-Q3')).toMatchObject({ kpiValues: { purchases: 2 } });
  });
});

describe('late changes and staff', () => {
  it('corrects the last period by the difference, and leaves a bonus staff rejected alone', async () => {
    const plan = (await revShare('10')).id;
    const [a, b] = [await partner(plan), await partner(plan)];
    const club = await loyaltyPlan([a, b]);
    await settle(club, '2026-10-01T00:05:00Z');
    const first = await sale(a, '2026-10-10');
    await sales(b, '2026-10-10', 2);
    await settle(club, '2026-11-01T00:10:00Z');
    expect([await levelOf(club, a.id), await levelOf(club, b.id)]).toEqual(['Bronze', 'Silver']);

    // Staff reject b's bonus; a sale of October reaches us late
    const refused = await prisma.commission.findFirstOrThrow({
      where: { affiliateId: b.id, kind: 'LOYALTY_BONUS' },
    });
    expect(await rejectCommission(prisma, refused.id, 'not earned', null)).toBe(true);
    await sale(a, '2026-10-20');
    expect(await settle(club, '2026-11-01T06:00:00Z')).toMatchObject({ moved: 0 }); // once a day
    expect(await settle(club, '2026-11-02T00:10:00Z')).toMatchObject({ moved: 1, bonusCents: 5_000 });
    expect(await levelOf(club, a.id)).toBe('Silver');
    expect((await decision(club, a.id, '2026-10'))?.correctedAt).toEqual(day('2026-11-02T00:10:00Z'));
    expect(await bonusesOf(club, b.id)).toHaveLength(1);

    // A sale of October rejected in review: the level and its bonus are taken back
    await prisma.platformEvent.update({
      where: { id: first.eventId },
      data: { reviewStatus: 'REJECTED' },
    });
    await settle(club, '2026-11-03T00:10:00Z');
    expect(await levelOf(club, a.id)).toBe('Bronze');
    expect(await bonusesOf(club, a.id)).toEqual([
      ['2026-10', 'Silver', 5_000],
      ['2026-10', 'Silver', -5_000],
    ]);
  });

  it('keeps the level staff fixed, with its bonus if they want, until they let go', async () => {
    const a = await partner((await revShare('10')).id);
    const club = await loyaltyPlan([a], { rules: { grace: 0 } });
    await settle(club, '2026-10-01T00:05:00Z');
    const fix = (more: Partial<Parameters<typeof setLoyaltyLevel>[1]>) =>
      setLoyaltyLevel(prisma, {
        planId: club.id,
        affiliateId: a.id,
        fixed: true,
        note: 'agreed with the partner',
        by: null,
        now: day('2026-10-15'),
        ...more,
      });
    expect(await fix({ levelId: club.id_.Gold, payBonus: true })).toMatchObject({ bonusCents: 25_000 });
    expect(await kindsOf((await sale(a, '2026-10-16')).eventId)).toMatchObject({ LOYALTY: 500 });
    await settle(club, '2026-11-01T00:10:00Z');
    expect(await decision(club, a.id, '2026-10')).toMatchObject({ outcome: 'FIXED' });
    expect(await levelOf(club, a.id)).toBe('Gold');

    // Fixed until mid-November: the results of November decide again
    await fix({ until: day('2026-11-15'), now: day('2026-11-02') });
    expect((await loyaltyStatus(prisma, { affiliateId: a.id, at: day('2026-11-10') }))?.fixed).toBe(true);
    await settle(club, '2026-12-01T00:10:00Z');
    expect(await levelOf(club, a.id)).toBe('Bronze');

    await expect(fix({ levelId: 'nope', now: day('2026-12-02') })).rejects.toThrow('not in the plan');
    await expect(
      prisma.loyaltyStanding.create({
        data: { planId: club.id, affiliateId: a.id, fromAt: new Date(), cause: 'STAFF' },
      }),
    ).rejects.toThrow(); // one open level per partner and plan
  });

  it('takes a suspended partner’s level back up when they return, and drops those who left', async () => {
    const plan = (await revShare('10')).id;
    const [a, b] = [await partner(plan), await partner(plan)];
    const club = await loyaltyPlan([a, b]);
    await settle(club, '2026-10-01T00:05:00Z');
    await sales(a, '2026-10-10', 2);
    await prisma.user.update({ where: { id: a.userId }, data: { status: 'SUSPENDED' } });
    await prisma.affiliate.updateMany({ where: { userId: a.userId }, data: { status: 'SUSPENDED' } });
    await prisma.user.update({ where: { id: b.userId }, data: { status: 'TERMINATED' } });
    await prisma.affiliate.updateMany({ where: { userId: b.userId }, data: { status: 'TERMINATED' } });
    expect(await settle(club, '2026-11-01T00:10:00Z')).toMatchObject({ decided: 0 });
    expect([await levelOf(club, a.id), await levelOf(club, b.id)]).toEqual(['Bronze', undefined]);
  });
});

describe('changing the plan', () => {
  it('uses new rules from their date, and moves partners off a level that was taken out', async () => {
    const a = await partner((await revShare('10')).id);
    const club = await loyaltyPlan([a]);
    await settle(club, '2026-10-01T00:05:00Z');
    await sales(a, '2026-10-10', 2);
    await settle(club, '2026-11-01T00:10:00Z');
    const [bronze, , gold] = club.ids;
    // From 15 November: no Silver any more, and Bronze pays 1 point
    await prisma.loyaltyPlanVersion.create({
      data: {
        planId: club.id,
        version: 2,
        effectiveFrom: day('2026-11-15T00:00:00Z'),
        rules: rulesOf(
          [bronze as string, gold as string],
          [
            { name: 'Bronze', from: 0, rewards: { revSharePercent: '1' } },
            { name: 'Gold', from: 4 },
          ],
        ) as unknown as Prisma.InputJsonObject,
      },
    });
    expect(await kindsOf((await sale(a, '2026-11-14')).eventId)).toMatchObject({ LOYALTY: 200 });
    expect(await kindsOf((await sale(a, '2026-11-16')).eventId)).toMatchObject({ LOYALTY: 100 });
    await settle(club, '2026-12-01T00:10:00Z');
    expect(await levelOf(club, a.id)).toBe('Bronze');
    // What was paid before stays
    expect(await bonusesOf(club, a.id)).toEqual([['2026-10', 'Silver', 5_000]]);
  });

  it('gives the level’s commission plan while the partner has the level', async () => {
    const better = await revShare('25');
    const group = await prisma.partnerGroup.create({ data: { name: uid('group') } });
    const usual = await revShare('10');
    const a = await partner(usual.id);
    // The usual plan comes from the partner's group: a personal one would win
    await prisma.planAssignment.deleteMany({ where: { affiliateId: a.id } });
    await prisma.affiliate.update({ where: { id: a.id }, data: { partnerGroupId: group.id } });
    await prisma.planAssignment.create({
      data: { planId: usual.id, partnerGroupId: group.id, effectiveFrom: day('2026-01-01') },
    });
    const club = await loyaltyPlan([a], {
      specs: [
        { name: 'Bronze', from: 0 },
        { name: 'Silver', from: 1, rewards: { planId: better.id } },
      ],
      rules: { grace: 0 },
    });
    await settle(club, '2026-10-01T00:05:00Z');
    expect(await kindsOf((await sale(a, '2026-10-10')).eventId)).toEqual({ REVSHARE: 1_000 });
    await settle(club, '2026-11-01T00:10:00Z');
    const nov = await sale(a, '2026-11-10');
    expect(await kindsOf(nov.eventId)).toEqual({ REVSHARE: 2_500 });
    const sim = await simulate(prisma, {
      brandId: DEFAULT_BRAND_ID,
      affiliateId: a.id,
      type: 'PURCHASE',
      amountCents: 10_000,
      isFirstPurchase: true,
      at: day('2026-11-11'),
    });
    expect(sim.totalCents).toBe(2_500);
    // An archived plan is no longer given: the usual one counts again
    await prisma.commissionPlan.update({ where: { id: better.id }, data: { status: 'ARCHIVED' } });
    expect(await kindsOf((await sale(a, '2026-11-12')).eventId)).toEqual({ REVSHARE: 1_000 });
    await prisma.planAssignment.deleteMany({ where: { partnerGroupId: group.id } });
    await prisma.affiliate.update({ where: { id: a.id }, data: { partnerGroupId: null } });
    await prisma.partnerGroup.delete({ where: { id: group.id } });
  });

  it('puts a partner in the first plan that takes them, and pays the last period when a plan ends', async () => {
    const a = await partner((await revShare('10')).id);
    const club = await loyaltyPlan([a], { priority: 5, more: { endsAt: day('2026-11-01T00:00:00Z') } });
    const next = await loyaltyPlan([a], { priority: 9 });
    await settle(club, '2026-10-01T00:05:00Z');
    expect(await settle(next, '2026-10-01T00:05:00Z')).toMatchObject({ placed: 0 });
    await sales(a, '2026-10-10', 2);
    expect(await settle(club, '2026-11-01T00:10:00Z')).toMatchObject({ bonusCents: 5_000, ended: 1 });
    expect(await levelOf(club, a.id)).toBeUndefined();
    expect((await prisma.loyaltyPlan.findUniqueOrThrow({ where: { id: club.id } })).status).toBe('ENDED');
    expect(await settle(next, '2026-11-01T00:10:00Z')).toMatchObject({ placed: 1 });
    expect(await levelOf(next, a.id)).toBe('Bronze');
  });

  it('is part of a recalculation, at the level the partner had then', async () => {
    const plan = await revShare('10');
    const a = await partner(plan.id);
    const club = await loyaltyPlan([a], {
      specs: [
        { name: 'Bronze', from: 0 },
        { name: 'Silver', from: 1, rewards: { commissionPercent: '20' } },
      ],
    });
    await settle(club, '2026-10-01T00:05:00Z');
    await sale(a, '2026-10-10');
    await settle(club, '2026-11-01T00:10:00Z');
    const nov = await sale(a, '2026-11-05');
    expect(await kindsOf(nov.eventId)).toEqual({ REVSHARE: 1_000, LOYALTY: 200 });
    await prisma.commissionPlan.update({
      where: { id: plan.id },
      data: { revSharePercent: '20', version: 2 },
    });
    const { id, result } = await previewRecalculation(
      prisma,
      { brandId: DEFAULT_BRAND_ID, fromDate: day('2026-11-01T00:00:00Z'), affiliateId: a.id },
      null,
    );
    runs.push(id);
    expect(result.changes.map((c) => [c.kind, c.deltaCents]).sort()).toEqual([
      ['LOYALTY', 200],
      ['REVSHARE', 1_000],
    ]);
    await applyRecalculation(prisma, id, null, { now: day('2026-11-06') });
    expect(await kindsOf(nov.eventId)).toEqual({
      REVSHARE: 1_000,
      LOYALTY: 200,
      'REVSHARE#1': 1_000,
      'LOYALTY#1': 200,
    });
  });
});

describe('the preview on past months', () => {
  it('comes to exactly what is written when the plan then runs', async () => {
    const better = await revShare('12');
    const specs: LevelSpec[] = [
      { name: 'Bronze', from: 0, rewards: { cpaCents: null } },
      { name: 'Silver', from: 2, keep: 1, rewards: { revSharePercent: '2.5', bonusCents: 5_000 } },
      {
        name: 'Gold',
        from: 4,
        keep: 3,
        rewards: { commissionPercent: '15', planId: better.id, bonusCents: 10_000, bonusWhen: 'EACH_PERIOD' },
      },
    ];
    const rules: Partial<LoyaltyRules> = { placement: 'LEVELS_AND_BONUS', planOverOwn: true };
    // Two partners with the same sales: one is only looked at, the other goes through it
    const plan = (await revShare('10')).id;
    const [looked, real] = [await partner(plan), await partner(plan)];
    const months: [string, number][] = [
      ['2026-06', 2],
      ['2026-07', 5],
      ['2026-08', 3],
      ['2026-09', 1],
      ['2026-10', 1],
      ['2026-11', 4],
    ];
    const club = await loyaltyPlan([real], { starts: '2026-07-01T00:00:00Z', specs, rules });
    for (const [month, count] of months) {
      if (month !== '2026-06') await settle(club, `${month}-01T00:00:00Z`);
      for (let i = 0; i < count; i++) {
        const at = `${month}-${String(3 + i * 5).padStart(2, '0')}`;
        for (const a of [looked, real]) await sale(a, at, 10_000 + i * 1_111);
      }
    }
    await settle(club, '2026-12-01T00:00:00Z');

    const preview = await previewLoyalty(prisma, {
      brandId: DEFAULT_BRAND_ID,
      priority: 1,
      rules: rulesOf(club.ids, specs, rules),
      levelNames: {},
      affiliateIds: [looked.id],
      partnerGroupIds: [],
      countries: [],
      excludedAffiliateIds: [],
      periods: 5,
      now: day('2026-12-01T00:00:00Z'),
    });
    const earned = async (id: string) =>
      (
        await prisma.commission.aggregate({
          where: {
            affiliateId: id,
            OR: [
              { earnedAt: { gte: day('2026-07-01T00:00:00Z') } },
              { event: { occurredAt: { gte: day('2026-07-01T00:00:00Z') } } },
            ],
          },
          _sum: { amountCents: true },
        })
      )._sum.amountCents ?? 0;
    const written = (await earned(real.id)) - (await earned(looked.id));
    expect(written).toBeGreaterThan(0);
    expect(preview.totalCents).toBe(written);
    expect(preview.partners).toBe(1);

    // Period by period: the bonuses, and the level after each
    const bonuses = await bonusesOf(club, real.id);
    for (const p of preview.periods)
      expect([p.key, p.bonusCents]).toEqual([
        p.key,
        bonuses.filter((b) => b[0] === p.key).reduce((s, b) => s + b[2], 0),
      ]);
    expect(preview.startBonusCents).toBe(
      bonuses.filter((b) => b[0]?.startsWith('start:')).reduce((s, b) => s + b[2], 0),
    );
    const real_ = await prisma.loyaltyDecision.findMany({
      where: { planId: club.id, affiliateId: real.id },
      orderBy: { decidedAt: 'asc' },
    });
    expect(preview.top[0]?.path.slice(1).map((s) => [s.period, s.outcome, specs[s.level]?.name])).toEqual(
      real_.slice(1).map((d) => [d.period, d.outcome, club.nameOf(d.toLevelId)]),
    );
    expect(real_.map((d) => d.outcome)).toEqual(['UP', 'UP', 'KEPT', 'GRACE', 'DOWN', 'UP']);
  }, 120_000);

  it('counts partners without results too, and writes nothing', async () => {
    const plan = (await revShare('10')).id;
    const [a, b] = [await partner(plan), await partner(plan)];
    await sales(a, '2026-11-10', 2);
    const before = await prisma.commission.count();
    const p = await previewLoyalty(prisma, {
      brandId: DEFAULT_BRAND_ID,
      priority: 1,
      rules: rulesOf(['x', 'y', 'z'], THREE),
      levelNames: {},
      affiliateIds: [a.id, b.id],
      partnerGroupIds: [],
      countries: [],
      excludedAffiliateIds: [],
      periods: 2,
      now: day('2026-12-15'),
    });
    expect(p).toMatchObject({ partners: 2, active: 1, totalCents: 5_000 });
    expect(p.periods.map((x) => x.levels)).toEqual([
      [[0, 2]],
      [
        [0, 1],
        [1, 1],
      ],
    ]);
    expect(await prisma.commission.count()).toBe(before);
  });
});
