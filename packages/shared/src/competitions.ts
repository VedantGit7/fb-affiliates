/**
 * Competitions (SPEC GAM-2, PRT-15) as rules without the database: how a partner's results become
 * points, who is placed where, who wins what, and when a repeating competition runs again. The
 * worker, the preview, the approval and the portal all use these, so they always agree, and the
 * final ranking can be worked out again from the same numbers.
 *
 * Points are kept in hundredths as whole numbers, so adding them never rounds twice.
 */
import { addDays } from './time-zone';

// ─── Rules ────────────────────────────────────────────────────────

export interface ScoreItem {
  kpi: string;
  /** Points given, up to four decimals; below 0 takes points off */
  points: string;
  /** For how much of the KPI, in its own unit: cents for money, 0.01 = 1% for a rate */
  per: number;
}

export const TIE_RULES = ['SHARED', 'FULL', 'EARLIEST', 'KPI'] as const;
/**
 * When partners have the same points:
 *   SHARED    they take the same place and share the money of the places they fill
 *   FULL      they take the same place and each gets that place's whole prize
 *   EARLIEST  the one whose last sale or sign-up came first is ahead
 *   KPI       the one with more of another KPI is ahead
 * Partners still level after EARLIEST or KPI share, as under SHARED.
 */
export type TieRule = (typeof TIE_RULES)[number];

export interface Prize {
  id: string;
  /** Places from … to, both included; one place when they are the same */
  from: number;
  to: number;
  /** Money for each place */
  cents: number | null;
  /** Something else, in words ("A MacBook"), for each place */
  text: string | null;
  /** The same in other portal languages */
  texts: Record<string, string>;
}

export interface CompetitionRules {
  score: ScoreItem[];
  tie: TieRule;
  /** For tie KPI */
  tieKpi: string | null;
  /** Points (hundredths) needed to win anything; null: more than 0 */
  minPoints: number | null;
  /** Partners who join later count from the start of the competition, or from when they joined */
  countFrom: 'START' | 'JOINED';
  prizes: Prize[];
  /** Days a money prize is held after approval; null: the programme's hold */
  holdDays: number | null;
  /** Whether a winner's masters earn their percentage on the prize too */
  mastersShare: boolean;
}

export const MAX_SCORE_ITEMS = 10;
export const MAX_PRIZES = 100;
export const MAX_PLACE = 1000;

export const exampleRules = (): CompetitionRules => ({
  score: [
    { kpi: 'netRevenueCents', points: '1', per: 10_000 },
    { kpi: 'firstPurchases', points: '5', per: 1 },
  ],
  tie: 'SHARED',
  tieKpi: null,
  minPoints: null,
  countFrom: 'START',
  prizes: [
    { id: 'p1', from: 1, to: 1, cents: 50_000, text: null, texts: {} },
    { id: 'p2', from: 2, to: 2, cents: 25_000, text: null, texts: {} },
    { id: 'p3', from: 3, to: 3, cents: 10_000, text: null, texts: {} },
  ],
  holdDays: null,
  mastersShare: false,
});

/** Every KPI the rules read. */
export const competitionKpis = (r: Pick<CompetitionRules, 'score' | 'tie' | 'tieKpi'>): string[] => [
  ...new Set([...r.score.map((s) => s.kpi), ...(r.tie === 'KPI' && r.tieKpi ? [r.tieKpi] : [])]),
];

export const placesWithPrize = (r: Pick<CompetitionRules, 'prizes'>): number =>
  r.prizes.reduce((s, p) => s + p.to - p.from + 1, 0);
/** The most money the prizes can come to, when nobody is level (or ties share). */
export const prizeMoney = (r: Pick<CompetitionRules, 'prizes'>): number =>
  r.prizes.reduce((s, p) => s + (p.cents ?? 0) * (p.to - p.from + 1), 0);

// ─── Points ───────────────────────────────────────────────────────

export type KpiValues = Readonly<Record<string, number | null | undefined>>;

/** Half away from zero, so a minus item mirrors a plus one; the last digits of 0.1 + 0.2 ignored. */
const round = (n: number): number => {
  const r = Math.round(Math.abs(n) * (1 + Number.EPSILON * 4));
  return n < 0 && r !== 0 ? -r : r;
};

export interface ScoreLine {
  kpi: string;
  value: number;
  /** Hundredths of a point */
  points: number;
}
/** What each item of the score gives for these results. */
export const scoreLines = (score: readonly ScoreItem[], values: KpiValues): ScoreLine[] =>
  score.map((s) => {
    const value = values[s.kpi] ?? 0;
    // Points are read in ten-thousandths, so the sum is done on whole numbers where it can be
    const tenThousandths = Math.round(Number(s.points) * 10_000);
    return { kpi: s.kpi, value, points: round((value * tenThousandths) / (s.per * 100)) };
  });
export const pointsOf = (score: readonly ScoreItem[], values: KpiValues): number =>
  scoreLines(score, values).reduce((sum, l) => sum + l.points, 0);

// ─── Places and prizes ────────────────────────────────────────────

export interface Entrant {
  id: string;
  /** Hundredths, after penalties */
  points: number;
  /** For tie KPI */
  tieValue?: number | null;
  /** For tie EARLIEST: their last sale or sign-up that counted */
  lastResultAt?: Date | null;
}
export interface Placed {
  id: string;
  /** null: no points, so no place */
  place: number | null;
  /** Someone else has the same place */
  tied: boolean;
  prizeCents: number;
  /** The prize in words is that of this prize row (its `id`) */
  prizeId: string | null;
}

export const prizeFor = (r: Pick<CompetitionRules, 'prizes'>, place: number): Prize | undefined =>
  r.prizes.find((p) => place >= p.from && place <= p.to);

/** Who is ahead of whom: below 0 when a is ahead, 0 when the rules cannot tell them apart. */
function compare(r: Pick<CompetitionRules, 'tie'>, a: Entrant, b: Entrant): number {
  if (a.points !== b.points) return b.points - a.points;
  if (r.tie === 'EARLIEST') {
    const at = (e: Entrant) => e.lastResultAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
    return at(a) - at(b);
  }
  if (r.tie === 'KPI') return (b.tieValue ?? 0) - (a.tieValue ?? 0);
  return 0;
}

/**
 * Places everybody with points, best first, and gives the prizes. Partners who stay level have the
 * same place and the places behind them stay empty (1, 1, 3). The order of the input never matters:
 * level partners come out by ID, and a cent that cannot be shared goes to the first of them.
 */
export function rank(
  r: Pick<CompetitionRules, 'tie' | 'prizes' | 'minPoints'>,
  entrants: readonly Entrant[],
): Placed[] {
  const byId = (a: Entrant, b: Entrant) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const list = entrants.filter((e) => e.points > 0).sort((a, b) => compare(r, a, b) || byId(a, b));
  const out: Placed[] = [];
  for (let i = 0; i < list.length; ) {
    const first = list[i] as Entrant;
    let n = 1;
    while (i + n < list.length && compare(r, first, list[i + n] as Entrant) === 0) n++;
    const place = i + 1;
    const wins = r.minPoints == null || first.points >= r.minPoints;
    const prize = wins ? prizeFor(r, place) : undefined;
    let pool = 0;
    if (wins && r.tie !== 'FULL') for (let k = 0; k < n; k++) pool += prizeFor(r, place + k)?.cents ?? 0;
    for (let k = 0; k < n; k++) {
      const share = Math.floor(pool / n) + (k < pool % n ? 1 : 0);
      out.push({
        id: (list[i + k] as Entrant).id,
        place,
        tied: n > 1,
        prizeCents: r.tie === 'FULL' ? (prize?.cents ?? 0) : share,
        prizeId: prize?.text ? prize.id : null,
      });
    }
    i += n;
  }
  for (const e of [...entrants].filter((x) => x.points <= 0).sort(byId))
    out.push({ id: e.id, place: null, tied: false, prizeCents: 0, prizeId: null });
  return out;
}

// ─── What changed ─────────────────────────────────────────────────

export const CHANGE_PARTS = ['SCORING', 'PRIZES', 'TIE', 'END', 'TIME_ZONE'] as const;
export type ChangePart = (typeof CHANGE_PARTS)[number];

export interface CompetitionTerms {
  rules: CompetitionRules;
  endDay: string;
  timeZone: string;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Which of the terms partners rely on are different: these need a reason while it runs. */
export function changedParts(a: CompetitionTerms, b: CompetitionTerms): ChangePart[] {
  const scoring = (r: CompetitionRules) => [
    r.score.map((s) => [s.kpi, Number(s.points), s.per]),
    r.countFrom,
  ];
  const prizes = (r: CompetitionRules) => [
    r.prizes.map((p) => [p.from, p.to, p.cents, p.text]),
    r.minPoints,
    r.holdDays,
  ];
  const tie = (r: CompetitionRules) => [r.tie, r.tie === 'KPI' ? r.tieKpi : null];
  return [
    !same(scoring(a.rules), scoring(b.rules)) && ('SCORING' as const),
    !same(prizes(a.rules), prizes(b.rules)) && ('PRIZES' as const),
    !same(tie(a.rules), tie(b.rules)) && ('TIE' as const),
    a.endDay !== b.endDay && ('END' as const),
    a.timeZone !== b.timeZone && ('TIME_ZONE' as const),
  ].filter((x): x is ChangePart => !!x);
}

// ─── Repeating ────────────────────────────────────────────────────

export const REPEATS = ['NONE', 'WEEKLY', 'MONTHLY', 'QUARTERLY'] as const;
export type Repeat = (typeof REPEATS)[number];

const date = (day: string) => new Date(`${day}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const lastOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** The same day `n` months on; a month's last day stays the last day. */
export function addMonths(day: string, n: number): string {
  const d = date(day);
  const [y, m, dd] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  const target = new Date(Date.UTC(y, m + n, 1));
  const last = lastOfMonth(target.getUTCFullYear(), target.getUTCMonth());
  target.setUTCDate(dd === lastOfMonth(y, m) ? last : Math.min(dd, last));
  return iso(target);
}

/** The days of the next round, after this one; null when it does not repeat. */
export function nextRound(
  repeat: Repeat,
  startDay: string,
  endDay: string,
): { startDay: string; endDay: string } | null {
  if (repeat === 'NONE') return null;
  const move = (day: string, times: number, end = false) =>
    repeat === 'WEEKLY'
      ? addDays(day, 7 * times)
      : end
        ? addMonths(day, (repeat === 'MONTHLY' ? 1 : 3) * times)
        : firstKeeps(day, (repeat === 'MONTHLY' ? 1 : 3) * times);
  // A round longer than its repetition skips ahead, so two rounds never overlap
  for (let times = 1; times <= 60; times++) {
    const next = { startDay: move(startDay, times), endDay: move(endDay, times, true) };
    if (next.startDay > endDay) return next;
  }
  return null;
}
/** A start on the 30th of April stays the 30th: only an end day follows the month's last day. */
function firstKeeps(day: string, n: number): string {
  const d = date(day);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  target.setUTCDate(Math.min(d.getUTCDate(), lastOfMonth(target.getUTCFullYear(), target.getUTCMonth())));
  return iso(target);
}

// ─── Names and texts ──────────────────────────────────────────────

/** A text in a language; empty ones fall back to the English one. */
export { localText } from './loyalty';

/** What staff can write in a name or text of a repeating competition. */
export const TITLE_PLACEHOLDERS = ['{month}', '{quarter}', '{year}', '{number}'] as const;

/** Fills {month}, {quarter}, {year} and {number} from the round's first day. */
export function fillTitle(text: string, round: { startDay: string; number: number }, locale: string): string {
  const d = date(round.startDay);
  const values: Record<string, string> = {
    month: d.toLocaleDateString(locale, { month: 'long', timeZone: 'UTC' }),
    quarter: `Q${Math.floor(d.getUTCMonth() / 3) + 1}`,
    year: String(d.getUTCFullYear()),
    number: String(round.number),
  };
  return text.replace(/\{(month|quarter|year|number)\}/g, (_, k: string) => values[k] as string);
}

export const NICKNAME_MAX = 24;
/**
 * What partners may call themselves on a leaderboard: letters, digits, spaces and . _ - ' ; no
 * links or email addresses. Returns the cleaned name, or null when it is not allowed.
 */
export function cleanNickname(v: string): string | null {
  const n = v.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (n.length < 2 || n.length > NICKNAME_MAX) return null;
  if (!/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._'-]*$/u.test(n)) return null;
  // "example.com" would be an advert
  return /\.\p{L}{2,}/u.test(n) ? null : n;
}
