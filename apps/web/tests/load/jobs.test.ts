/**
 * Times the worker's heavy jobs on a full database (step 5.3, RUNBOOK part 3). Not part of the
 * normal runs; with the worker stopped (so the two do not do the same work at once), against an
 * app whose database was filled by scripts/load/fill.sql:
 *
 *   LOAD_OUT=jobs.json npx vitest run --project load tests/load/jobs.test.ts
 *
 * - daily totals: an ordinary refresh and the nightly last 35 days; with LOAD_FULL_REBUILD=1 also
 *   the first build of every day (what a new installation, or a change of the report time zone,
 *   costs: about an hour on a year of 20 million clicks);
 * - standings: a competition every partner takes part in, over the last 90 days;
 * - the payment run: one payment per partner for everything ready (a year of it, the first time).
 * The test leaves the competition and the payment run in place (it is a test database).
 */
import { writeFileSync } from 'node:fs';
import { closeCycle, refreshStandings } from '@fb/engine';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, prisma } from '../helpers/db';
import { signInStaff, type TestClient } from '../helpers/http';

const times: Record<string, unknown> = {};
async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  const out = await fn();
  times[name] = { seconds: +((performance.now() - t0) / 1000).toFixed(1), result: out };
  console.log(`${name}: ${(times[name] as { seconds: number }).seconds} s`, JSON.stringify(out));
  return out;
}

let staff: TestClient;
beforeAll(async () => {
  staff = (await signInStaff('super_admin')).client;
});
afterAll(async () => {
  if (process.env.LOAD_OUT) writeFileSync(process.env.LOAD_OUT, JSON.stringify(times, null, 1));
  await cleanup();
});

describe('the heavy jobs on a full database', () => {
  // About an hour on a year of 20 million clicks: only when asked
  it.runIf(process.env.LOAD_FULL_REBUILD)(
    'builds every day of daily totals',
    async () => {
      const all = await timed('daily totals: every day', () => refreshDailyStats(prisma, { all: true }));
      expect(all).toBeTruthy();
    },
    3 * 3_600_000,
  );

  it('refreshes the daily totals: the ordinary refresh, then the nightly last 35 days', async () => {
    await timed('daily totals: ordinary refresh', () => refreshDailyStats(prisma));
    const nightly = await timed('daily totals: nightly last 35 days', () =>
      refreshDailyStats(prisma, { recentDays: 35 }),
    );
    expect(nightly).toBeTruthy();
  }, 3_600_000);

  it('works out standings for a competition every partner takes part in', async () => {
    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    const made = await staff.request('/api/admin/competitions', { json: {} });
    expect(made.status).toBe(201);
    const c = made.body.competition;
    const doc = {
      ...Object.fromEntries(
        ['names', 'description', 'descriptions', 'terms', 'termsTexts', 'partnerGroupIds', 'countries']
          .concat(['showNames', 'showPoints', 'placesShown', 'notify', 'repeat', 'repeatPublish'])
          .concat(['repeatAheadDays', 'repeatUntil'])
          .map((k) => [k, c[k]]),
      ),
      name: `Load cup ${Date.now()}`,
      startDay: day(-90),
      endDay: day(5),
      timeZone: 'UTC',
      join: 'AUTO',
      affiliates: [],
      excluded: [],
      rules: { ...c.rules, score: [{ kpi: 'purchases', points: '1', per: 1 }] },
    };
    const put = await staff.request(`/api/admin/competitions/${c.id}`, { method: 'PUT', json: doc });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const pub = await staff.request(`/api/admin/competitions/${c.id}/actions`, {
      json: { action: 'publish' },
    });
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    await timed('standings: first (takes everybody in)', () => refreshStandings(prisma, c.id));
    await timed('standings: again, nothing new', () => refreshStandings(prisma, c.id));
    const entries = await prisma.competitionEntry.count({ where: { competitionId: c.id } });
    times['standings: entries'] = entries;
    expect(entries).toBeGreaterThan(1000);
  }, 3_600_000);

  it('makes the monthly payment run', async () => {
    const r = await timed('payment run: every partner, everything ready', () =>
      closeCycle(prisma, {
        brandId: 'fb',
        frequency: 'MONTHLY',
        label: `Load ${Date.now()}`,
        cutoff: new Date(),
      }),
    );
    expect(r.payments).toBeGreaterThan(1000);
  }, 3_600_000);
});
