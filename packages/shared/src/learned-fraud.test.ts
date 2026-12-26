import { describe, expect, it } from 'vitest';
import {
  type Case,
  cannotSwitchOn,
  DEFAULT_LEARNED_SETTINGS,
  heldOut,
  inputsOf,
  learnedSettings,
  learnedSettingsProblem,
  pointsFor,
  rankScore,
  readModel,
  reasonsFor,
  reasonsLine,
  SIGNAL_KEYS,
  type SignalFacts,
  scoreOf,
  train,
} from './learned-fraud';

const RULES = ['self_referral', 'fast_conversion'];
const facts = (over: Partial<SignalFacts> = {}): SignalFacts => ({
  rules: [],
  amountCents: 10_000,
  clickMinutes: 600,
  signupMinutes: 2000,
  firstPurchase: true,
  countryMismatch: false,
  partnerDays: 200,
  partnerRejectedShare: 0,
  traderSales: 0,
  ...over,
});

/** Made-up cases: fraud buys minutes after the click, from another country, from young partners */
function madeUp(n: number, seed = 1) {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
  const out: { id: string; f: SignalFacts; y: 0 | 1 }[] = [];
  for (let i = 0; i < n; i++) {
    const y = (i % 2) as 0 | 1;
    const f = facts({
      clickMinutes: y ? 2 + rnd() * 20 : 60 + rnd() * 5000,
      countryMismatch: y ? rnd() < 0.7 : rnd() < 0.1,
      partnerDays: y ? rnd() * 30 : 30 + rnd() * 700,
      amountCents: Math.round(5000 + rnd() * 50_000),
      rules: rnd() < (y ? 0.5 : 0.3) ? ['fast_conversion'] : [],
    });
    out.push({ id: `case-${seed}-${i}`, f, y });
  }
  return out;
}
const casesOf = (rows: ReturnType<typeof madeUp>, signals = SIGNAL_KEYS): Case[] =>
  rows.map((r) => ({ id: r.id, x: inputsOf(r.f, signals, RULES), y: r.y }));

describe('the learned fraud score (BEY-11)', () => {
  it('learns made-up fraud and puts unseen cases in a much better order than chance', () => {
    const all = casesOf(madeUp(400));
    const m = train(all.filter((c) => !heldOut(c.id)));
    const test = all.filter((c) => heldOut(c.id));
    expect(test.length).toBeGreaterThan(50);
    const rank = rankScore(test.map((c) => ({ score: scoreOf(m, c.x), y: c.y })));
    expect(rank).toBeGreaterThan(0.9);
    // Quick, foreign sales of a new partner score high; slow, local ones of an old partner low
    const risky = inputsOf(
      facts({ clickMinutes: 3, countryMismatch: true, partnerDays: 2 }),
      SIGNAL_KEYS,
      RULES,
    );
    const calm = inputsOf(facts({ clickMinutes: 3000, partnerDays: 600 }), SIGNAL_KEYS, RULES);
    expect(scoreOf(m, risky)).toBeGreaterThan(80);
    expect(scoreOf(m, calm)).toBeLessThan(20);
  });

  it('is deterministic, stores as JSON and reads back', () => {
    const all = casesOf(madeUp(120, 7));
    const a = train(all);
    const b = train(all);
    expect(a).toEqual(b);
    const back = readModel(JSON.parse(JSON.stringify(a)));
    expect(back).toEqual(a);
    expect(readModel({ inputs: ['x'], means: [], spreads: [1], weights: [1], bias: 0 })).toBeNull();
    expect(readModel(null)).toBeNull();
  });

  it('uses only the signals staff choose; unknown facts count as usual', () => {
    const x = inputsOf(facts({ rules: ['self_referral'] }), ['rules', 'amount'], RULES);
    expect(Object.keys(x).sort()).toEqual(['amount', 'rule:fast_conversion', 'rule:self_referral']);
    expect(x['rule:self_referral']).toBe(1);
    const m = train(casesOf(madeUp(200), ['click_to_sale', 'no_click']));
    expect(m.inputs).toEqual(['click_to_sale', 'no_click']);
    // An unknown time sits at the usual value: neither quick nor slow
    const unknown = scoreOf(m, { click_to_sale: null, no_click: 0 });
    expect(unknown).toBeGreaterThan(20);
    expect(unknown).toBeLessThan(80);
  });

  it('gives its reasons in words, the strongest first', () => {
    const m = train(casesOf(madeUp(300)));
    const f = facts({ clickMinutes: 4, countryMismatch: true, partnerDays: 3 });
    const rs = reasonsFor(m, inputsOf(f, SIGNAL_KEYS, RULES), f, (k) =>
      k === 'fast_conversion' ? 'Fast conversion' : k,
    );
    expect(rs.length).toBeGreaterThan(0);
    expect(rs.length).toBeLessThanOrEqual(3);
    expect(rs.every((r) => r.raises)).toBe(true);
    const line = reasonsLine(rs);
    expect(line).toMatch(/Bought 4 minutes after the click \(raises it\)/);
    expect(line).toMatch(/another country|joined 3 days before/);
    expect(reasonsLine([])).toBe('Nothing stood out');
  });

  it('measures order: 1 perfect, 0.5 chance, null without both kinds', () => {
    expect(
      rankScore([
        { score: 90, y: 1 },
        { score: 10, y: 0 },
      ]),
    ).toBe(1);
    expect(
      rankScore([
        { score: 50, y: 1 },
        { score: 50, y: 0 },
      ]),
    ).toBe(0.5);
    expect(rankScore([{ score: 50, y: 1 }])).toBeNull();
  });

  it('settings: checked, with examples for what is missing; points in proportion', () => {
    const ok = { ...DEFAULT_LEARNED_SETTINGS };
    expect(learnedSettingsProblem(ok)).toBeNull();
    expect(learnedSettingsProblem({ ...ok, maxPoints: 101 })).toMatch(/Points it adds at most/);
    expect(learnedSettingsProblem({ ...ok, minConfirmed: 5 })).toMatch(/from 10/);
    expect(learnedSettingsProblem({ ...ok, signals: [] })).toMatch(/at least one/);
    expect(learnedSettingsProblem({ ...ok, signals: ['astrology'] })).toMatch(/no signal astrology/);
    expect(learnedSettings(null)).toEqual(DEFAULT_LEARNED_SETTINGS);
    expect(learnedSettings({ mode: 'on', maxPoints: 500, signals: ['amount', 'nope'] })).toMatchObject({
      mode: 'on',
      maxPoints: 100,
      signals: ['amount'],
    });
    expect(pointsFor(50, { maxPoints: 20 })).toBe(10);
    expect(pointsFor(100, { maxPoints: 30 })).toBe(30);
    expect(pointsFor(0, { maxPoints: 30 })).toBe(0);
  });

  it('switching on needs enough cases and a better result than the rules alone', () => {
    const s = { minConfirmed: 200, minCleared: 200 };
    expect(cannotSwitchOn({ confirmed: 210, cleared: 230, modelRank: 0.91, rulesRank: 0.8 }, s)).toEqual([]);
    expect(cannotSwitchOn({ confirmed: 150, cleared: 230, modelRank: 0.91, rulesRank: 0.8 }, s)[0]).toMatch(
      /150 confirmed sales; 200 are needed/,
    );
    expect(cannotSwitchOn({ confirmed: 210, cleared: 230, modelRank: 0.8, rulesRank: 0.8 }, s)[0]).toMatch(
      /must do better/,
    );
    expect(cannotSwitchOn({ confirmed: 210, cleared: 230, modelRank: null, rulesRank: 0.8 }, s)[0]).toMatch(
      /not enough held-back/,
    );
    // Staff's minimums are used
    expect(
      cannotSwitchOn(
        { confirmed: 40, cleared: 40, modelRank: 0.9, rulesRank: 0.7 },
        { minConfirmed: 30, minCleared: 30 },
      ),
    ).toEqual([]);
  });
});
