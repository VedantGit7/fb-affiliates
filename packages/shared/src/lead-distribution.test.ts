import { describe, expect, it } from 'vitest';
import {
  anyRouteFor,
  distributionText,
  planRoute,
  type RouteFacts,
  type RouteRule,
  routesProblem,
} from './lead-distribution';
import { DEFAULT_SCHEDULE } from './leads';

const NOW = new Date('2026-12-16T10:00:00Z'); // a Wednesday
const DAY_END = new Date('2026-12-17T00:00:00Z');
const MONTH_END = new Date('2027-01-01T00:00:00Z');

let n = 0;
function route(over: Partial<RouteRule> = {}, facts: Partial<Omit<RouteFacts, 'rule'>> = {}): RouteFacts {
  n++;
  return {
    rule: {
      id: over.id ?? `r${n}`,
      targetOfferId: over.targetOfferId ?? `o${n}`,
      priority: 1,
      weight: 1,
      countries: [],
      schedule: null,
      dailyCap: null,
      monthlyCap: null,
      active: true,
      position: n,
      ...over,
    },
    targetReady: true,
    targetSchedule: DEFAULT_SCHEDULE,
    chosenToday: 0,
    heldToday: 0,
    heldMonth: 0,
    ...facts,
  };
}
const plan = (routes: RouteFacts[], country: string | null = 'ES', tried: string[] = [], now = NOW) =>
  planRoute({ routes, country, now, tried: new Set(tried), dayEndsAt: DAY_END, monthEndsAt: MONTH_END });
const why = (p: ReturnType<typeof plan>) => Object.fromEntries(p.verdicts.map((v) => [v.routeId, v.verdict]));

describe('planRoute (LEAD-3)', () => {
  it('takes the first priority that may take the lead', () => {
    const p = plan([route({ id: 'b', priority: 2 }), route({ id: 'a', priority: 1 })]);
    expect(p.chosen?.routeId).toBe('a');
    expect(why(p)).toEqual({ a: 'chosen', b: 'lower_priority' });
  });

  it('skips a rule by country, by being off, by its offer, and by having tried it', () => {
    const p = plan(
      [
        route({ id: 'de', countries: ['DE'] }),
        route({ id: 'off', active: false }),
        route({ id: 'gone' }, { targetReady: false }),
        route({ id: 'tried' }),
        route({ id: 'es', countries: ['ES', 'PT'], priority: 3 }),
      ],
      'es',
      ['tried'],
    );
    expect(p.chosen?.routeId).toBe('es');
    expect(why(p)).toMatchObject({ de: 'country', off: 'paused', gone: 'target_closed', tried: 'tried' });
  });

  it('a lead without a country only goes to rules for every country', () => {
    const p = plan([route({ id: 'es', countries: ['ES'] }), route({ id: 'any', priority: 2 })], null);
    expect(p.chosen?.routeId).toBe('any');
  });

  it('keeps to the caps, and says when they open again', () => {
    const p = plan([
      route({ id: 'day', dailyCap: 5 }, { heldToday: 5, heldMonth: 5 }),
      route({ id: 'month', monthlyCap: 10, dailyCap: 100 }, { heldMonth: 10 }),
    ]);
    expect(p.chosen).toBeNull();
    expect(p.verdicts).toEqual([
      expect.objectContaining({ routeId: 'day', verdict: 'cap_day', opensAt: DAY_END }),
      expect.objectContaining({ routeId: 'month', verdict: 'cap_month', opensAt: MONTH_END }),
    ]);
    expect(p.nextOpening).toEqual(DAY_END);
    // A cap of 0 takes nothing; one below the cap takes it
    expect(plan([route({ id: 'z', dailyCap: 0 })]).chosen).toBeNull();
    expect(plan([route({ id: 'y', dailyCap: 6 }, { heldToday: 5 })]).chosen?.routeId).toBe('y');
  });

  it('keeps to its own hours, else the offer’s, and says when it opens', () => {
    const office = {
      mode: 'custom' as const,
      timeZone: 'UTC',
      windows: [{ days: [3], from: '12:00', to: '14:00' }],
    };
    const p = plan([
      route({ id: 'own', schedule: office }),
      route({ id: 'offer' }, { targetSchedule: office }),
    ]);
    expect(p.chosen).toBeNull();
    expect(p.verdicts.map((v) => [v.verdict, v.opensAt?.toISOString()])).toEqual([
      ['closed', '2026-12-16T12:00:00.000Z'],
      ['closed', '2026-12-16T12:00:00.000Z'],
    ]);
    // Its own hours win over the offer's
    const always = route({ id: 'always', schedule: { ...DEFAULT_SCHEDULE } }, { targetSchedule: office });
    expect(plan([always]).chosen?.routeId).toBe('always');
    // Inside the hours
    expect(
      plan([route({ id: 'w', schedule: office })], 'ES', [], new Date('2026-12-16T12:30:00Z')).chosen
        ?.routeId,
    ).toBe('w');
  });

  it('shares one priority by weight, by the leads each was chosen for today', () => {
    const facts = [route({ id: 'a', weight: 3 }), route({ id: 'b', weight: 1 })];
    const got: string[] = [];
    for (let i = 0; i < 8; i++) {
      const p = plan(facts);
      const id = p.chosen?.routeId as string;
      got.push(id);
      const f = facts.find((x) => x.rule.id === id) as RouteFacts;
      f.chosenToday++;
      expect(why(p)[id === 'a' ? 'b' : 'a']).toBe('waits_turn');
    }
    expect(got.filter((x) => x === 'a')).toHaveLength(6);
    expect(got.filter((x) => x === 'b')).toHaveLength(2);
    // The same facts give the same answer (the simulator and the worker agree)
    expect(plan(facts).chosen).toEqual(plan(facts).chosen);
  });

  it('equal shares go to the first listed', () => {
    expect(plan([route({ id: 'x', position: 2 }), route({ id: 'w', position: 1 })]).chosen?.routeId).toBe(
      'w',
    );
  });

  it('nobody: no opening when only country, offers or tries stop it', () => {
    const p = plan([route({ id: 'de', countries: ['DE'] }), route({ id: 't' })], 'ES', ['t']);
    expect(p).toMatchObject({ chosen: null, nextOpening: null });
  });

  it('knows whether any rule takes a country at all', () => {
    const r = [route({ countries: ['DE'] }), route({ countries: ['FR'], active: false })];
    expect(anyRouteFor(r, 'DE')).toBe(true);
    expect(anyRouteFor(r, 'FR')).toBe(false);
    expect(anyRouteFor([...r, route()], 'FR')).toBe(true);
    expect(anyRouteFor([route({}, { targetReady: false })], 'FR')).toBe(false);
  });
});

describe('settings', () => {
  it('checks the rules', () => {
    const ok = {
      targetOfferId: 'o',
      priority: 1,
      weight: 1,
      countries: ['ES'],
      schedule: null,
      dailyCap: null,
      monthlyCap: 10,
      active: true,
    };
    expect(routesProblem([ok])).toBeNull();
    expect(routesProblem([{ ...ok, targetOfferId: '' }])).toMatch(/offer/);
    expect(routesProblem([{ ...ok, priority: 0 }])).toMatch(/priority/);
    expect(routesProblem([{ ...ok, weight: 0 }])).toMatch(/weight/);
    expect(routesProblem([{ ...ok, countries: ['XX'] }])).toMatch(/country/);
    expect(routesProblem([{ ...ok, dailyCap: -1 }])).toMatch(/cap/);
    expect(routesProblem([{ ...ok, schedule: { mode: 'custom', timeZone: 'UTC', windows: [] } }])).toMatch(
      /Rule 1/,
    );
  });

  it('reads the brand’s texts in the lead’s language', () => {
    const t = { nobody: { en: 'Nobody wanted it', es: 'Nadie lo quiso' } };
    expect(distributionText(t, 'nobody', 'es-ES')).toBe('Nadie lo quiso');
    expect(distributionText(t, 'nobody', 'de')).toBe('Nobody wanted it');
    expect(distributionText(t, 'no_route', 'es')).toBe('No advertiser takes leads from this country');
  });
});
