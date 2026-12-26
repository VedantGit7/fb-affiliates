/**
 * Competitions against the database (SPEC GAM-2, PRT-15). Points, places and prizes are worked out
 * by @fb/shared/competitions from results read straight from the source rows (kpis.ts).
 *
 *   runCompetitions       run by the worker, and at once after staff change something: announces
 *                         what was published, refreshes the standings, moves what is over to
 *                         review, and makes the next round of a repeating competition
 *   refreshStandings      works one competition's standings out and stores what changed
 *   approvePrizes         staff approve the ranking: it is worked out once more, must be the one
 *                         they looked at, is frozen, and its money prizes become commissions
 *   recheckRanking        works a finished ranking out again as things were known at approval
 *   previewCompetition    what the rules would have given over other days
 *   enterCompetition, setEntry, addPenalty, removePenalty
 *                         joining, inviting, disqualifying and points taken off
 *
 * Until the approval the standings follow the source rows: a refund of one of the competition's
 * sales lowers the score even when it comes after the end, and a sale in review counts once it is
 * approved. A prize is a commission without an event (kind PRIZE) with the hold, payment and ledger
 * of any other; the database allows one per partner and competition, so it can never be paid twice.
 */
import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@fb/db';
import {
  type CompetitionRules,
  competitionKpis,
  nextRound,
  type Placed,
  pointsOf,
  rank,
  scoreLines,
} from '@fb/shared/competitions';
import { fraudSettings, holdDaysFor } from '@fb/shared/fraud';
import { addDays as addCalendarDays, dayStart } from '@fb/shared/time-zone';
import { addDays } from './calc';
import { readCompetitionRules } from './competition-rules';
import { type KpiSource, kpiSources, partnerKpis, salesWithRefunds } from './kpis';
import { partnersWithResults, type TakesPart, takesPart } from './loyalty';
import { createOverrides } from './overrides';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;
type Row = Prisma.CompetitionGetPayload<object>;

/** Partners whose results are read at the same time */
const READ_AT_ONCE = 8;

export class CompetitionError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'CompetitionError';
  }
}

export interface CompetitionNotice {
  /** REVIEW is for staff; the others are for one partner */
  kind: 'OPEN' | 'CHANGED' | 'DISQUALIFIED' | 'PRIZE' | 'CANCELLED' | 'REVIEW';
  competitionId: string;
  affiliateId: string | null;
  /** Names this message once */
  key: string;
  at: Date;
}
/** Told about what partners and staff should hear (the emails; the engine sends none itself). */
export type CompetitionNotifier = (tx: Tx, notice: CompetitionNotice) => Promise<unknown>;

// ─── State ────────────────────────────────────────────────────────

export type CompetitionState = 'DRAFT' | 'UPCOMING' | 'RUNNING' | 'REVIEW' | 'FINISHED' | 'CANCELLED';
export function competitionState(
  c: Pick<Row, 'status' | 'startsAt' | 'endsAt'>,
  now: Date,
): CompetitionState {
  if (c.status !== 'OPEN') return c.status;
  return now < c.startsAt ? 'UPCOMING' : now < c.endsAt ? 'RUNNING' : 'REVIEW';
}

/** The moments its calendar days come to: [startsAt, endsAt). */
export const competitionBounds = (startDay: string, endDay: string, timeZone: string) => ({
  startsAt: dayStart(startDay, timeZone),
  endsAt: dayStart(addCalendarDays(endDay, 1), timeZone),
});

const rulesOf = (c: Pick<Row, 'rules'>): CompetitionRules => {
  const r = readCompetitionRules(c.rules);
  if (!r) throw new CompetitionError(409, 'The competition’s rules cannot be read');
  return r;
};

const lock = async (tx: Tx, id: string): Promise<Row> => {
  await tx.$queryRaw`SELECT id FROM competitions WHERE id = ${id} FOR NO KEY UPDATE`;
  const c = await tx.competition.findUnique({ where: { id } });
  if (!c) throw new CompetitionError(404, 'Competition not found');
  return c;
};

/** Only partners with an active account take part in anything. */
const ACTIVE = { status: 'ACTIVE' as const };
const candidateFields = { id: true, partnerGroupId: true, country: true } as const;

export async function candidates(db: Db, c: TakesPart & { brandId: string }): Promise<string[]> {
  const all = await db.affiliate.findMany({
    where: { brandId: c.brandId, ...ACTIVE },
    select: candidateFields,
    orderBy: { id: 'asc' },
  });
  return all.filter((a) => takesPart(c, a)).map((a) => a.id);
}

export async function mayTakePart(db: Db, c: TakesPart & { brandId: string }, affiliateId: string) {
  const a = await db.affiliate.findFirst({
    where: { id: affiliateId, brandId: c.brandId, ...ACTIVE },
    select: candidateFields,
  });
  return !!a && takesPart(c, a);
}

// ─── Results ──────────────────────────────────────────────────────

interface Results {
  values: Record<string, number | null>;
  lastResultAt: Date | null;
}
export interface Who {
  affiliateId: string;
  /** Results count from here */
  from: Date;
}

/** One partner's results in [from, to) as known at `asOf`, refunds taken off their sales. */
export async function competitionResults(
  db: Db,
  w: {
    brandId: string;
    affiliateId: string;
    from: Date;
    to: Date;
    asOf: Date;
    /** Only the sources the rules' KPIs are counted from (step 5.3); all when left out */
    need?: ReadonlySet<KpiSource>;
  },
): Promise<Results> {
  // The sales are read once, for the KPIs and for the last result (step 5.3)
  const [sales, signup] = await Promise.all([
    salesWithRefunds(db, w, w.asOf),
    db.trader.aggregate({
      where: { affiliateId: w.affiliateId, signedUpAt: { gte: w.from, lt: w.to } },
      _max: { signedUpAt: true },
    }),
  ]);
  const values = await partnerKpis(db, { ...w, refundsWithSale: { asOf: w.asOf, sales } });
  const times = [
    ...sales.filter((s) => s.leftCents != null).map((s) => s.occurredAt.getTime()),
    ...(signup._max.signedUpAt ? [signup._max.signedUpAt.getTime()] : []),
  ];
  return { values, lastResultAt: times.length ? new Date(Math.max(...times)) : null };
}

async function readResults(
  db: Db,
  a: {
    brandId: string;
    from: Date;
    to: Date;
    asOf: Date;
    who: readonly Who[];
    rules: Pick<CompetitionRules, 'score' | 'tie' | 'tieKpi'>;
  },
): Promise<Map<string, Results>> {
  // Only what the rules score: with thousands of partners every unneeded count adds up (4.86)
  const need = kpiSources(competitionKpis(a.rules));
  const busy = await partnersWithResults(db, a.brandId, a.from, a.to, need);
  const none: Results = { values: {}, lastResultAt: null };
  const out = new Map<string, Results>();
  const todo = a.who.filter((w) => {
    if (busy.has(w.affiliateId)) return true;
    out.set(w.affiliateId, none);
    return false;
  });
  for (let i = 0; i < todo.length; i += READ_AT_ONCE)
    await Promise.all(
      todo.slice(i, i + READ_AT_ONCE).map(async (w) => {
        out.set(
          w.affiliateId,
          await competitionResults(db, {
            brandId: a.brandId,
            affiliateId: w.affiliateId,
            from: w.from,
            to: a.to,
            asOf: a.asOf,
            need,
          }),
        );
      }),
    );
  return out;
}

const countsFrom = (c: Row, rules: CompetitionRules, joinedAt: Date | null): Date =>
  rules.countFrom === 'JOINED' && joinedAt && joinedAt > c.startsAt ? joinedAt : c.startsAt;

// ─── Standings ────────────────────────────────────────────────────

export interface Standing {
  affiliateId: string;
  kpiValues: Record<string, number>;
  earned: number;
  penalty: number;
  points: number;
  lastResultAt: Date | null;
  /** Not ranked: left, declined, disqualified, or an account that is not active */
  out: boolean;
  placed: Placed;
}

/** Points and places of everyone in the competition, from results already read. */
function standings(
  rules: CompetitionRules,
  entries: readonly { affiliateId: string; out: boolean; penalty: number }[],
  results: ReadonlyMap<string, Results>,
): Standing[] {
  const list = entries.map((e) => {
    const r = results.get(e.affiliateId) ?? { values: {}, lastResultAt: null };
    const earned = pointsOf(rules.score, r.values);
    const kpiValues = Object.fromEntries(
      scoreLines(rules.score, r.values).map((l) => [l.kpi, l.value] as const),
    );
    if (rules.tie === 'KPI' && rules.tieKpi) kpiValues[rules.tieKpi] = r.values[rules.tieKpi] ?? 0;
    return { ...e, kpiValues, earned, points: earned - e.penalty, lastResultAt: r.lastResultAt };
  });
  const placed = new Map(
    rank(
      rules,
      list
        .filter((e) => !e.out)
        .map((e) => ({
          id: e.affiliateId,
          points: e.points,
          tieValue: rules.tieKpi ? (e.kpiValues[rules.tieKpi] ?? 0) : null,
          lastResultAt: e.lastResultAt,
        })),
    ).map((p) => [p.id, p]),
  );
  const none = { place: null, tied: false, prizeCents: 0, prizeId: null };
  return list.map((e) => ({ ...e, placed: placed.get(e.affiliateId) ?? { id: e.affiliateId, ...none } }));
}

/** Names a ranking exactly: who is where, with how many points, winning what. */
export function rankingKey(
  rows: readonly {
    affiliateId: string;
    points: number | bigint;
    place: number | null;
    prizeCents: number;
    prizeId: string | null;
  }[],
): string {
  const lines = rows
    .filter((r) => r.place != null)
    .map((r) => [r.affiliateId, String(r.points), r.place, r.prizeCents, r.prizeId].join('|'))
    .sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 32);
}

const entrySelect = {
  id: true,
  affiliateId: true,
  status: true,
  joinedAt: true,
  number: true,
  kpiValues: true,
  earnedPoints: true,
  penaltyPoints: true,
  points: true,
  lastResultAt: true,
  place: true,
  tied: true,
  prizeCents: true,
  prizeId: true,
  affiliate: { select: { status: true } },
  penalties: { where: { removedAt: null }, select: { points: true } },
} satisfies Prisma.CompetitionEntrySelect;
type EntryRow = Prisma.CompetitionEntryGetPayload<{ select: typeof entrySelect }>;

const isOut = (e: EntryRow) => e.status !== 'JOINED' || e.affiliate.status !== 'ACTIVE';
const penaltyOf = (e: EntryRow) => e.penalties.reduce((s, p) => s + p.points, 0);

/** Adds the partners an AUTO competition takes in once they have results. */
async function takeIn(prisma: PrismaClient, c: Row, now: Date): Promise<void> {
  if (c.join !== 'AUTO' || now < c.startsAt) return;
  const [all, busy, have] = await Promise.all([
    candidates(prisma, c),
    partnersWithResults(prisma, c.brandId, c.startsAt, c.endsAt, kpiSources(competitionKpis(rulesOf(c)))),
    prisma.competitionEntry.findMany({ where: { competitionId: c.id }, select: { affiliateId: true } }),
  ]);
  const known = new Set(have.map((h) => h.affiliateId));
  const fresh = all.filter((id) => busy.has(id) && !known.has(id));
  if (!fresh.length) return;
  await prisma.$transaction(async (tx) => {
    await lock(tx, c.id);
    for (const affiliateId of fresh) await createEntry(tx, c, affiliateId, 'JOINED', c.startsAt);
  }, LONG);
}
const LONG = { timeout: 120_000, maxWait: 20_000 };

/** The caller holds the competition's lock, so numbers never clash. */
async function createEntry(
  tx: Tx,
  c: Pick<Row, 'id' | 'brandId'>,
  affiliateId: string,
  status: 'INVITED' | 'JOINED',
  joinedAt: Date | null,
) {
  const had = await tx.competitionEntry.findUnique({
    where: { competitionId_affiliateId: { competitionId: c.id, affiliateId } },
  });
  if (had) return had;
  const last = await tx.competitionEntry.aggregate({
    where: { competitionId: c.id },
    _max: { number: true },
  });
  return tx.competitionEntry.create({
    data: {
      competitionId: c.id,
      brandId: c.brandId,
      affiliateId,
      number: (last._max.number ?? 0) + 1,
      status,
      joinedAt: status === 'JOINED' ? (joinedAt ?? new Date()) : null,
    },
  });
}

/** Reads everybody's results, outside any lock. */
async function readAll(prisma: PrismaClient, c: Row, asOf: Date) {
  const rules = rulesOf(c);
  const entries = await prisma.competitionEntry.findMany({
    where: { competitionId: c.id },
    select: entrySelect,
  });
  const who = entries.map((e) => ({ affiliateId: e.affiliateId, from: countsFrom(c, rules, e.joinedAt) }));
  return {
    window: windowKey(c),
    results: await readResults(prisma, {
      brandId: c.brandId,
      from: c.startsAt,
      to: c.endsAt,
      asOf,
      who,
      rules,
    }),
  };
}
/** Results read for other days or another way of counting are no use */
const windowKey = (c: Row) =>
  JSON.stringify([c.startsAt, c.endsAt, readCompetitionRules(c.rules)?.countFrom]);

/** Under the lock: ranks with today's rules, entries and penalties, and stores what is different. */
async function store(tx: Tx, c: Row, results: ReadonlyMap<string, Results>, at: Date) {
  const rules = rulesOf(c);
  const entries = await tx.competitionEntry.findMany({
    where: { competitionId: c.id },
    select: entrySelect,
  });
  const rows = standings(
    rules,
    entries.map((e) => ({ affiliateId: e.affiliateId, out: isOut(e), penalty: penaltyOf(e) })),
    results,
  );
  let changed = 0;
  for (const [i, e] of entries.entries()) {
    const s = rows[i] as Standing;
    const same =
      Number(e.earnedPoints) === s.earned &&
      Number(e.penaltyPoints) === s.penalty &&
      Number(e.points) === s.points &&
      e.place === s.placed.place &&
      e.tied === s.placed.tied &&
      e.prizeCents === s.placed.prizeCents &&
      e.prizeId === s.placed.prizeId &&
      e.lastResultAt?.getTime() === s.lastResultAt?.getTime() &&
      sameValues(e.kpiValues, s.kpiValues);
    if (same) continue;
    changed++;
    await tx.competitionEntry.update({
      where: { id: e.id },
      data: {
        kpiValues: s.kpiValues,
        earnedPoints: s.earned,
        penaltyPoints: s.penalty,
        points: s.points,
        lastResultAt: s.lastResultAt,
        place: s.placed.place,
        tied: s.placed.tied,
        prizeCents: s.placed.prizeCents,
        prizeId: s.placed.prizeId,
        scoredAt: at,
      },
    });
  }
  return { rules, entries, rows, changed };
}
function sameValues(a: unknown, b: Record<string, number>) {
  const was = (a ?? {}) as Record<string, number>;
  const keys = new Set([...Object.keys(was), ...Object.keys(b)]);
  return [...keys].every((k) => was[k] === b[k]);
}

/**
 * Works the standings out and stores them. Returns how many entries changed, or null when there is
 * nothing to work out (not started, or already decided).
 */
export async function refreshStandings(
  prisma: PrismaClient,
  id: string,
  now = new Date(),
): Promise<number | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const c = await prisma.competition.findUnique({ where: { id } });
    if (!c || (c.status !== 'OPEN' && c.status !== 'REVIEW') || now < c.startsAt) return null;
    await takeIn(prisma, c, now);
    const read = await readAll(prisma, c, now);
    const done = await prisma.$transaction(async (tx) => {
      const fresh = await lock(tx, id);
      if (fresh.status !== 'OPEN' && fresh.status !== 'REVIEW') return { changed: null };
      if (windowKey(fresh) !== read.window) return null; // changed meanwhile: read again
      const { changed } = await store(tx, fresh, read.results, now);
      await tx.competition.update({ where: { id }, data: { scoredAt: now } });
      return { changed };
    }, LONG);
    if (done) return done.changed;
  }
  return null;
}

// ─── The worker ───────────────────────────────────────────────────

export interface CompetitionRun {
  refreshed: number;
  announced: number;
  ended: number;
  rounds: number;
}

export async function runCompetitions(
  prisma: PrismaClient,
  opts: {
    now?: Date;
    /** Only this one, without making rounds */
    id?: string;
    /** Only this series, its next round included */
    seriesId?: string;
    notify?: CompetitionNotifier;
  } = {},
): Promise<CompetitionRun> {
  const now = opts.now ?? new Date();
  const out: CompetitionRun = { refreshed: 0, announced: 0, ended: 0, rounds: 0 };
  if (!opts.id) out.rounds = await makeNextRounds(prisma, now, opts.seriesId);
  const list = await prisma.competition.findMany({
    where: {
      status: { in: ['OPEN', 'REVIEW'] },
      ...(opts.id && { id: opts.id }),
      ...(opts.seriesId && { seriesId: opts.seriesId }),
    },
    orderBy: { startsAt: 'asc' },
  });
  const problems: string[] = [];
  for (const c of list)
    try {
      if (c.status === 'OPEN' && !c.announcedAt) out.announced += await announce(prisma, c, now, opts.notify);
      if (now < c.startsAt) continue;
      if ((await refreshStandings(prisma, c.id, now)) != null) out.refreshed++;
      if (c.status === 'OPEN' && now >= c.endsAt)
        await prisma.$transaction(async (tx) => {
          const fresh = await lock(tx, c.id);
          // Staff may just have moved the end
          if (fresh.status !== 'OPEN' || now < fresh.endsAt) return;
          await tx.competition.update({ where: { id: c.id }, data: { status: 'REVIEW' } });
          out.ended++;
          await opts.notify?.(tx, {
            kind: 'REVIEW',
            competitionId: c.id,
            affiliateId: null,
            key: `${c.id}:review`,
            at: now,
          });
        }, LONG);
    } catch (e) {
      // One that fails does not stop the others
      problems.push(`${c.name}: ${e instanceof Error ? e.message : e}`);
    }
  if (problems.length) throw new Error(problems.join('; '));
  return out;
}

/** Tells the partners it is for (or who are invited) that it is open, once. */
async function announce(
  prisma: PrismaClient,
  c: Row,
  now: Date,
  notify?: CompetitionNotifier,
): Promise<number> {
  let told = 0;
  if (c.notify && notify) {
    const ids =
      c.join === 'INVITE'
        ? (
            await prisma.competitionEntry.findMany({
              where: { competitionId: c.id, status: 'INVITED' },
              select: { affiliateId: true },
            })
          ).map((e) => e.affiliateId)
        : await candidates(prisma, c);
    for (const affiliateId of ids) {
      await prisma.$transaction((tx) =>
        notify(tx, { kind: 'OPEN', competitionId: c.id, affiliateId, key: `${c.id}:open`, at: now }),
      );
      told++;
    }
  }
  await prisma.competition.update({ where: { id: c.id }, data: { announcedAt: now } });
  return told;
}

/** The next round of each series, once its time has come. A cancelled round ends its series. */
async function makeNextRounds(prisma: PrismaClient, now: Date, seriesId?: string): Promise<number> {
  const last = await prisma.competition.findMany({
    where: { seriesId },
    orderBy: [{ seriesId: 'asc' }, { number: 'desc' }],
    distinct: ['seriesId'],
  });
  let made = 0;
  for (const c of last) {
    if (c.repeat === 'NONE' || c.status === 'DRAFT' || c.status === 'CANCELLED') continue;
    let next = nextRound(c.repeat, c.startDay, c.endDay);
    // The worker was off for long: rounds that are over already are left out
    while (next && competitionBounds(next.startDay, next.endDay, c.timeZone).endsAt <= now)
      next = nextRound(c.repeat, next.startDay, next.endDay);
    if (!next || (c.repeatUntil && next.startDay > c.repeatUntil)) continue;
    if (now < dayStart(addCalendarDays(next.startDay, -c.repeatAheadDays), c.timeZone)) continue;
    const { id: _id, createdAt: _created, updatedAt: _updated, ...copy } = c;
    const invited =
      c.join === 'INVITE'
        ? await prisma.competitionEntry.findMany({
            where: { competitionId: c.id, status: { in: ['INVITED', 'JOINED'] } },
            orderBy: { number: 'asc' },
            select: { affiliateId: true },
          })
        : [];
    const days = next;
    await prisma
      .$transaction(async (tx) => {
        const row = await tx.competition.create({
          data: {
            ...copy,
            names: copy.names as Prisma.InputJsonValue,
            descriptions: copy.descriptions as Prisma.InputJsonValue,
            termsTexts: copy.termsTexts as Prisma.InputJsonValue,
            rules: copy.rules as Prisma.InputJsonValue,
            ...days,
            ...competitionBounds(days.startDay, days.endDay, c.timeZone),
            number: c.number + 1,
            status: c.repeatPublish ? 'OPEN' : 'DRAFT',
            publishedAt: c.repeatPublish ? now : null,
            announcedAt: null,
            scoredAt: null,
            requestedById: null,
            requestedAt: null,
            requestedKey: null,
            approvedById: null,
            approvedAt: null,
            approvalNote: null,
            cancelledAt: null,
            cancelReason: null,
            cancelReasons: {},
          },
        });
        for (const i of invited) await createEntry(tx, row, i.affiliateId, 'INVITED', null);
        made++;
      }, LONG)
      .catch((e) => {
        // Another worker made it
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      });
  }
  return made;
}

// ─── Approving the prizes ─────────────────────────────────────────

export interface ApproveInput {
  id: string;
  /** The ranking the person looked at (rankingKey); another one is refused */
  key: string;
  by: string | null;
  /** Someone else has to approve what one person asked for */
  second?: boolean;
  note?: string | null;
  now?: Date;
  notify?: CompetitionNotifier;
}

/**
 * Pays the prizes of a competition that is over. With `second`, the first person's call only asks;
 * a different person's call for the same ranking pays.
 */
export async function approvePrizes(
  prisma: PrismaClient,
  a: ApproveInput,
): Promise<{ result: 'waiting' | 'approved'; commissions: number; cents: number }> {
  const now = a.now ?? new Date();
  const before = await prisma.competition.findUnique({ where: { id: a.id } });
  if (!before) throw new CompetitionError(404, 'Competition not found');
  if (before.status === 'FINISHED') throw new CompetitionError(409, 'The prizes were approved already');
  if (competitionState(before, now) !== 'REVIEW')
    throw new CompetitionError(409, 'The prizes can be approved once the competition is over');
  await takeIn(prisma, before, now);
  const read = await readAll(prisma, before, now);
  const done = await prisma.$transaction(async (tx) => {
    const c = await lock(tx, a.id);
    if (c.status === 'FINISHED') throw new CompetitionError(409, 'The prizes were approved already');
    if (competitionState(c, now) !== 'REVIEW' || windowKey(c) !== read.window)
      throw new CompetitionError(409, 'The competition was changed just now. Look at it again.');
    const { rules, rows } = await store(tx, c, read.results, now);
    const key = rankingKey(rows.map((r) => ({ affiliateId: r.affiliateId, points: r.points, ...r.placed })));
    // What was worked out just now is kept, so the screen shows what is different
    if (key !== a.key) {
      await tx.competition.update({
        where: { id: c.id },
        data: { scoredAt: now, status: 'REVIEW', requestedById: null, requestedAt: null, requestedKey: null },
      });
      return null;
    }
    if (a.second && (c.requestedKey !== key || !c.requestedById)) {
      await tx.competition.update({
        where: { id: c.id },
        data: { status: 'REVIEW', scoredAt: now, requestedById: a.by, requestedAt: now, requestedKey: key },
      });
      return { result: 'waiting' as const, commissions: 0, cents: 0 };
    }
    if (a.second && c.requestedById === a.by)
      throw new CompetitionError(403, 'You asked for this, so someone else has to approve it');
    const paid = await writePrizes(tx, c, rules, rows, now);
    await tx.competition.update({
      where: { id: c.id },
      data: {
        status: 'FINISHED',
        scoredAt: now,
        approvedAt: now,
        approvedById: a.by,
        approvalNote: a.note || null,
      },
    });
    for (const r of rows)
      if (c.notify && (r.placed.prizeCents > 0 || r.placed.prizeId))
        await a.notify?.(tx, {
          kind: 'PRIZE',
          competitionId: c.id,
          affiliateId: r.affiliateId,
          key: `${c.id}:prize`,
          at: now,
        });
    return { result: 'approved' as const, ...paid };
  }, LONG);
  if (!done)
    throw new CompetitionError(
      409,
      'The results changed since you looked (a refund, a review or a late sale). Check the new ranking, then approve it.',
    );
  return done;
}

async function writePrizes(tx: Tx, c: Row, rules: CompetitionRules, rows: readonly Standing[], now: Date) {
  const winners = rows.filter((r) => r.placed.prizeCents > 0);
  if (!winners.length) return { commissions: 0, cents: 0 };
  const brand = await tx.brand.findUniqueOrThrow({
    where: { id: c.brandId },
    select: { commissionHoldDays: true, fraudSettings: true },
  });
  const settings = fraudSettings(brand.fraudSettings);
  const ids: string[] = [];
  for (const w of winners) {
    const affiliate = await tx.affiliate.findUniqueOrThrow({
      where: { id: w.affiliateId },
      select: { userId: true, riskLevel: true, trustLevel: true },
    });
    const holdDays = holdDaysFor(rules.holdDays ?? brand.commissionHoldDays, affiliate, settings);
    const maturesAt = addDays(now, holdDays);
    const made = await tx.commission.create({
      data: {
        brandId: c.brandId,
        affiliateId: w.affiliateId,
        userId: affiliate.userId,
        kind: 'PRIZE',
        competitionId: c.id,
        amountCents: w.placed.prizeCents,
        rate: 0,
        period: c.startDay,
        earnedAt: now,
        maturesAt,
        status: maturesAt <= now ? 'READY' : 'PENDING',
        calc: {
          competition: c.name,
          number: c.number,
          startDay: c.startDay,
          place: w.placed.place,
          tied: w.placed.tied,
          points: w.points / 100,
          holdDays,
        },
      },
      select: { id: true },
    });
    ids.push(made.id);
  }
  // The masters' percentage, when the rules give it
  if (rules.mastersShare) await createOverrides(tx, ids);
  return { commissions: ids.length, cents: winners.reduce((s, w) => s + w.placed.prizeCents, 0) };
}

// ─── Checking a ranking again ─────────────────────────────────────

export interface RankingDifference {
  affiliateId: string;
  stored: { points: number; place: number | null; prizeCents: number };
  now: { points: number; place: number | null; prizeCents: number };
}

/**
 * Works a finished ranking out again from the source rows, as they were known when the prizes were
 * approved: refunds that came later do not count. Changes nothing.
 */
export async function recheckRanking(
  prisma: PrismaClient,
  id: string,
): Promise<{ checked: number; differences: RankingDifference[] }> {
  const c = await prisma.competition.findUnique({ where: { id } });
  if (!c) throw new CompetitionError(404, 'Competition not found');
  if (c.status !== 'FINISHED' || !c.approvedAt)
    throw new CompetitionError(409, 'Only a finished competition can be checked again');
  const { results } = await readAll(prisma, c, c.approvedAt);
  const entries = await prisma.competitionEntry.findMany({
    where: { competitionId: id },
    select: { ...entrySelect, prizeCents: true },
  });
  // An account closed since then was still in the ranking
  const rows = standings(
    rulesOf(c),
    entries.map((e) => ({
      affiliateId: e.affiliateId,
      out: e.status !== 'JOINED' || (isOut(e) && e.place == null),
      penalty: penaltyOf(e),
    })),
    results,
  );
  const differences = entries.flatMap((e, i) => {
    const r = rows[i] as Standing;
    const stored = { points: Number(e.points), place: e.place, prizeCents: e.prizeCents };
    const now = { points: r.points, place: r.placed.place, prizeCents: r.placed.prizeCents };
    return JSON.stringify(stored) === JSON.stringify(now)
      ? []
      : [{ affiliateId: e.affiliateId, stored, now }];
  });
  return { checked: entries.length, differences };
}

// ─── Taking part ──────────────────────────────────────────────────

const OPEN_FOR_ENTRY: CompetitionState[] = ['UPCOMING', 'RUNNING'];

/** A partner joins, accepts, declines or leaves. Returns the entry's new status. */
export async function enterCompetition(
  prisma: PrismaClient,
  a: { id: string; affiliateId: string; action: 'join' | 'leave'; now?: Date },
): Promise<'JOINED' | 'LEFT' | 'DECLINED'> {
  const now = a.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const c = await lock(tx, a.id);
    const entry = await tx.competitionEntry.findUnique({
      where: { competitionId_affiliateId: { competitionId: a.id, affiliateId: a.affiliateId } },
    });
    const allowed = entry ? true : c.join !== 'INVITE' && (await mayTakePart(tx, c, a.affiliateId));
    if (!allowed || c.status === 'DRAFT') throw new CompetitionError(404, 'Competition not found');
    if (!OPEN_FOR_ENTRY.includes(competitionState(c, now)))
      throw new CompetitionError(409, 'This competition is over');
    if (entry?.status === 'DISQUALIFIED') throw new CompetitionError(409, 'You are out of this competition');
    if (a.action === 'join') {
      if (!entry) await createEntry(tx, c, a.affiliateId, 'JOINED', c.join === 'AUTO' ? c.startsAt : now);
      else if (entry.status !== 'JOINED')
        await tx.competitionEntry.update({
          where: { id: entry.id },
          // Coming back never moves the day results count from
          data: { status: 'JOINED', joinedAt: entry.joinedAt ?? now },
        });
      return 'JOINED';
    }
    const status = entry?.status === 'INVITED' ? ('DECLINED' as const) : ('LEFT' as const);
    const row = entry ?? (await createEntry(tx, c, a.affiliateId, 'JOINED', c.startsAt));
    await tx.competitionEntry.update({
      where: { id: row.id },
      data: { status, place: null, tied: false, prizeCents: 0, prizeId: null },
    });
    return status;
  }, LONG);
}

/** Staff invite partners, or (in other competitions) put them in directly. Returns who is new. */
export async function addEntries(
  prisma: PrismaClient,
  a: { id: string; affiliateIds: string[]; now?: Date; notify?: CompetitionNotifier },
): Promise<string[]> {
  const now = a.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const c = await lock(tx, a.id);
    const state = competitionState(c, now);
    if (state !== 'DRAFT' && !OPEN_FOR_ENTRY.includes(state))
      throw new CompetitionError(409, 'Partners can be added until the competition ends');
    const added: string[] = [];
    for (const affiliateId of new Set(a.affiliateIds)) {
      const had = await tx.competitionEntry.findUnique({
        where: { competitionId_affiliateId: { competitionId: a.id, affiliateId } },
      });
      if (had && (had.status === 'JOINED' || had.status === 'INVITED' || had.status === 'DISQUALIFIED'))
        continue;
      const status = c.join === 'INVITE' ? ('INVITED' as const) : ('JOINED' as const);
      if (had)
        await tx.competitionEntry.update({
          where: { id: had.id },
          data: { status, ...(status === 'JOINED' && { joinedAt: had.joinedAt ?? now }) },
        });
      else await createEntry(tx, c, affiliateId, status, c.join === 'AUTO' ? c.startsAt : now);
      added.push(affiliateId);
      // Before it is announced, the announcement tells them
      if (c.announcedAt && c.notify)
        await a.notify?.(tx, {
          kind: 'OPEN',
          competitionId: c.id,
          affiliateId,
          key: `${c.id}:open${had ? `:${now.getTime()}` : ''}`,
          at: now,
        });
    }
    return added;
  }, LONG);
}

const entryIn = async (tx: Tx, competitionId: string, entryId: string) => {
  const e = await tx.competitionEntry.findFirst({ where: { id: entryId, competitionId } });
  if (!e) throw new CompetitionError(404, 'That partner is not in this competition');
  return e;
};
const beforeApproval = (c: Row) => {
  if (c.status !== 'OPEN' && c.status !== 'REVIEW')
    throw new CompetitionError(409, 'The ranking is final: nothing about it can be changed');
};

/** Disqualifies a partner with a reason they read, or takes them back in. */
export async function setDisqualified(
  prisma: PrismaClient,
  a: {
    id: string;
    entryId: string;
    out: boolean;
    reason?: string;
    reasons?: Record<string, string>;
    by: string | null;
    now?: Date;
    notify?: CompetitionNotifier;
  },
): Promise<{ affiliateId: string }> {
  const now = a.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const c = await lock(tx, a.id);
    beforeApproval(c);
    const e = await entryIn(tx, a.id, a.entryId);
    if (a.out === (e.status === 'DISQUALIFIED'))
      throw new CompetitionError(
        409,
        a.out ? 'This partner is out already' : 'This partner is not disqualified',
      );
    if (a.out && !a.reason?.trim()) throw new CompetitionError(400, 'Give a reason: the partner sees it');
    await tx.competitionEntry.update({
      where: { id: e.id },
      data: a.out
        ? {
            status: 'DISQUALIFIED',
            reason: a.reason?.trim(),
            reasons: a.reasons ?? {},
            decidedById: a.by,
            decidedAt: now,
            place: null,
            tied: false,
            prizeCents: 0,
            prizeId: null,
          }
        : {
            status: 'JOINED',
            joinedAt: e.joinedAt ?? now,
            reason: null,
            reasons: {},
            decidedById: a.by,
            decidedAt: now,
          },
    });
    if (a.out && c.notify)
      await a.notify?.(tx, {
        kind: 'DISQUALIFIED',
        competitionId: c.id,
        affiliateId: e.affiliateId,
        key: `${c.id}:out:${now.getTime()}`,
        at: now,
      });
    return { affiliateId: e.affiliateId };
  }, LONG);
}

/** Takes points off, with a reason the partner reads. */
export async function addPenalty(
  prisma: PrismaClient,
  a: {
    id: string;
    entryId: string;
    /** Hundredths */
    points: number;
    reason: string;
    reasons?: Record<string, string>;
    by: string | null;
  },
) {
  return prisma.$transaction(async (tx) => {
    const c = await lock(tx, a.id);
    beforeApproval(c);
    const e = await entryIn(tx, a.id, a.entryId);
    if (!Number.isInteger(a.points) || a.points <= 0)
      throw new CompetitionError(400, 'Enter the points to take off, above 0');
    if (!a.reason.trim()) throw new CompetitionError(400, 'Give a reason: the partner sees it');
    return tx.competitionPenalty.create({
      data: {
        brandId: c.brandId,
        competitionId: c.id,
        entryId: e.id,
        points: a.points,
        reason: a.reason.trim(),
        reasons: a.reasons ?? {},
        createdById: a.by,
      },
      include: { entry: { select: { affiliateId: true } } },
    });
  }, LONG);
}

/** Gives a penalty's points back; it stays in the list, marked as taken back. */
export async function removePenalty(
  prisma: PrismaClient,
  a: { id: string; penaltyId: string; by: string | null; now?: Date },
) {
  return prisma.$transaction(async (tx) => {
    beforeApproval(await lock(tx, a.id));
    const p = await tx.competitionPenalty.findFirst({
      where: { id: a.penaltyId, competitionId: a.id, removedAt: null },
    });
    if (!p) throw new CompetitionError(404, 'This penalty was taken back already');
    return tx.competitionPenalty.update({
      where: { id: p.id },
      data: { removedAt: a.now ?? new Date(), removedById: a.by },
      include: { entry: { select: { affiliateId: true } } },
    });
  }, LONG);
}

// ─── Preview ──────────────────────────────────────────────────────

export interface CompetitionPreview {
  startsAt: Date;
  endsAt: Date;
  /** Partners it would be for, and those of them with points */
  partners: number;
  ranked: number;
  /** Money prizes in all, and for the masters nothing is counted here */
  cents: number;
  rows: {
    affiliateId: string;
    points: number;
    place: number | null;
    tied: boolean;
    prizeCents: number;
    prizeId: string | null;
    lines: { kpi: string; value: number; points: number }[];
  }[];
}

/** What these rules would have given over some days, for everyone they are for. Writes nothing. */
export async function previewCompetition(
  prisma: PrismaClient,
  a: TakesPart & {
    brandId: string;
    rules: CompetitionRules;
    startDay: string;
    endDay: string;
    timeZone: string;
    /** Only these partners (a competition on invitation) */
    only?: string[];
    now?: Date;
    limit?: number;
  },
): Promise<CompetitionPreview> {
  const now = a.now ?? new Date();
  const { startsAt, endsAt } = competitionBounds(a.startDay, a.endDay, a.timeZone);
  const ids = a.only
    ? (await candidates(prisma, { ...a, ...EVERYBODY })).filter((id) => a.only?.includes(id))
    : await candidates(prisma, a);
  const results = await readResults(prisma, {
    brandId: a.brandId,
    from: startsAt,
    to: endsAt,
    asOf: now,
    who: ids.map((affiliateId) => ({ affiliateId, from: startsAt })),
    rules: a.rules,
  });
  const rows = standings(
    a.rules,
    ids.map((affiliateId) => ({ affiliateId, out: false, penalty: 0 })),
    results,
  )
    .filter((r) => r.placed.place != null)
    .sort(
      (x, y) =>
        (x.placed.place as number) - (y.placed.place as number) || (x.affiliateId < y.affiliateId ? -1 : 1),
    );
  return {
    startsAt,
    endsAt,
    partners: ids.length,
    ranked: rows.length,
    cents: rows.reduce((s, r) => s + r.placed.prizeCents, 0),
    rows: rows.slice(0, a.limit ?? 50).map((r) => ({
      affiliateId: r.affiliateId,
      points: r.points,
      place: r.placed.place,
      tied: r.placed.tied,
      prizeCents: r.placed.prizeCents,
      prizeId: r.placed.prizeId,
      lines: scoreLines(a.rules.score, r.kpiValues),
    })),
  };
}
const EVERYBODY: TakesPart = {
  affiliateIds: [],
  partnerGroupIds: [],
  countries: [],
  excludedAffiliateIds: [],
};

/** Sales of the competition's days still held for review: they count once approved. */
export async function salesInReview(db: Db, c: Row): Promise<number> {
  const joined = { competitionEntries: { some: { competitionId: c.id, status: 'JOINED' as const } } };
  // An automatic one has no entry yet for a partner whose only sales are the held ones
  const all = c.join === 'AUTO' && (c.status === 'OPEN' || c.status === 'REVIEW');
  return db.platformEvent.count({
    where: {
      type: { in: ['PURCHASE', 'RESET'] },
      reviewStatus: 'PENDING',
      occurredAt: { gte: c.startsAt, lt: c.endsAt },
      affiliate: all
        ? {
            OR: [joined, { competitionEntries: { none: { competitionId: c.id } } }],
            id: { in: await candidates(db, c) },
          }
        : joined,
    },
  });
}
