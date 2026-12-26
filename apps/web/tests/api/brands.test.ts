/**
 * Brands and business units (step 4.9, ROL-4) against the running app.
 *
 * Done when: a second brand full of marked data, and every back-office and portal route asked
 * from inside the first brand (with the second brand's IDs too) shows nothing of it. Also: the
 * database guard (stamping, cross-brand writes refused), a partner joining a second brand with
 * their own code, approval and balance, the brand switch, brands and units edited on their
 * screen's API and seen where they are used, and staff limited to units.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { brandScoped, CrossBrandError, createPrismaClient } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

const tag = randomBytes(3).toString('hex');
const B2 = `t2-${tag}`;
// Written into every row of the second brand; must never show in the first
const MARK = `ZQB2${tag.toUpperCase()}`;
// A number only the second brand's totals have
const NUMBER = 4242421;

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
const ids: Record<string, string> = {};
let partnerA: Awaited<ReturnType<typeof createTestUser>> & { client: TestClient };
let partnerB: Awaited<ReturnType<typeof createTestUser>> & { client: TestClient };

beforeAll(async () => {
  admin = await signInStaff('super_admin');
  // Made on the brands screen's API, as staff would (the app then knows it at once)
  const made = await admin.client.request('/api/admin/brands', {
    json: { id: B2, name: `Second brand ${tag}`, baseCurrency: 'EUR' },
  });
  expect(made.status).toBe(200);
  const open = await admin.client.request(`/api/admin/brands/${B2}`, {
    method: 'PATCH',
    json: { joinFromOtherBrands: 'apply' },
  });
  expect(open.status).toBe(200);
  const a = await createTestUser({ role: 'AFFILIATE', prefix: 'brand-a' });
  partnerA = { ...a, client: new TestClient() };
  expect((await partnerA.client.signIn(a.email, a.password)).status).toBe(200);

  // Partner B: a partner of the second brand only
  const b = await createTestUser({ role: 'AFFILIATE', prefix: 'brand-b' });
  await prisma.user.update({ where: { id: b.user.id }, data: { name: `Bee ${MARK}` } });
  const bAff = await prisma.affiliate.update({
    where: { id: b.affiliate!.id },
    data: { brandId: B2, referralCode: `${MARK}-B`, companyName: `${MARK} Ltd` },
  });
  partnerB = { ...b, affiliate: bAff, client: new TestClient() };
  ids.affiliate = bAff.id;

  const unit = await prisma.businessUnit.create({ data: { brandId: B2, name: `Unit ${MARK}` } });
  ids.unit = unit.id;
  await prisma.affiliate.update({ where: { id: bAff.id }, data: { businessUnitId: unit.id } });
  ids.trader = (
    await prisma.trader.create({
      data: {
        brandId: B2,
        platform: 'match_trader',
        externalId: `${MARK}-T`,
        emailDomain: `${MARK.toLowerCase()}.example.test`,
        affiliateId: bAff.id,
      },
    })
  ).id;
  ids.click = (await prisma.click.create({ data: { brandId: B2, affiliateId: bAff.id } })).id;
  ids.campaign = (
    await prisma.campaign.create({ data: { affiliateId: bAff.id, key: tag, name: `Campaign ${MARK}` } })
  ).id;
  ids.plan = (
    await prisma.commissionPlan.create({
      data: { brandId: B2, name: `Plan ${MARK}`, type: 'CPA', cpaCents: 100 },
    })
  ).id;
  ids.group = (await prisma.partnerGroup.create({ data: { brandId: B2, name: `Group ${MARK}` } })).id;
  ids.creative = (
    await prisma.creative.create({ data: { brandId: B2, name: `Creative ${MARK}`, kind: 'BANNER' } })
  ).id;
  ids.landing = (
    await prisma.landingPage.create({
      data: { brandId: B2, name: `Landing ${MARK}`, url: `https://example.test/${MARK}` },
    })
  ).id;
  ids.coupon = (
    await prisma.coupon.create({
      data: { brandId: B2, code: MARK, discountValue: 10, createdBy: admin.user.id, affiliateId: bAff.id },
    })
  ).id;
  ids.note = (await prisma.partnerNote.create({ data: { affiliateId: bAff.id, body: `Note ${MARK}` } })).id;
  ids.task = (await prisma.partnerTask.create({ data: { affiliateId: bAff.id, title: `Task ${MARK}` } })).id;
  ids.commission = (
    await prisma.commission.create({
      data: { brandId: B2, affiliateId: bAff.id, traderId: ids.trader, amountCents: NUMBER, rate: 0.1 },
    })
  ).id;
  ids.email = (
    await prisma.emailMessage.create({
      data: {
        brandId: B2,
        kind: 'partner_approved',
        toEmail: b.email,
        subject: `Mail ${MARK}`,
        affiliateId: bAff.id,
      },
    })
  ).id;
  ids.webhook = (
    await prisma.webhookEndpoint.create({
      data: { brandId: B2, name: `Hook ${MARK}`, url: 'https://example.test/hook', secretEnc: 'x' },
    })
  ).id;
  await prisma.auditLog.create({
    data: { brandId: B2, action: `brand2.${MARK}`, objectType: 'affiliate', objectId: bAff.id },
  });
  // Report totals (raw SQL reads these)
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  await prisma.dailyStat.create({
    data: { day, brandId: B2, affiliateId: bAff.id, clicks: NUMBER, signups: NUMBER, revenueCents: NUMBER },
  });
}, 60_000);

afterAll(async () => {
  const where = { brandId: B2 };
  await prisma.dailyStat.deleteMany({ where });
  // The audit log is append-only (SEC-5): its rows of the test brand stay, without a link to it
  await prisma.notification.deleteMany({ where });
  await prisma.webhookEndpoint.deleteMany({ where });
  await prisma.emailMessage.deleteMany({ where });
  await prisma.coupon.deleteMany({ where });
  await prisma.landingPage.deleteMany({ where });
  await prisma.creative.deleteMany({ where });
  await cleanup();
  await prisma.trader.deleteMany({ where });
  await prisma.commissionPlan.deleteMany({ where });
  await prisma.partnerGroup.deleteMany({ where });
  await prisma.affiliate.deleteMany({ where });
  await prisma.businessUnit.deleteMany({ where: { brandId: B2, parentId: { not: null } } });
  await prisma.businessUnit.deleteMany({ where });
  // The worker's integrity check may have looked at the brand while the test ran
  await prisma.integrityCheck.deleteMany({ where });
  await prisma.brand.delete({ where: { id: B2 } }).catch((e) => console.warn('brand left behind', e));
}, 60_000);

// ─── Every route, from inside the first brand ─────────────────────────────

const apiDir = join(__dirname, '../../src/app/api');
function routes(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routes(p));
    else if (
      name === 'route.ts' &&
      /export (async )?function GET|export const GET/.test(readFileSync(p, 'utf8'))
    )
      out.push(`/api/${relative(apiDir, dirname(p)).replaceAll('\\', '/')}`);
  }
  return out;
}
const dirname = (p: string) => p.replace(/[\\/][^\\/]+$/, '');
// Streams stay open (live updates); downloads of files are covered by their lists
const SKIP = /\/stream$|\/live$|\/events\/stream/;
/**
 * Screens about the installation itself list every brand by name (the brands screen) and staff
 * with the brands and units they are limited to (the team screen). They may name the other brand,
 * but must show none of its data.
 */
const INSTALLATION_ROUTES = new Set(['/api/admin/brands', '/api/admin/brands/switch', '/api/admin/team']);
const dataMarks = () => [
  `${MARK}-B`,
  `${MARK}-T`,
  `${MARK} Ltd`,
  `Note ${MARK}`,
  `Campaign ${MARK}`,
  String(NUMBER),
];

/** Every way to fill the route's [params] with the second brand's IDs. */
function filled(route: string): string[] {
  if (!/\[/.test(route)) return [route];
  return [...new Set(Object.values(ids))].map((id) => route.replace(/\[[^\]]+\]/g, encodeURIComponent(id)));
}

async function sweep(client: TestClient, prefix: string) {
  const list = routes(join(apiDir, prefix)).filter((r) => !SKIP.test(r));
  const urls = list.flatMap(filled);
  const leaks: string[] = [];
  const errors: string[] = [];
  for (let i = 0; i < urls.length; i += 8) {
    await Promise.all(
      urls.slice(i, i + 8).map(async (u) => {
        const r = await client.request(u);
        const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
        const marks = INSTALLATION_ROUTES.has(u) ? dataMarks() : [MARK, String(NUMBER)];
        if (marks.some((m) => text.includes(m))) leaks.push(`${r.status} ${u}`);
        if (r.status >= 500) errors.push(`${r.status} ${u}`);
      }),
    );
  }
  return { routes: list.length, urls: urls.length, leaks, errors };
}

describe('nothing of one brand from inside another (done when)', () => {
  it('every back-office route', async () => {
    const r = await sweep(admin.client, 'admin');
    expect(r.routes).toBeGreaterThan(120);
    if (r.errors.length) console.warn('server errors with other brands’ IDs:', r.errors);
    expect(r.leaks).toEqual([]);
  }, 600_000);

  it('every portal route', async () => {
    const r = await sweep(partnerA.client, 'affiliate');
    expect(r.routes).toBeGreaterThan(40);
    expect(r.leaks).toEqual([]);
  }, 600_000);

  it('the second brand’s data is there when working in it', async () => {
    const sw = await admin.client.request('/api/admin/brands/switch', { json: { brandId: B2 } });
    expect(sw.status).toBe(200);
    const list = await admin.client.request(`/api/admin/affiliates?q=${MARK}`);
    expect(JSON.stringify(list.body)).toContain(MARK);
    const back = await admin.client.request('/api/admin/brands/switch', { json: { brandId: 'fb' } });
    expect(back.status).toBe(200);
    const none = await admin.client.request(`/api/admin/affiliates?q=${MARK}`);
    expect(JSON.stringify(none.body)).not.toContain(MARK);
  });
});

// ─── The database guard ─────────────────────────────────────────────────

describe('the brand guard in the database client', () => {
  let current: string | null = 'fb';
  const db = brandScoped(createPrismaClient(), () => current);
  afterAll(() => db.$disconnect());

  it('reads only the current brand', async () => {
    current = 'fb';
    expect(await db.affiliate.findUnique({ where: { id: ids.affiliate } })).toBeNull();
    expect(await db.trader.count({ where: { externalId: `${MARK}-T` } })).toBe(0);
    // Through a parent: a campaign of the other brand's partner
    expect(await db.campaign.findFirst({ where: { id: ids.campaign } })).toBeNull();
    current = B2;
    expect((await db.affiliate.findUnique({ where: { id: ids.affiliate } }))?.id).toBe(ids.affiliate);
    expect(await db.campaign.count({ where: { id: ids.campaign } })).toBe(1);
    current = null;
    expect(await db.affiliate.count({ where: { id: { in: [ids.affiliate, partnerA.affiliate!.id] } } })).toBe(
      2,
    );
  });

  it('writes new rows into the current brand and refuses another', async () => {
    current = B2;
    const g = await db.partnerGroup.create({ data: { name: `Stamped ${tag}` } });
    expect(g.brandId).toBe(B2);
    await db.partnerGroup.delete({ where: { id: g.id } });
    await expect(
      db.partnerGroup.create({ data: { brandId: 'fb', name: 'Elsewhere' } }),
    ).rejects.toBeInstanceOf(CrossBrandError);
    current = 'fb';
    // Changing or deleting the other brand's row finds nothing
    await expect(db.partnerGroup.update({ where: { id: ids.group }, data: { name: 'x' } })).rejects.toThrow();
    expect((await db.partnerNote.deleteMany({ where: { id: ids.note } })).count).toBe(0);
    expect(await prisma.partnerNote.count({ where: { id: ids.note } })).toBe(1);
  });
});

// ─── Partners in more than one brand ────────────────────────────────────

describe('a partner joins a second brand (one sign-in, an account per brand)', () => {
  it('applies from the portal, waits, is approved, and has their own code and balance there', async () => {
    const c = partnerA.client;
    const before = await c.request('/api/affiliate/account');
    expect(before.status).toBe(200);
    // Partner B's brand is open to partners of other brands, with approval
    let brands = await c.request('/api/brands');
    expect(brands.body.joinable.map((b: { id: string }) => b.id)).toContain(B2);
    expect((await c.request('/api/brands/switch', { json: { brandId: B2 } })).status).toBe(200);
    expect((await c.request('/api/affiliate/dashboard')).body.code).toBe('NOT_IN_BRAND');
    brands = await c.request('/api/brands');
    expect(brands.body).toMatchObject({ current: { id: B2 }, canJoin: 'apply' });

    const joined = await c.request('/api/brands/join', { method: 'POST' });
    expect(joined.status).toBe(200);
    expect(joined.body.joined.status).toBe('PENDING');
    expect(joined.body.joined.referralCode).not.toBe(partnerA.affiliate!.referralCode);
    const again = await c.request('/api/brands/join', { method: 'POST' });
    expect(again.status).toBe(409);
    expect((await c.request('/api/affiliate/dashboard')).body.code).toBe('BRAND_ACCOUNT_INACTIVE');
    const me = await c.request('/api/auth/me');
    expect(me.body.user).toMatchObject({ hasAffiliate: false, brandStatus: 'PENDING', isPartner: true });

    // Staff of the second brand approve it there
    const second = await prisma.affiliate.findFirstOrThrow({
      where: { userId: partnerA.user.id, brandId: B2 },
    });
    await admin.client.request('/api/admin/brands/switch', { json: { brandId: B2 } });
    const approve = await admin.client.request(`/api/admin/affiliates/${second.id}`, {
      method: 'PATCH',
      json: { status: 'ACTIVE' },
    });
    expect(approve.status).toBe(200);
    // Not from the first brand: there the account does not exist
    await admin.client.request('/api/admin/brands/switch', { json: { brandId: 'fb' } });
    expect((await admin.client.request(`/api/admin/affiliates/${second.id}`)).status).toBe(404);

    const there = await c.request('/api/affiliate/account');
    expect(there.status).toBe(200);
    expect(JSON.stringify(there.body)).toContain(second.referralCode);
    const balance = await c.request('/api/affiliate/balance');
    expect(balance.status).toBe(200);

    // Back in the first brand everything is as before
    expect((await c.request('/api/brands/switch', { json: { brandId: 'fb' } })).status).toBe(200);
    const home = await c.request('/api/affiliate/account');
    expect(JSON.stringify(home.body)).toContain(partnerA.affiliate!.referralCode);
    expect(JSON.stringify(home.body)).not.toContain(second.referralCode);

    // Suspending the account in one brand leaves the sign-in and the other brand working
    await admin.client.request('/api/admin/brands/switch', { json: { brandId: B2 } });
    await admin.client.request(`/api/admin/affiliates/${second.id}`, {
      method: 'PATCH',
      json: { status: 'SUSPENDED', reason: 'Test' },
    });
    await admin.client.request('/api/admin/brands/switch', { json: { brandId: 'fb' } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: partnerA.user.id } })).status).toBe('ACTIVE');
    const fresh = new TestClient();
    expect((await fresh.signIn(partnerA.email, partnerA.password)).status).toBe(200);
    expect((await fresh.request('/api/affiliate/account')).status).toBe(200);
  }, 60_000);

  it('a brand closed to other brands refuses', async () => {
    await admin.client.request(`/api/admin/brands/${B2}`, {
      method: 'PATCH',
      json: { joinFromOtherBrands: 'off' },
    });
    const p = await createTestUser({ role: 'AFFILIATE', prefix: 'brand-off' });
    const c = new TestClient();
    expect((await c.signIn(p.email, p.password)).status).toBe(200);
    await c.request('/api/brands/switch', { json: { brandId: B2 } });
    const r = await c.request('/api/brands/join', { method: 'POST' });
    expect(r.status).toBe(403);
    await admin.client.request(`/api/admin/brands/${B2}`, {
      method: 'PATCH',
      json: { joinFromOtherBrands: 'apply' },
    });
  });
});

// ─── Brands and units are edited on their screen, and used ───────────────

describe('brands and business units are editable (ROL-4)', () => {
  it('changes a brand and sees the change where it is used', async () => {
    const r = await admin.client.request(`/api/admin/brands/${B2}`, {
      method: 'PATCH',
      json: {
        name: `Renamed ${tag}`,
        unitLevels: ['Region', 'Desk'],
        countries: ['DE', 'AT'],
        senderName: 'Brand Two Partners',
        senderEmail: 'partners@brand2.example.test',
        theme: { primaryColor: '#123456' },
      },
    });
    expect(r.status).toBe(200);
    // The portal of that brand shows the new name and colour
    const c = new TestClient();
    expect((await c.signIn(partnerB.email, partnerB.password)).status).toBe(200);
    await c.request('/api/brands/switch', { json: { brandId: B2 } });
    const me = await c.request('/api/auth/me');
    expect(me.body.user.brand).toMatchObject({ name: `Renamed ${tag}`, theme: { primaryColor: '#123456' } });
    // The unit screen names the levels
    await admin.client.request('/api/admin/brands/switch', { json: { brandId: B2 } });
    const units = await admin.client.request('/api/admin/brands/units');
    expect(units.body.levels).toEqual(['Region', 'Desk']);
    expect(units.body.units[0]).toMatchObject({ name: `Unit ${MARK}`, level: 'Region' });
    // Audited with before and after
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'brand.update', objectId: B2, brandId: B2 },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ after: { unitLevels: ['Region', 'Desk'] } });
    await admin.client.request('/api/admin/brands/switch', { json: { brandId: 'fb' } });
  });

  it('counts each brand’s partners from inside any brand', async () => {
    await admin.client.request('/api/admin/brands/switch', { json: { brandId: B2 } });
    const list = await admin.client.request('/api/admin/brands');
    await admin.client.request('/api/admin/brands/switch', { json: { brandId: 'fb' } });
    const byId = Object.fromEntries(
      list.body.brands.map((b: { id: string; partners: number }) => [b.id, b.partners]),
    );
    expect(byId.fb).toBe(await prisma.affiliate.count({ where: { brandId: 'fb' } }));
    expect(byId[B2]).toBe(await prisma.affiliate.count({ where: { brandId: B2 } }));
  });

  it('refuses a currency change once money is recorded, and a taken address', async () => {
    const cur = await admin.client.request(`/api/admin/brands/${B2}`, {
      method: 'PATCH',
      json: { baseCurrency: 'GBP' },
    });
    expect(cur.status).toBe(409);
    const set = await admin.client.request(`/api/admin/brands/${B2}`, {
      method: 'PATCH',
      json: { domain: `p-${tag}.example.test` },
    });
    expect(set.status).toBe(200);
    const taken = await admin.client.request('/api/admin/brands/fb', {
      method: 'PATCH',
      json: { trackingDomain: `p-${tag}.example.test` },
    });
    expect(taken.status).toBe(409);
    await admin.client.request(`/api/admin/brands/${B2}`, { method: 'PATCH', json: { domain: null } });
  });

  it('builds a unit tree and limits staff to a unit and everything below it', async () => {
    const top = await admin.client.request('/api/admin/brands/units', {
      json: { name: `Top ${tag}`, parentId: null },
    });
    expect(top.status).toBe(200);
    const topId = top.body.units.find((u: { name: string }) => u.name === `Top ${tag}`).id;
    const below = await admin.client.request('/api/admin/brands/units', {
      json: { name: `Below ${tag}`, parentId: topId },
    });
    const belowId = below.body.units.find((u: { name: string }) => u.name === `Below ${tag}`).id;
    // A unit cannot go under one below it
    const loop = await admin.client.request(`/api/admin/brands/units/${topId}`, {
      method: 'PATCH',
      json: { parentId: belowId },
    });
    expect(loop.status).toBe(400);

    // Partner A sits in the unit below; a manager limited to the top unit sees them
    await prisma.affiliate.update({
      where: { id: partnerA.affiliate!.id },
      data: { businessUnitId: belowId },
    });
    const other = await createTestUser({ role: 'AFFILIATE', prefix: 'brand-other' });
    const mgr = await signInStaff('affiliate_manager');
    await prisma.user.update({ where: { id: mgr.user.id }, data: { staffUnitIds: [topId] } });
    const seen = await mgr.client.request('/api/admin/affiliates?pageSize=200');
    const seenIds = seen.body.rows.map((i: { id: string }) => i.id);
    expect(seenIds).toContain(partnerA.affiliate!.id);
    expect(seenIds).not.toContain(other.affiliate!.id);
    expect((await mgr.client.request(`/api/admin/affiliates/${other.affiliate!.id}`)).status).toBe(404);
    // The list filters by unit, with the units below it
    const filtered = await admin.client.request(`/api/admin/affiliates?unit=${topId}&pageSize=200`);
    expect(JSON.stringify(filtered.body)).toContain(partnerA.affiliate!.id);
    // A unit with partners in it stays
    expect(
      (await admin.client.request(`/api/admin/brands/units/${belowId}`, { method: 'DELETE' })).status,
    ).toBe(409);
    await prisma.affiliate.update({ where: { id: partnerA.affiliate!.id }, data: { businessUnitId: null } });
    expect(
      (await admin.client.request(`/api/admin/brands/units/${belowId}`, { method: 'DELETE' })).status,
    ).toBe(200);
    expect(
      (await admin.client.request(`/api/admin/brands/units/${topId}`, { method: 'DELETE' })).status,
    ).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: mgr.user.id } })).staffUnitIds).toEqual([]);
    trackUser(mgr.user.id);
  });

  it('staff limited to brands cannot switch to another', async () => {
    const mgr = await signInStaff('affiliate_manager');
    await prisma.user.update({ where: { id: mgr.user.id }, data: { staffBrandIds: ['fb'] } });
    const r = await mgr.client.request('/api/admin/brands/switch', { json: { brandId: B2 } });
    expect(r.status).toBe(403);
    // A cookie set by hand is ignored: the back office stays in the staff member's brand
    (mgr.client as unknown as { cookies: Map<string, string> }).cookies.set('fb_brand', B2);
    const forged = await mgr.client.request(`/api/admin/affiliates?q=${MARK}`);
    expect(forged.status).toBe(200);
    expect(JSON.stringify(forged.body)).not.toContain(MARK);
  });
});
