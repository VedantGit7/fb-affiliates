/**
 * Times every staff and partner GET route on a full database (step 5.3, RUNBOOK part 3).
 *
 * Not part of the normal runs. Against an app whose database was filled by
 * scripts/load/fill.sql (the seeded partner, SEED_AFFILIATE_EMAIL, is the biggest one):
 *
 *   LOAD_OUT=pages.json LOAD_ROUNDS=3 npx vitest run --project load
 *
 * Each route is called LOAD_ROUNDS times one after another (one user, no other traffic unless a
 * drive.mjs run is going), plus the extra addresses below that ask for a whole year. Routes with
 * an id in their path are left out (they read one row). The result lists every route with its
 * status and its slowest and middle time; the test fails if any answers 5xx.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

const APP = join(__dirname, '../../src/app');
const ROUNDS = Number(process.env.LOAD_ROUNDS ?? 3);
/** Only the addresses matching this pattern (to look again at the slow ones) */
const ONLY = process.env.LOAD_ONLY ? new RegExp(process.env.LOAD_ONLY) : null;

function getRoutes(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (
        f === 'route.ts' &&
        /export (async function|function|const) GET\b/.test(readFileSync(p, 'utf8'))
      ) {
        const path = `/${relative(APP, d).split(sep).join('/')}`;
        if (!path.includes('[') && !/\/(stream|live|export|download)$/.test(path)) out.push(path);
      }
    }
  };
  walk(dir);
  return out.sort();
}

const YEAR = (() => {
  const to = new Date();
  const from = new Date(to.getTime() - 365 * 86_400_000);
  return `from=${from.toISOString().slice(0, 10)}&to=${to.toISOString().slice(0, 10)}`;
})();
/** A year at once, where staff and partners can ask for it */
const EXTRA_STAFF = [
  `/api/admin/reports?${YEAR}`,
  `/api/admin/reports?${YEAR}&groupBy=affiliate`,
  `/api/admin/reports?${YEAR}&groupBy=day`,
  '/api/admin/dashboard?period=12m',
];
const EXTRA_PARTNER = [
  `/api/affiliate/reports?${YEAR}`,
  `/api/affiliate/reports?${YEAR}&groupBy=day`,
  '/api/affiliate/dashboard?period=12m',
];

type Timing = { who: string; path: string; status: number; p50: number; max: number };
const timings: Timing[] = [];

async function time(who: string, client: TestClient, path: string) {
  if (ONLY && !ONLY.test(path)) return;
  const ms: number[] = [];
  let status = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const t0 = performance.now();
    const r = await client.request(path);
    ms.push(performance.now() - t0);
    status = r.status;
  }
  ms.sort((a, b) => a - b);
  timings.push({
    who,
    path,
    status,
    p50: Math.round(ms[Math.floor(ms.length / 2)] ?? 0),
    max: Math.round(ms.at(-1) ?? 0),
  });
}

let staff: TestClient;
let partner: TestClient;

beforeAll(async () => {
  staff = (await signInStaff('super_admin')).client;
  partner = new TestClient();
  const email = process.env.SEED_AFFILIATE_EMAIL;
  const password = process.env.SEED_AFFILIATE_PASSWORD;
  if (!email || !password) throw new Error('SEED_AFFILIATE_EMAIL and SEED_AFFILIATE_PASSWORD must be set');
  expect((await partner.signIn(email, password)).status).toBe(200);
});

afterAll(async () => {
  timings.sort((a, b) => b.max - a.max);
  if (process.env.LOAD_OUT) writeFileSync(process.env.LOAD_OUT, JSON.stringify(timings, null, 1));
  console.log(
    timings
      .slice(0, 40)
      .map(
        (t) =>
          `${String(t.max).padStart(6)} ms max ${String(t.p50).padStart(6)} ms mid  ${t.status} ${t.who} ${t.path}`,
      )
      .join('\n'),
  );
  await cleanup();
});

describe('every GET route on a full database', () => {
  it('staff', async () => {
    for (const p of [...getRoutes(join(APP, 'api/admin')), ...EXTRA_STAFF]) await time('staff', staff, p);
    expect(timings.filter((t) => t.who === 'staff' && t.status >= 500)).toEqual([]);
  }, 3_600_000);

  it('the biggest partner', async () => {
    for (const p of [...getRoutes(join(APP, 'api/affiliate')), ...EXTRA_PARTNER])
      await time('partner', partner, p);
    expect(timings.filter((t) => t.who === 'partner' && t.status >= 500)).toEqual([]);
  }, 3_600_000);
});
