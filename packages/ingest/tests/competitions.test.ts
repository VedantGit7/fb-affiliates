/**
 * Competitions (step 4.4, GAM-2) against the real database: live standings, refunds before and
 * after the approval, sales in review, ties, penalties and disqualification, joining and
 * inviting, the approval with one and with two people, prizes down to the ledger, the ranking
 * worked out again from the source rows, repeating rounds, and the preview.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import {
  addEntries,
  addPenalty,
  approvePayment,
  approvePrizes,
  type CompetitionNotice,
  closeCycle,
  competitionBounds,
  enterCompetition,
  markCompliant,
  matureCommissions,
  previewCompetition,
  rankingKey,
  recheckRanking,
  refreshStandings,
  removePenalty,
  runCompetitions,
  salesInReview,
  setDisqualified,
  setMaster,
} from '@fb/engine';
import type { CanonicalEvent } from '@fb/platforms';
import { type CompetitionRules, exampleRules, rank } from '@fb/shared/competitions';
import { afterAll, describe, expect, it } from 'vitest';
import { type IngestContext, ingestEvent } from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const source = `cmp_${run}`;
const ctx: IngestContext = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
const affiliates: string[] = [];
const plans: string[] = [];
const series: string[] = [];
const cycles: string[] = [];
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

/** An active partner; without a plan of their own the programme's default pays them */
async function partner(planId: string, more: Partial<Prisma.AffiliateUncheckedCreateInput> = {}) {
  const user = await prisma.user.create({
    data: {
      email: `cmp.${run}.${++n}@fb.test`,
      name: 'Competition test',
      role: 'AFFILIATE',
      status: 'ACTIVE',
    },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `CP${randomBytes(4).toString('hex').toUpperCase()}`,
      ...more,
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
/** A refund of a sale, in part when an amount is given */
async function refund(s: Awaited<ReturnType<typeof sale>>, at: string, amountCents = 10_000) {
  const r = await ingest({
    type: 'REFUND',
    occurredAt: day(at),
    trader: s.trader,
    amountCents,
    currency: 'USD',
    externalId: uid('ref'),
    orderId: s.order,
  });
  expect(r.status).toBe('PROCESSED');
}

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

/** A published competition over November 2026 for these partners: 1 point a sale, 100 / 50 / 20 $ */
async function competition(
  partners: { id: string }[],
  o: { rules?: Partial<CompetitionRules>; more?: Partial<Prisma.CompetitionUncheckedCreateInput> } = {},
) {
  const days = { startDay: '2026-11-01', endDay: '2026-11-30' };
  const seriesId = uid('series');
  series.push(seriesId);
  const prize = (place: number, cents: number) => ({
    id: `p${place}`,
    from: place,
    to: place,
    cents,
    text: null,
    texts: {},
  });
  const rules: CompetitionRules = {
    ...exampleRules(),
    score: [{ kpi: 'purchases', points: '1', per: 1 }],
    prizes: [prize(1, 10_000), prize(2, 5_000), prize(3, 2_000)],
    holdDays: 0,
    ...o.rules,
  };
  return prisma.competition.create({
    data: {
      name: 'Cup {month}',
      status: 'OPEN',
      ...days,
      ...competitionBounds(
        (o.more?.startDay as string) ?? days.startDay,
        (o.more?.endDay as string) ?? days.endDay,
        (o.more?.timeZone as string) ?? 'UTC',
      ),
      affiliateIds: partners.map((a) => a.id),
      seriesId,
      rules: rules as unknown as Prisma.InputJsonObject,
      ...o.more,
    },
  });
}
const table = async (id: string) =>
  (
    await prisma.competitionEntry.findMany({
      where: { competitionId: id },
      orderBy: [{ place: 'asc' }, { number: 'asc' }],
    })
  ).map((e) => ({
    who: e.affiliateId,
    points: Number(e.points) / 100,
    place: e.place,
    cents: e.prizeCents,
  }));
const keyOf = async (id: string) =>
  rankingKey(await prisma.competitionEntry.findMany({ where: { competitionId: id } }));
const prizesPaid = (id: string) =>
  prisma.commission.findMany({ where: { competitionId: id }, orderBy: { amountCents: 'desc' } });
const entryOf = (competitionId: string, affiliateId: string) =>
  prisma.competitionEntry.findUniqueOrThrow({
    where: { competitionId_affiliateId: { competitionId, affiliateId } },
  });
const DECEMBER = '2026-12-01T00:10:00Z';

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } }); // commissions cascade
  await prisma.commission.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.competition.deleteMany({ where: { seriesId: { in: series } } });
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

describe('standings', () => {
  it('follow the sales, lose what is refunded, and leave out other days', async () => {
    const plan = (await revShare('10')).id;
    const [a, b, c] = [await partner(plan), await partner(plan), await partner(plan)];
    const cup = await competition([a, b, c]);
    // Nothing before it starts
    expect(await refreshStandings(prisma, cup.id, day('2026-10-31T23:00:00Z'))).toBeNull();

    const old = await sale(a, '2026-10-31T23:59:59Z');
    const mine = [await sale(a, '2026-11-01T00:00:00Z'), await sale(a, '2026-11-12')];
    await sale(b, '2026-11-05');
    await refreshStandings(prisma, cup.id, day('2026-11-15'));
    expect(await table(cup.id)).toEqual([
      { who: a.id, points: 2, place: 1, cents: 10_000 },
      { who: b.id, points: 1, place: 2, cents: 5_000 },
    ]);

    // A refund of a sale from before the start changes nothing; one of its own sales does
    await refund(old, '2026-11-16');
    await refund(mine[0] as never, '2026-11-17');
    await refreshStandings(prisma, cup.id, day('2026-11-18'));
    expect((await table(cup.id)).map((r) => [r.who, r.points, r.cents])).toEqual([
      [a.id, 1, 7_500],
      [b.id, 1, 7_500],
    ]);
    // Worked out again with nothing new, nothing is written
    expect(await refreshStandings(prisma, cup.id, day('2026-11-18'))).toBe(0);
    // After the end: the next minute's sale does not count
    await sale(c, '2026-12-01T00:00:00Z');
    await refreshStandings(prisma, cup.id, day(DECEMBER));
    expect((await table(cup.id)).map((r) => r.who)).toEqual([a.id, b.id]);
  });

  it('count what is left of a sale refunded in part, in net sales', async () => {
    const a = await partner((await revShare('10')).id);
    const cup = await competition([a], {
      rules: {
        score: [
          { kpi: 'netRevenueCents', points: '1', per: 10_000 },
          { kpi: 'purchases', points: '10', per: 1 },
          { kpi: 'refunds', points: '-2', per: 1 },
        ],
      },
    });
    const s = await sale(a, '2026-11-03', 50_000);
    await refund(s, '2026-11-04', 12_500);
    await refreshStandings(prisma, cup.id, day('2026-11-05'));
    // 3.75 for $375, 10 for the sale, 2 off for the refund
    expect((await table(cup.id))[0]?.points).toBe(11.75);
  });

  it('use the days of the competition’s own time zone', async () => {
    const a = await partner((await revShare('10')).id);
    const cup = await competition([a], { more: { timeZone: 'America/New_York' } });
    await sale(a, '2026-11-01T03:59:00Z'); // 31 October, 23:59 there
    await sale(a, '2026-12-01T04:59:00Z'); // 30 November, 23:59 there
    await refreshStandings(prisma, cup.id, day('2026-12-01T06:00:00Z'));
    expect((await table(cup.id))[0]?.points).toBe(1);
  });

  it('break ties by who got there first, and count joiners from when they joined if staff say so', async () => {
    const plan = (await revShare('10')).id;
    const [a, b] = [await partner(plan), await partner(plan)];
    const cup = await competition([a, b], {
      rules: { tie: 'EARLIEST', countFrom: 'JOINED' },
      more: { join: 'SELF' },
    });
    const at = (d: string) => ({ id: cup.id, action: 'join' as const, now: day(d) });
    await enterCompetition(prisma, { ...at('2026-11-01T00:00:00Z'), affiliateId: a.id });
    await sale(b, '2026-11-02'); // before joining: does not count
    await enterCompetition(prisma, { ...at('2026-11-03T00:00:00Z'), affiliateId: b.id });
    await sale(b, '2026-11-04');
    await sale(a, '2026-11-05');
    await refreshStandings(prisma, cup.id, day('2026-11-06'));
    expect((await table(cup.id)).map((r) => [r.who, r.place, r.cents])).toEqual([
      [b.id, 1, 10_000],
      [a.id, 2, 5_000],
    ]);
  });
});

describe('penalties and disqualification', () => {
  it('take points off and move the others up, and can be taken back', async () => {
    const plan = (await revShare('10')).id;
    const [a, b] = [await partner(plan), await partner(plan)];
    const cup = await competition([a, b]);
    await sale(a, '2026-11-02');
    await sale(a, '2026-11-03');
    await sale(b, '2026-11-03');
    const now = day('2026-11-10');
    await refreshStandings(prisma, cup.id, now);
    const entry = await entryOf(cup.id, a.id);
    const base = { id: cup.id, entryId: entry.id, by: null };
    await expect(addPenalty(prisma, { ...base, points: 150, reason: ' ' })).rejects.toThrow(/reason/);
    const p = await addPenalty(prisma, { ...base, points: 150, reason: 'Own account' });
    await refreshStandings(prisma, cup.id, now);
    expect((await table(cup.id)).map((r) => [r.who, r.points, r.place])).toEqual([
      [b.id, 1, 1],
      [a.id, 0.5, 2],
    ]);
    await removePenalty(prisma, { id: cup.id, penaltyId: p.id, by: null });
    await refreshStandings(prisma, cup.id, now);
    expect((await entryOf(cup.id, a.id)).place).toBe(1);

    const told: CompetitionNotice[] = [];
    const notify = async (_: unknown, m: CompetitionNotice) => told.push(m);
    await expect(setDisqualified(prisma, { ...base, out: true })).rejects.toThrow(/reason/);
    await setDisqualified(prisma, { ...base, out: true, reason: 'Fake sales', notify });
    await refreshStandings(prisma, cup.id, now);
    expect(await entryOf(cup.id, a.id)).toMatchObject({ place: null, prizeCents: 0, status: 'DISQUALIFIED' });
    expect((await entryOf(cup.id, b.id)).place).toBe(1);
    expect(told.map((t) => [t.kind, t.affiliateId])).toEqual([['DISQUALIFIED', a.id]]);
    // Disqualified partners cannot walk back in
    await expect(
      enterCompetition(prisma, { id: cup.id, affiliateId: a.id, action: 'join', now }),
    ).rejects.toThrow(/out of this/);
    await setDisqualified(prisma, { ...base, out: false });
    await refreshStandings(prisma, cup.id, now);
    expect((await entryOf(cup.id, a.id)).place).toBe(1);
  });
});

describe('taking part', () => {
  it('lets in only those it is for, invites the others, and stops at the end', async () => {
    const plan = (await revShare('10')).id;
    const [a, b] = [await partner(plan), await partner(plan)];
    const own = await competition([a], { more: { join: 'SELF' } });
    const now = day('2026-11-02');
    const join = (id: string, affiliateId: string, at = now) =>
      enterCompetition(prisma, { id, affiliateId, action: 'join', now: at });
    await expect(join(own.id, b.id)).rejects.toMatchObject({ status: 404 });
    expect(await join(own.id, a.id)).toBe('JOINED');
    expect(await enterCompetition(prisma, { id: own.id, affiliateId: a.id, action: 'leave', now })).toBe(
      'LEFT',
    );

    const club = await competition([], { more: { join: 'INVITE' } });
    await expect(join(club.id, a.id)).rejects.toMatchObject({ status: 404 });
    expect(await addEntries(prisma, { id: club.id, affiliateIds: [a.id, b.id], now })).toEqual([a.id, b.id]);
    expect(await addEntries(prisma, { id: club.id, affiliateIds: [a.id], now })).toEqual([]);
    expect(await join(club.id, a.id)).toBe('JOINED');
    expect(await enterCompetition(prisma, { id: club.id, affiliateId: b.id, action: 'leave', now })).toBe(
      'DECLINED',
    );
    // Only those who accepted are ranked
    await sale(a, '2026-11-03');
    await sale(b, '2026-11-03');
    await refreshStandings(prisma, club.id, day('2026-11-04'));
    expect((await table(club.id)).filter((r) => r.place).map((r) => r.who)).toEqual([a.id]);
    await expect(join(club.id, b.id, day(DECEMBER))).rejects.toThrow(/over/);
  });
});

describe('approving the prizes', () => {
  it('pays once, through the hold and the ledger, and can be worked out again later', async () => {
    const plan = (await revShare('10')).id;
    const [a, b] = [await partner(plan), await partner(plan)];
    const boss = await partner(
      (await revShare('10', { overrides: { basis: 'COMMISSION', levels: ['10'] } })).id,
    );
    await prisma.$transaction((tx) => setMaster(tx, { affiliateId: a.id, masterId: boss.id }));
    const cup = await competition([a, b]);
    const won = [await sale(a, '2026-11-02'), await sale(a, '2026-11-03')];
    await sale(b, '2026-11-03');
    const told: CompetitionNotice[] = [];
    const notify = async (_: unknown, m: CompetitionNotice) => told.push(m);
    const approve = async (key: string, more = {}) =>
      approvePrizes(prisma, { id: cup.id, key, by: null, now: day('2026-12-02'), notify, ...more });

    await expect(approve('x', { now: day('2026-11-20') })).rejects.toThrow(/once the competition is over/);
    const r = await runCompetitions(prisma, { id: cup.id, now: day(DECEMBER), notify });
    expect(r).toMatchObject({ refreshed: 1, ended: 1, announced: 2 });
    expect(told.map((t) => t.kind)).toEqual(['OPEN', 'OPEN', 'REVIEW']);
    const seen = await keyOf(cup.id);

    // A refund comes in before the approval: what staff looked at is no longer the ranking
    await refund(won[0] as never, '2026-12-01T10:00:00Z');
    await expect(approve(seen)).rejects.toMatchObject({ status: 409 });
    expect(await prizesPaid(cup.id)).toEqual([]);
    expect((await table(cup.id)).map((t) => t.cents)).toEqual([7_500, 7_500]);

    const key = await keyOf(cup.id);
    // Two clicks at once: one pays, the other is refused
    const both = await Promise.allSettled([approve(key), approve(key)]);
    expect(both.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    const paid = await prizesPaid(cup.id);
    expect(paid.map((p) => [p.kind, p.amountCents, p.status])).toEqual([
      ['PRIZE', 7_500, 'READY'],
      ['PRIZE', 7_500, 'READY'],
    ]);
    expect(
      told
        .filter((t) => t.kind === 'PRIZE')
        .map((t) => t.affiliateId)
        .sort(),
    ).toEqual([a.id, b.id].sort());
    // The database itself refuses a second prize, and the master earns nothing on it by default
    const { id: _, calc, ...again } = paid[0] as (typeof paid)[number];
    await expect(prisma.commission.create({ data: { ...again, calc: calc as never } })).rejects.toThrow();
    expect(await prisma.commission.count({ where: { affiliateId: boss.id, kind: 'PRIZE' } })).toBe(0);

    // Later refunds change nothing; the ranking comes out the same from the source rows
    await refund(won[1] as never, '2026-12-05');
    expect(await refreshStandings(prisma, cup.id, day('2026-12-06'))).toBeNull();
    expect(await recheckRanking(prisma, cup.id)).toEqual({ checked: 2, differences: [] });
    // …and from the stored results alone
    const stored = await prisma.competitionEntry.findMany({ where: { competitionId: cup.id } });
    const { tie, prizes, minPoints } = cup.rules as unknown as CompetitionRules;
    for (const p of rank(
      { tie, prizes, minPoints },
      stored.map((e) => ({ id: e.affiliateId, points: Number(e.points) })),
    ))
      expect(stored.find((e) => e.affiliateId === p.id)).toMatchObject({
        place: p.place,
        prizeCents: p.prizeCents,
      });
    await expect(
      addPenalty(prisma, { id: cup.id, entryId: stored[0]?.id as string, points: 1, reason: 'x', by: null }),
    ).rejects.toThrow(/final/);

    // Through the payment into the ledger, like any commission
    const payment = await payOut(b.id, '2026-12-20');
    const entries = await prisma.ledgerEntry.findMany({
      where: { affiliateId: b.id, commission: { kind: 'PRIZE' } },
    });
    expect(entries.map((e) => [e.type, Number(e.amountBaseCents)])).toEqual([['COMMISSION', 7_500]]);
    expect(Number(payment.amountBaseCents)).toBe(8_500); // the prize and 10% of the sale
  });

  it('needs a second person when that is on, for exactly the same ranking', async () => {
    const plan = (await revShare('10')).id;
    const a = await partner(plan);
    const staff = await Promise.all(
      [1, 2].map((i) =>
        prisma.user.create({
          data: { email: `cmp.staff${i}.${run}@fb.test`, name: `Staff ${i}`, role: 'ADMIN' },
        }),
      ),
    );
    users.push(...staff.map((s) => s.id));
    const cup = await competition([a], { rules: { mastersShare: true } });
    const s = await sale(a, '2026-11-02');
    await sale(a, '2026-11-03');
    await runCompetitions(prisma, { id: cup.id, now: day(DECEMBER) });
    const call = async (by: number, at: string) =>
      approvePrizes(prisma, {
        id: cup.id,
        key: await keyOf(cup.id),
        by: staff[by]?.id as string,
        second: true,
        now: day(at),
      });
    expect((await call(0, '2026-12-02')).result).toBe('waiting');
    expect(await prizesPaid(cup.id)).toEqual([]);
    await expect(call(0, '2026-12-02')).rejects.toMatchObject({ status: 403 });
    // The ranking changes: the request falls away and somebody has to ask again
    await refund(s, '2026-12-03');
    await expect(call(1, '2026-12-04')).rejects.toMatchObject({ status: 409 });
    expect((await call(1, '2026-12-04')).result).toBe('waiting');
    expect(await call(0, '2026-12-04')).toEqual({ result: 'approved', commissions: 1, cents: 10_000 });
  });

  it('does not count sales in review, and says how many there are', async () => {
    const a = await partner((await revShare('10')).id);
    const cup = await competition([a]);
    await sale(a, '2026-11-02');
    const held = await sale(a, '2026-11-03');
    await prisma.platformEvent.update({ where: { id: held.eventId }, data: { reviewStatus: 'PENDING' } });
    await refreshStandings(prisma, cup.id, day('2026-11-04'));
    expect((await table(cup.id))[0]?.points).toBe(1);
    expect(await salesInReview(prisma, cup)).toBe(1);
    await prisma.platformEvent.update({ where: { id: held.eventId }, data: { reviewStatus: 'APPROVED' } });
    await refreshStandings(prisma, cup.id, day('2026-11-05'));
    expect((await table(cup.id))[0]?.points).toBe(2);
  });
});

describe('repeating and preview', () => {
  it('makes each next round once, some days ahead, until the last day', async () => {
    const a = await partner((await revShare('10')).id);
    const cup = await competition([a], {
      more: { repeat: 'MONTHLY', repeatAheadDays: 5, repeatUntil: '2026-12-31', join: 'INVITE' },
    });
    await addEntries(prisma, { id: cup.id, affiliateIds: [a.id], now: day('2026-11-02') });
    const work = (at: string) => runCompetitions(prisma, { seriesId: cup.seriesId, now: day(at) });
    expect((await work('2026-11-25')).rounds).toBe(0);
    const both = await Promise.all([work('2026-11-26T00:01:00Z'), work('2026-11-26T00:01:00Z')]);
    expect(both.reduce((s, r) => s + r.rounds, 0)).toBe(1);
    expect((await work('2026-11-27')).rounds).toBe(0);
    const next = await prisma.competition.findFirstOrThrow({
      where: { seriesId: cup.seriesId, number: 2 },
      include: { entries: true },
    });
    expect(next).toMatchObject({
      startDay: '2026-12-01',
      endDay: '2026-12-31',
      status: 'OPEN',
      rules: cup.rules,
    });
    expect(next.entries.map((e) => [e.affiliateId, e.status])).toEqual([[a.id, 'INVITED']]);
    expect((await work('2026-12-30')).rounds).toBe(0); // January is after the last day
  });

  it('previews past days with exactly what the standings then give', async () => {
    const plan = (await revShare('10')).id;
    const [a, b] = [await partner(plan), await partner(plan)];
    const cup = await competition([a, b]);
    await sale(a, '2026-11-02');
    await sale(b, '2026-11-02');
    await sale(b, '2026-11-03');
    const now = day(DECEMBER);
    const p = await previewCompetition(prisma, {
      ...cup,
      rules: cup.rules as unknown as CompetitionRules,
      now,
    });
    expect(p).toMatchObject({ partners: 2, ranked: 2, cents: 15_000 });
    await refreshStandings(prisma, cup.id, now);
    expect(
      p.rows.map((r) => ({
        who: r.affiliateId,
        points: r.points / 100,
        place: r.place,
        cents: r.prizeCents,
      })),
    ).toEqual(await table(cup.id));
  });
});
