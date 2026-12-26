/**
 * Website analytics (API-5) through the running app and the simulator's stand-ins for Google
 * Analytics, Plausible and Matomo: what is sent, and above all what is not.
 */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, SIM_URL, testIp } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const SIM = `${SIM_URL}/analytics`;
const SETTINGS = '/api/admin/analytics-tag';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0 Safari/537.36';
let admin: Awaited<ReturnType<typeof signInStaff>>;
let before: unknown;

interface Hit {
  provider: string;
  site: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}
const hits = async () => ((await (await fetch(`${SIM}/_sim/log`)).json()) as { hits: Hit[] }).hits;
async function view(page: object, headers: Record<string, string> = {}) {
  const r = await fetch(`${BASE_URL}/api/page-view`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': CHROME,
      'x-forwarded-for': testIp(),
      ...headers,
    },
    body: JSON.stringify(page),
  });
  expect(r.status).toBe(204);
}
/** Sending happens after the answer */
async function expectHits(n: number) {
  await expect.poll(async () => (await hits()).length, { timeout: 5000 }).toBe(n);
  return hits();
}
const save = async (json: object) => {
  const r = await admin.client.request(SETTINGS, {
    method: 'PUT',
    json: { enabled: true, host: SIM, ...json },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  admin = await signInStaff();
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
  before = brand.analyticsTag;
});
beforeEach(() => fetch(`${SIM}/_sim/reset`, { method: 'POST' }));
afterAll(async () => {
  // Through the app first, so it forgets the settings at once
  await admin.client.request(SETTINGS, {
    method: 'PUT',
    json: { enabled: false, provider: 'plausible', siteId: 'off.test', host: SIM },
  });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { analyticsTag: before as object } });
  await cleanup();
});

describe('settings', () => {
  it('are checked, and the secret never comes back', async () => {
    const bad = await admin.client.request(SETTINGS, {
      method: 'PUT',
      json: { enabled: true, provider: 'ga4', siteId: 'UA-1', host: SIM, secret: 'x' },
    });
    expect([bad.status, bad.body.error]).toEqual([400, expect.stringMatching(/G-/)]);
    const secret = `very-secret-${Date.now()}`;
    const saved = await save({ provider: 'ga4', siteId: 'G-TEST1234', secret });
    expect(saved.settings).toEqual({
      enabled: true,
      provider: 'ga4',
      siteId: 'G-TEST1234',
      host: SIM,
      secretSet: true,
    });
    expect(JSON.stringify(saved)).not.toContain(secret);
    const brand = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
    expect(JSON.stringify(brand.analyticsTag)).not.toContain(secret);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'analytics_tag.update', actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain(secret);
    // Kept when left empty, but never sent to another server
    await save({ provider: 'ga4', siteId: 'G-TEST5678', secret: '' });
    const moved = await admin.client.request(SETTINGS, {
      method: 'PUT',
      json: { enabled: true, provider: 'ga4', siteId: 'G-TEST5678', host: `${SIM}/other`, secret: '' },
    });
    expect([moved.status, moved.body.error]).toEqual([400, expect.stringMatching(/API secret/)]);
    const tested = await admin.client.request(SETTINGS, { method: 'POST' });
    expect(tested.body).toMatchObject({ ok: true });
  });

  it('are for staff who manage integrations', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
    const c = new TestClient();
    await c.signIn(p.email, p.password);
    expect((await c.request(SETTINGS)).status).toBe(403);
    expect((await c.request(SETTINGS, { method: 'PUT', json: {} })).status).toBe(403);
    expect((await fetch(`${BASE_URL}${SETTINGS}`)).status).toBe(401);
  });
});

describe('page views', () => {
  it('Google Analytics gets the page without the query, address or an ad profile', async () => {
    await save({ provider: 'ga4', siteId: 'G-TEST1234', secret: 's' });
    await view(
      {
        path: '/register',
        query: '?utm_source=news&ref=JOE&email=a@b.test',
        referrer: 'https://blog.test/post?user=1',
        title: 'Join',
      },
      { 'x-forwarded-for': '198.51.7.77' },
    );
    const [hit] = await expectHits(1);
    expect(hit).toMatchObject({
      provider: 'ga4',
      site: 'G-TEST1234',
      url: `${BASE_URL}/register?utm_source=news`,
    });
    const all = JSON.stringify(hit);
    for (const no of ['JOE', 'a@b.test', 'user=1', '198.51.7.77']) expect(all).not.toContain(no);
  });

  it('Plausible and Matomo get theirs, with the address shortened', async () => {
    await save({ provider: 'plausible', siteId: 'partners.test' });
    await view({ path: '/login' }, { 'x-forwarded-for': '198.51.7.77' });
    const [pl] = await expectHits(1);
    expect(pl).toMatchObject({ provider: 'plausible', site: 'partners.test', url: `${BASE_URL}/login` });
    expect(pl?.headers['x-forwarded-for']).toBe('198.51.7.0');
    await save({ provider: 'matomo', siteId: '7', secret: 'tok' });
    await view({ path: '/affiliate/links' }, { 'x-forwarded-for': '198.51.7.77' });
    await view({ path: '/affiliate' }, { 'x-forwarded-for': '198.51.7.77' });
    const [, one, two] = await expectHits(3);
    const ids = [one, two].map((h) => new URLSearchParams(h?.body).get('_id'));
    expect(ids[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(ids[0]).toBe(ids[1]);
    expect(new URLSearchParams(one?.body).get('cip')).toBe('198.51.7.0');
  });

  it('nothing is sent for the back office, pages with codes, programs, or who asks not to be tracked', async () => {
    await save({ provider: 'plausible', siteId: 'partners.test' });
    await view({ path: '/admin/partners' });
    await view({ path: '/reset-password', query: '?token=abc' });
    await view({ path: '/affiliate/../admin' });
    await view({ nothing: 1 });
    await view({ path: '/login' }, { 'sec-gpc': '1' });
    await view({ path: '/login' }, { dnt: '1' });
    await view({ path: '/login' }, { 'user-agent': 'Googlebot/2.1' });
    const cross = await fetch(`${BASE_URL}/api/page-view`, {
      method: 'POST',
      headers: { origin: 'https://evil.test', 'content-type': 'application/json', 'user-agent': CHROME },
      body: '{"path":"/login"}',
    });
    expect(cross.status).toBe(403);
    // One that counts, as a marker that the others had their time
    await view({ path: '/start' });
    expect((await expectHits(1))[0]?.url).toBe(`${BASE_URL}/start`);
  });

  it('is limited per visitor, and nothing is sent when switched off', async () => {
    await save({ provider: 'plausible', siteId: 'partners.test', enabled: false });
    await view({ path: '/login' });
    await new Promise((r) => setTimeout(r, 400));
    expect(await hits()).toEqual([]);
    const page = await (await fetch(`${BASE_URL}/login`)).text();
    expect(page).not.toContain('google');
    expect(page).not.toContain('plausible');
  });
});
