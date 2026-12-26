/**
 * The settings of step 4.2 (SPEC SET-1, SET-7): attribution rules, the reports' time zone and the
 * lists staff can edit. Everything changed here is put back at the end.
 */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
const select = {
  attributionModel: true,
  attributionWindowDays: true,
  promoCodeBeatsClick: true,
  duplicateClickMinutes: true,
  referralParam: true,
  oldReferralParams: true,
  timeZone: true,
  lists: true,
} as const;
const brand = () => prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID }, select });
let saved: Awaited<ReturnType<typeof brand>>;

const put = (who: Staff, path: string, json: unknown) => who.client.request(path, { method: 'PUT', json });
const rules = (json: unknown, who = admin) => put(who, '/api/admin/program-rules', json);
const lists = (json: unknown, who = admin) => put(who, '/api/admin/lists', json);

beforeAll(async () => {
  saved = await brand();
  admin = await signInStaff('super_admin');
  analyst = await signInStaff('analyst');
});
afterAll(async () => {
  const { lists: before, ...rest } = saved;
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { ...rest, lists: before ?? {} },
  });
  await refreshDailyStats(prisma);
  await cleanup();
});

describe('attribution rules', () => {
  it('are changed by staff who manage settings only, and put in the audit log', async () => {
    expect((await new TestClient().request('/api/admin/program-rules')).status).toBe(401);
    expect((await rules({ attributionWindowDays: 30 }, analyst)).status).toBe(403);
    const r = await rules({
      attributionModel: 'FIRST_CLICK',
      attributionWindowDays: 45,
      promoCodeBeatsClick: !saved.promoCodeBeatsClick,
      duplicateClickMinutes: 10,
    });
    expect(r.status).toBe(200);
    expect(r.body.rules).toMatchObject({
      attributionModel: 'FIRST_CLICK',
      attributionWindowDays: 45,
      duplicateClickMinutes: 10,
    });
    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'program_rules.update', actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(entry.payload)).toContain('"attributionWindowDays":45');
    // Saving the same again writes no second entry
    await rules({ attributionWindowDays: 45 });
    expect(
      await prisma.auditLog.count({ where: { action: 'program_rules.update', actorId: admin.user.id } }),
    ).toBe(1);
  });

  it('refuses values out of range, unknown fields and names already in use', async () => {
    for (const bad of [
      { attributionWindowDays: 0 },
      { attributionWindowDays: 366 },
      { duplicateClickMinutes: 2_000 },
      { attributionModel: 'LINEAR' },
      { referralParam: 'utm_source' },
      { referralParam: 'R F' },
      { timeZone: 'Mars/Base' },
      { landingUrl: 'https://elsewhere.test' },
    ]) {
      const r = await rules(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.error).toBeTruthy();
    }
  });

  it('keeps old link parameters working when the name changes', async () => {
    await prisma.brand.update({
      where: { id: DEFAULT_BRAND_ID },
      data: { referralParam: 'fbp_ref', oldReferralParams: [] },
    });
    expect((await rules({ referralParam: 'Partner' })).body.rules).toMatchObject({
      referralParam: 'partner',
      // fbp_ref is always read, so it is not listed
      oldReferralParams: [],
    });
    expect((await rules({ referralParam: 'via' })).body.rules.oldReferralParams).toEqual(['partner']);
    expect((await rules({ referralParam: 'partner' })).body.rules.oldReferralParams).toEqual(['via']);
  });
});

describe('the reports’ time zone', () => {
  it('builds the totals again and then shows its days everywhere', async () => {
    const r = await rules({ timeZone: 'America/New_York' });
    expect(r.status).toBe(200);
    expect(r.body.rules.timeZone).toBe('America/New_York');
    await expect
      .poll(async () => (await admin.client.request('/api/admin/program-rules')).body.rebuilding, {
        timeout: 60_000,
        interval: 500,
      })
      .toBe(false);
    const d = await admin.client.request('/api/admin/dashboard?period=7d');
    expect(d.body.period.timeZone).toBe('America/New_York');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    expect(d.body.period.to.slice(0, 10)).toBe(
      new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10),
    );
    const back = await rules({ timeZone: saved.timeZone });
    expect(back.status).toBe(200);
    await refreshDailyStats(prisma);
    expect((await admin.client.request('/api/admin/program-rules')).body.rebuilding).toBe(false);
  }, 120_000);
});

describe('lists', () => {
  const list = async (key: string, who = admin) =>
    (await who.client.request('/api/admin/lists')).body.lists.find((l: { key: string }) => l.key === key);

  it('are read by every staff member, changed by few, and can go back to the built-in entries', async () => {
    const before = await list('rejectionReasons', analyst);
    expect(before.entries.length).toBeGreaterThan(0);
    const body = { key: 'rejectionReasons', entries: ['  Test   reason ', 'Test reason', 'Other'] };
    expect((await lists(body, analyst)).status).toBe(403);
    expect((await lists(body)).status).toBe(200);
    expect(await list('rejectionReasons', analyst)).toMatchObject({
      entries: ['Test reason', 'Other'],
      builtIn: false,
    });
    expect((await lists({ key: 'rejectionReasons', entries: null })).status).toBe(200);
    expect((await list('rejectionReasons')).builtIn).toBe(true);
  });

  it('gives the traffic sources to the sign-up form', async () => {
    const entries = ['Podcasts', 'Trading floor'];
    expect((await lists({ key: 'trafficSources', entries })).status).toBe(200);
    const text = JSON.stringify((await new TestClient().request('/api/auth/application')).body);
    for (const e of entries) expect(text).toContain(e);
  });

  it('refuses unknown lists, empty ones where an entry is needed, and bad tags', async () => {
    expect((await lists({ key: 'nope', entries: ['a'] })).status).toBe(400);
    expect((await lists({ key: 'trafficSources', entries: [] })).status).toBe(400);
    expect((await lists({ key: 'partnerTags', entries: ['good', '<b>'] })).status).toBe(400);
    expect((await lists({ key: 'trafficSources', entries: ['x'.repeat(300)] })).status).toBe(400);
  });
});
