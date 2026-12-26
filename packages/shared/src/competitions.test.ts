import { describe, expect, it } from 'vitest';
import {
  addMonths,
  type CompetitionRules,
  changedParts,
  cleanNickname,
  competitionKpis,
  type Entrant,
  exampleRules,
  fillTitle,
  nextRound,
  placesWithPrize,
  pointsOf,
  prizeMoney,
  rank,
  scoreLines,
} from './competitions';

const rules = (over: Partial<CompetitionRules> = {}): CompetitionRules => ({ ...exampleRules(), ...over });
const e = (id: string, points: number, over: Partial<Entrant> = {}): Entrant => ({ id, points, ...over });
/** "a:1 b:1 c:3" and the money */
const places = (r: ReturnType<typeof rank>) =>
  r.map((p) => `${p.id}:${p.place ?? '-'}:${p.prizeCents}`).join(' ');

describe('points', () => {
  it('weighs KPIs in their own units', () => {
    const score = [
      { kpi: 'netRevenueCents', points: '1', per: 10_000 }, // 1 per $100
      { kpi: 'firstPurchases', points: '5', per: 1 },
      { kpi: 'refunds', points: '-2.5', per: 1 },
      { kpi: 'passRate', points: '0.1', per: 0.01 }, // 0.1 per 1%
    ];
    const values = { netRevenueCents: 123_456, firstPurchases: 3, refunds: 2, passRate: 0.25 };
    expect(scoreLines(score, values).map((l) => l.points)).toEqual([1235, 1500, -500, 250]);
    expect(pointsOf(score, values)).toBe(2485);
  });
  it('counts a missing result as nothing and mirrors minus items', () => {
    expect(pointsOf([{ kpi: 'x', points: '3', per: 1 }], {})).toBe(0);
    const at = (points: string) => pointsOf([{ kpi: 'x', points, per: 3 }], { x: 0.5 });
    expect(at('0.03')).toBe(1); // 0.5 hundredths, half away from zero
    expect(at('-0.03')).toBe(-1);
  });
  it('lists the KPIs it reads', () => {
    expect(competitionKpis(rules())).toEqual(['netRevenueCents', 'firstPurchases']);
    expect(competitionKpis(rules({ tie: 'KPI', tieKpi: 'signups' }))).toContain('signups');
    expect(competitionKpis(rules({ tie: 'SHARED', tieKpi: 'signups' }))).not.toContain('signups');
  });
});

describe('ranking', () => {
  const r = rules(); // 500, 250, 100
  it('gives the places and prizes by points', () => {
    expect(places(rank(r, [e('c', 10), e('a', 30), e('b', 20), e('d', 5)]))).toBe(
      'a:1:50000 b:2:25000 c:3:10000 d:4:0',
    );
  });
  it('leaves partners without points without a place', () => {
    expect(places(rank(r, [e('a', 0), e('b', -5), e('c', 1)]))).toBe('c:1:50000 a:-:0 b:-:0');
  });
  it('shares the money of the places level partners fill, to the cent', () => {
    expect(places(rank(r, [e('a', 10), e('b', 10), e('c', 5)]))).toBe('a:1:37500 b:1:37500 c:3:10000');
    const three = rank(rules({ prizes: [{ ...(r.prizes[0] as never as object), cents: 100 } as never] }), [
      e('c', 1),
      e('b', 1),
      e('a', 1),
    ]);
    expect(places(three)).toBe('a:1:34 b:1:33 c:1:33');
    expect(three.every((p) => p.tied)).toBe(true);
  });
  it('pays every level partner in full when staff choose that', () => {
    expect(places(rank(rules({ tie: 'FULL' }), [e('a', 10), e('b', 10), e('c', 5)]))).toBe(
      'a:1:50000 b:1:50000 c:3:10000',
    );
  });
  it('puts whoever got there first ahead', () => {
    const at = (d: string) => ({ lastResultAt: new Date(d) });
    const list = [e('a', 10, at('2026-11-20')), e('b', 10, at('2026-11-10')), e('c', 10)];
    expect(places(rank(rules({ tie: 'EARLIEST' }), list))).toBe('b:1:50000 a:2:25000 c:3:10000');
  });
  it('lets another KPI decide, and shares when that is level too', () => {
    const kpi = rules({ tie: 'KPI', tieKpi: 'signups' });
    const list = [e('a', 10, { tieValue: 3 }), e('b', 10, { tieValue: 9 }), e('c', 10, { tieValue: 3 })];
    expect(places(rank(kpi, list))).toBe('b:1:50000 a:2:17500 c:2:17500');
  });
  it('gives no prize below the least points, and described prizes by their place', () => {
    const rs = rules({
      minPoints: 100,
      prizes: [
        { id: 'mac', from: 1, to: 1, cents: null, text: 'A MacBook', texts: {} },
        { id: 'cash', from: 2, to: 5, cents: 5_000, text: null, texts: {} },
      ],
    });
    const got = rank(rs, [e('a', 300), e('b', 200), e('c', 99)]);
    expect(got.map((p) => [p.id, p.place, p.prizeId, p.prizeCents])).toEqual([
      ['a', 1, 'mac', 0],
      ['b', 2, null, 5_000],
      ['c', 3, null, 0],
    ]);
    expect(placesWithPrize(rs)).toBe(5);
    expect(prizeMoney(rs)).toBe(20_000);
  });
  it('comes out the same whatever order the partners are read in', () => {
    for (const tie of ['SHARED', 'FULL', 'EARLIEST', 'KPI'] as const) {
      const list = Array.from({ length: 40 }, (_, i) =>
        e(`p${String(i).padStart(2, '0')}`, (i * 7) % 5, {
          tieValue: i % 3,
          lastResultAt: i % 4 ? new Date(2026, 10, 1 + (i % 6)) : null,
        }),
      );
      const once = rank(rules({ tie, tieKpi: 'signups' }), list);
      const mixed = [...list].sort((a, b) => (a.id.charCodeAt(2) - b.id.charCodeAt(2)) * 3 - 1);
      expect(rank(rules({ tie, tieKpi: 'signups' }), mixed.reverse())).toEqual(once);
      // Never more money than the prizes hold, unless everyone level is paid in full
      const paid = once.reduce((s, p) => s + p.prizeCents, 0);
      if (tie !== 'FULL') expect(paid).toBeLessThanOrEqual(prizeMoney(rules()));
    }
  });
});

describe('changes partners are told about', () => {
  const terms = { rules: rules(), endDay: '2026-12-31', timeZone: 'UTC' };
  it('names the parts', () => {
    expect(changedParts(terms, terms)).toEqual([]);
    expect(changedParts(terms, { ...terms, endDay: '2027-01-15' })).toEqual(['END']);
    expect(
      changedParts(terms, { ...terms, rules: rules({ tie: 'EARLIEST', countFrom: 'JOINED', minPoints: 5 }) }),
    ).toEqual(['SCORING', 'PRIZES', 'TIE']);
  });
  it('leaves out what does not change the deal', () => {
    const same = rules({
      score: [{ kpi: 'netRevenueCents', points: '1.0', per: 10_000 }, rules().score[1]!],
    });
    same.prizes[0] = { ...same.prizes[0]!, texts: { es: 'Otro texto' } };
    expect(changedParts(terms, { ...terms, rules: { ...same, mastersShare: true } })).toEqual([]);
  });
});

describe('repeating', () => {
  it('moves whole months, weeks and quarters', () => {
    expect(nextRound('MONTHLY', '2026-11-01', '2026-11-30')).toEqual({
      startDay: '2026-12-01',
      endDay: '2026-12-31',
    });
    expect(nextRound('MONTHLY', '2027-01-01', '2027-01-31')?.endDay).toBe('2027-02-28');
    expect(nextRound('WEEKLY', '2026-12-14', '2026-12-20')).toEqual({
      startDay: '2026-12-21',
      endDay: '2026-12-27',
    });
    expect(nextRound('QUARTERLY', '2026-10-01', '2026-12-31')).toEqual({
      startDay: '2027-01-01',
      endDay: '2027-03-31',
    });
    expect(nextRound('NONE', '2026-10-01', '2026-12-31')).toBeNull();
  });
  it('never overlaps a round longer than the repetition', () => {
    const next = nextRound('WEEKLY', '2026-12-01', '2026-12-10');
    expect(next?.startDay).toBe('2026-12-15');
  });
  it('keeps days inside the month', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-01-15', 12)).toBe('2028-01-15');
  });
  it('fills the name from the round', () => {
    const round = { startDay: '2026-12-01', number: 3 };
    expect(fillTitle('{month} cup {year} no. {number} ({quarter})', round, 'en-GB')).toBe(
      'December cup 2026 no. 3 (Q4)',
    );
    expect(fillTitle('Copa de {month} {other}', round, 'es-ES')).toBe('Copa de diciembre {other}');
  });
});

describe('nicknames', () => {
  it('takes ordinary names and refuses adverts and noise', () => {
    expect(cleanNickname('  Top   Gun ')).toBe('Top Gun');
    expect(cleanNickname("D'Arc_9")).toBe("D'Arc_9");
    expect(cleanNickname('Ñandú 7')).toBe('Ñandú 7');
    for (const bad of ['x', 'a'.repeat(25), 'me@site', 'visit site.com', '<b>', '---', 'https://x'])
      expect(cleanNickname(bad)).toBeNull();
  });
});
