/**
 * Step 5.2 (security review) against the running app: who may call each route. Every route under
 * the signed-in areas is found from the files, so a new route is covered without changing this test.
 *
 * - Nobody signed in gets 401 from every back-office, portal, advertiser and session route.
 * - A partner gets 403 from every back-office and advertiser route; staff from every advertiser route.
 * - A staff member whose role allows only the dashboard gets 403 from every back-office route except
 *   the few every staff member may use (listed below with the reason). The proxy only checks that
 *   the caller is staff: each route checks its own permission, and this proves that it does.
 * - Every route outside those areas is listed in PUBLIC with who may call it; a new public route
 *   fails here until it is reviewed and added (and docs/SECURITY.md says the same).
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

const APP = join(__dirname, '../../src/app');
type Route = { path: string; methods: string[] };

/** Every route.ts under a folder of src/app, with the methods it exports and [params] as "x". */
function routesUnder(dir: string): Route[] {
  const out: Route[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f === 'route.ts') {
        const src = readFileSync(p, 'utf8');
        const methods = [
          ...src.matchAll(/export (?:async function|function|const) (GET|POST|PUT|PATCH|DELETE)\b/g),
        ].map((m) => m[1] as string);
        const path = `/${relative(APP, d).split(sep).join('/')}`
          .replace(/\[\[?\.\.\.[^\]]+\]\]?/g, 'x')
          .replace(/\[[^\]]+\]/g, 'x');
        out.push({ path, methods });
      }
    }
  };
  walk(dir);
  return out;
}

const ADMIN = routesUnder(join(APP, 'api/admin'));
const AFFILIATE = routesUnder(join(APP, 'api/affiliate'));
const ADVERTISER = routesUnder(join(APP, 'api/advertiser'));
const SESSION = [...routesUnder(join(APP, 'api/notifications')), ...routesUnder(join(APP, 'api/brands'))];
// Streams stay open; they check the session before they start (covered by live.test.ts)
const STREAM = /\/(stream|live)$|\/events\/stream$/;

/**
 * What a staff member whose role allows only the dashboard (dashboard.view) gets from the back
 * office other than 403, and why. Every other route and method needs a permission they lack.
 */
const OPEN_TO_DASHBOARD_ROLE: Record<string, string> = {
  '200 GET /api/admin/dashboard': 'needs dashboard.view, which this role has',
  '200 GET /api/admin/lists': 'needs dashboard.view: dialogs offer the list entries to every staff member',
};

/**
 * Every route outside the signed-in areas: who may call it. Reviewed in step 5.2; docs/SECURITY.md
 * has the same list with what each reveals and its limit.
 */
const PUBLIC: Record<string, string> = {
  '/api/auth/x': 'Better Auth: sign-in, two-step, passkeys, password reset (its own limits)',
  '/api/auth/application': 'anyone: what the application form needs (limited per address)',
  '/api/auth/browser-check':
    'anyone: the sign-in page says the browser did not keep a sign-in (6.71; a line in the record, limited per address)',
  '/api/auth/help':
    'anyone: "Having trouble signing in?" to staff (6.71; the same reply for any address, limited per address)',
  '/api/auth/join': 'anyone: who invites the applicant (limited per address)',
  '/api/auth/logout': 'anyone: ends the caller’s own session',
  '/api/auth/me': 'signed in: who the caller is',
  '/api/auth/register': 'anyone: applies to be a partner (limited per address)',
  '/api/docs': 'retired: 410',
  '/api/health': 'anyone: whether the app and database answer',
  '/api/marketplace': 'anyone: the published marketplace',
  '/api/marketplace/x': 'anyone: one published marketplace page',
  '/api/page-view': 'anyone: a page view when website analytics is on (limited per address)',
  '/api/track/conversion': 'retired: 410',
  '/api/unsubscribe': 'holder of a signed link: partner news on or off (limited per address)',
  '/api/v1/x': 'an API key: the public API (its scopes, limited per key)',
  '/api/webhook/conversion': 'retired: 410',
  '/api/webhook/identity/x': 'an identity provider: signed with the webhook secret (limited per address)',
  '/api/webhook/refund': 'retired: 410',
  '/api/webhook/telegram': 'Telegram: with the bot’s secret header (refusals limited per address)',
  '/ck/x': 'anyone: a content-kit banner that may be shown',
  '/cr/x': 'anyone: a creative’s file or a competition’s picture',
  '/partners/picture/x': 'anyone: a picture of the published marketplace',
  '/r/x': 'anyone: forwards an old-style link to the tracker',
};

const GUARDED = /^\/api\/(admin|affiliate|advertiser|notifications|brands|test)(\/|$)/;

const call = (client: TestClient, path: string, method: string) =>
  client.request(path, { method, ...(method === 'GET' || method === 'DELETE' ? {} : { json: {} }) });

/** Calls every route and method; returns the ones that did not answer `want`. */
async function sweep(client: TestClient, routes: Route[], want: number, skip = (_: string) => false) {
  const wrong: string[] = [];
  const jobs = routes
    .filter((r) => !STREAM.test(r.path))
    .flatMap((r) => r.methods.map((m) => `${m} ${r.path}`))
    .filter((k) => !skip(k));
  for (let i = 0; i < jobs.length; i += 8)
    await Promise.all(
      jobs.slice(i, i + 8).map(async (k) => {
        const [method, path] = k.split(' ') as [string, string];
        const r = await call(client, path, method);
        if (r.status !== want) wrong.push(`${r.status} ${k}`);
      }),
    );
  return { count: jobs.length, wrong: wrong.sort() };
}

const run = randomBytes(3).toString('hex');
const ROLE = `t_dash_${run}`;
let partner: TestClient;
let staff: TestClient;
let superAdmin: TestClient;

beforeAll(async () => {
  superAdmin = (await signInStaff()).client;
  const made = await superAdmin.request('/api/admin/team/roles', {
    json: {
      key: ROLE,
      label: `Dashboard only ${run}`,
      permissions: ['dashboard.view'],
      includes: [],
      excludes: [],
    },
  });
  expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
  staff = (await signInStaff(ROLE)).client;
  const p = await createTestUser({ role: 'AFFILIATE' });
  partner = new TestClient();
  expect((await partner.signIn(p.email, p.password)).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await cleanup();
  await prisma.staffRole.deleteMany({ where: { key: ROLE } });
});

describe('who may call each route (step 5.2)', () => {
  it('every route outside the signed-in areas is reviewed and listed', () => {
    const all = routesUnder(APP).map((r) => r.path);
    const outside = all.filter((p) => !GUARDED.test(p)).sort();
    expect(outside).toEqual(Object.keys(PUBLIC).sort());
  });

  it('nobody signed in: 401 from every signed-in route', async () => {
    const r = await sweep(new TestClient(), [...ADMIN, ...AFFILIATE, ...ADVERTISER, ...SESSION], 401);
    expect(r.count).toBeGreaterThan(500);
    expect(r.wrong).toEqual([]);
  }, 600_000);

  it('a partner: 403 from every back-office and advertiser route', async () => {
    const r = await sweep(partner, [...ADMIN, ...ADVERTISER], 403);
    expect(r.count).toBeGreaterThan(400);
    expect(r.wrong).toEqual([]);
  }, 600_000);

  it('staff: 403 from every advertiser route', async () => {
    const r = await sweep(staff, ADVERTISER, 403);
    expect(r.count).toBeGreaterThan(2);
    expect(r.wrong).toEqual([]);
  }, 120_000);

  it('staff whose role allows only the dashboard: 403 everywhere else in the back office', async () => {
    const open = Object.keys(OPEN_TO_DASHBOARD_ROLE).map((k) => k.replace(/^200 /, ''));
    const r = await sweep(staff, ADMIN, 403, (k) => open.includes(k));
    expect(r.count).toBeGreaterThan(400);
    expect(r.wrong).toEqual([]);
    // The routes the role allows answer 200. staff-access.test.ts turns on "Where staff can work
    // from" for a moment, refusing every staff call meanwhile (code STAFF_ADDRESS): wait it out.
    for (const k of open) {
      const [method, path] = k.split(' ') as [string, string];
      let res = await call(staff, path, method);
      for (let i = 0; i < 30 && res.status === 403 && res.body?.code === 'STAFF_ADDRESS'; i++) {
        await new Promise((ok) => setTimeout(ok, 1000));
        res = await call(staff, path, method);
      }
      expect(res.status, k).toBe(200);
    }
  }, 600_000);
});
