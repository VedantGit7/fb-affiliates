/**
 * P3 step 3.7 over HTTP: smart links (TRK-11) of the programme and of a partner, with their
 * results per page; banner views and click-through rate per creative (TRK-12), also in the
 * reports; favourites and "new" creatives (MKT-5). The tracker's side is tested in apps/tracker.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(4).toString('hex');
const SITE = 'https://www.fundedbeyond.test';
const ids = { creatives: [] as string[], pages: [] as string[] };
let marketing: TestClient;
let finance: TestClient;
let partner: TestClient;
let other: TestClient;
let limited: TestClient;
let me = { id: '', referralCode: '', userId: '' };
let them = { id: '', referralCode: '', userId: '' };
let campaign = { id: '', key: '' };
let brandBefore: { landingUrl: string | null; allowedRedirectHosts: string[]; trackingDomain: string | null };

async function partnerClient() {
  const made = await createTestUser({ role: 'AFFILIATE' });
  if (!made.affiliate) throw new Error('no affiliate');
  const client = new TestClient();
  expect((await client.signIn(made.email, made.password)).status).toBe(200);
  return {
    client,
    affiliate: {
      id: made.affiliate.id,
      referralCode: made.affiliate.referralCode,
      userId: made.user.id,
    },
  };
}

beforeAll(async () => {
  brandBefore = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { landingUrl: true, allowedRedirectHosts: true, trackingDomain: true },
  });
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { landingUrl: `${SITE}/`, allowedRedirectHosts: [], trackingDomain: null },
  });
  ({ client: marketing } = await signInStaff('marketing'));
  ({ client: finance } = await signInStaff('finance'));
  ({ client: partner, affiliate: me } = await partnerClient());
  ({ client: other, affiliate: them } = await partnerClient());
  campaign = await prisma.campaign.create({
    data: { affiliateId: me.id, key: `sl${run}`, name: 'Smart' },
    select: { id: true, key: true },
  });
  // A team member who may manage links, for one campaign only
  const member = await createTestUser({ role: 'AFFILIATE' });
  await prisma.affiliate.deleteMany({ where: { userId: member.user.id } });
  await prisma.affiliateMember.create({
    data: {
      affiliateId: me.id,
      userId: member.user.id,
      permissions: ['portal.links.manage', 'portal.creatives.view'],
      allCampaigns: false,
      campaignIds: [campaign.id],
    },
  });
  trackUser(member.user.id);
  limited = new TestClient();
  expect((await limited.signIn(member.email, member.password)).status).toBe(200);
});

afterAll(async () => {
  await prisma.smartLink.deleteMany({ where: { name: { contains: run } } });
  await prisma.creative.deleteMany({ where: { id: { in: ids.creatives } } });
  await prisma.landingPage.deleteMany({ where: { id: { in: ids.pages } } });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: brandBefore });
  await cleanup();
});

// biome-ignore lint/suspicious/noExplicitAny: response bodies
const named = (body: any, name: string) => body.smartLinks.find((l: { name: string }) => l.name === name);

describe('the programme’s smart links', () => {
  let id = '';
  let code = '';
  let pageId = '';
  const name = `Programme ${run}`;

  it('are made by staff who manage creatives, with checked rules', async () => {
    const page = await marketing.request('/api/admin/links/landing-pages', {
      json: { name: `DE ${run}`, url: `${SITE}/de` },
    });
    pageId = page.body.id;
    ids.pages.push(pageId);
    const rules = [
      { countries: ['de', 'AT'], devices: ['mobile'], targets: [{ landingPageId: pageId }] },
      {
        targets: [
          { url: `${SITE}/a`, weight: 70 },
          { url: `${SITE}/b`, weight: 30 },
        ],
      },
    ];
    expect((await finance.request('/api/admin/links/smart', { json: { name, rules } })).status).toBe(403);
    const bad = async (r: unknown) =>
      (await marketing.request('/api/admin/links/smart', { json: { name, rules: r } })).body.error;
    expect(await bad([])).toMatch(/at least one rule/);
    expect(await bad([{ targets: [] }])).toMatch(/needs a page/);
    expect(await bad([...rules].reverse())).toMatch(/Rule 1 matches everyone/);
    expect(await bad([{ targets: [{ url: 'https://evil.example.org/' }] }])).toMatch(/must be on/);
    expect(await bad([{ countries: ['XX'], targets: [{}] }])).toMatch(/countries from the list/);
    expect(await bad([{ devices: ['tv'], targets: [{}] }])).toMatch(/devices from the list/);
    expect(await bad([{ languages: ['xx'], targets: [{}] }])).toMatch(/languages from the list/);
    expect(await bad([{ targets: [{ landingPageId: 'nope' }] }])).toMatch(/not found/);
    expect(await bad([{ targets: [{}, {}] }])).toMatch(/same page twice/);
    expect(await bad([{ targets: [{ weight: -1 }] }])).toMatch(/below 0/);
    expect(await bad([{ targets: [{ weight: 1.5 }] }])).toMatch(/whole number/);

    const made = await marketing.request('/api/admin/links/smart', { json: { name, rules } });
    expect(made.status).toBe(201);
    ({ id, code } = made.body);
    expect(code).toMatch(/^[A-Za-z0-9]{7}$/);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'smart_link.create', objectId: id },
    });
    expect(audit).not.toBeNull();
  });

  it('are offered to every partner, who see only their own results and cannot change them', async () => {
    const l = named((await partner.request('/api/affiliate/smart-links')).body, name);
    expect(l).toMatchObject({ code, programme: true, isActive: true });
    expect(l.rules[0]).toMatchObject({ countries: ['DE', 'AT'], devices: ['mobile'], languages: [] });
    const [a, b] = l.rules[1].targets;
    expect([a.weight, b.weight]).toEqual([70, 30]);

    const seen = await prisma.click.create({
      data: { affiliateId: me.id, smartLinkId: id, smartTargetId: a.id, country: 'GB', language: 'en' },
    });
    await prisma.click.createMany({
      data: [
        { affiliateId: me.id, smartLinkId: id, smartTargetId: a.id, isUnique: false },
        { affiliateId: me.id, smartLinkId: id, smartTargetId: a.id, isBot: true },
        { affiliateId: me.id, smartLinkId: id },
        { affiliateId: them.id, smartLinkId: id, smartTargetId: b.id },
      ],
    });
    await prisma.trader.create({
      data: {
        affiliateId: me.id,
        clickId: seen.id,
        platform: `t${run}`,
        externalId: 'sl-1',
        signedUpAt: new Date(),
      },
    });
    const mine = named((await partner.request('/api/affiliate/smart-links')).body, name);
    expect(mine.rules[1].targets.map((t: { results: unknown }) => t.results)).toEqual([
      { clicks: 2, uniqueClicks: 1, signups: 1, buyers: 0 },
      { clicks: 0, uniqueClicks: 0, signups: 0, buyers: 0 },
    ]);
    expect(mine.other.clicks).toBe(1);
    const all = named((await marketing.request('/api/admin/links/smart')).body, name);
    expect(all.rules[1].targets[1].results.clicks).toBe(1);
    const by = await partner.request(`/api/affiliate/links/analytics?smartLink=${id}&by=language`);
    expect(by.body.totals).toMatchObject({ clicks: 3, bots: 1, signups: 1 });
    expect(by.body.breakdown.rows).toContainEqual(expect.objectContaining({ value: 'en', clicks: 1 }));
    // Staff see the same for one partner, and never another partner's link in it
    const path = (affiliateId: string) => `/api/admin/affiliates/${affiliateId}/links/analytics`;
    const staff = await marketing.request(`${path(me.id)}?smartLink=${id}&by=language`);
    expect(staff.body.totals).toEqual(by.body.totals);
    expect((await marketing.request(path(them.id))).body.totals.clicks).toBe(1);
    expect((await marketing.request(`${path(them.id)}?campaign=${campaign.id}`)).status).toBe(404);
    expect((await marketing.request(path('nope'))).status).toBe(404);
    expect((await partner.request(path(me.id))).status).toBe(403);

    const change = { method: 'PATCH', json: { name: 'Mine now' } };
    expect((await partner.request(`/api/affiliate/smart-links/${id}`, change)).status).toBe(404);
    expect((await partner.request(`/api/affiliate/smart-links/${id}`, { method: 'DELETE' })).status).toBe(
      404,
    );
  });

  it('keep a page’s results when the rules around it change, but not for another page', async () => {
    const before = named((await marketing.request('/api/admin/links/smart')).body, name);
    const [phones, rest] = before.rules;
    const [a, b] = rest.targets;
    const res = await marketing.request(`/api/admin/links/smart/${id}`, {
      method: 'PATCH',
      json: {
        rules: [
          { countries: ['FR'], targets: [{ url: `${SITE}/fr` }] },
          { ...phones, targets: phones.targets },
          {
            id: rest.id,
            targets: [
              { id: a.id, url: a.url, weight: 10 },
              { id: b.id, url: `${SITE}/c`, weight: 90 },
            ],
          },
        ],
      },
    });
    expect(res.status).toBe(200);
    const after = named((await marketing.request('/api/admin/links/smart')).body, name);
    expect(after.rules.map((r: { id: string }) => r.id).slice(1)).toEqual([phones.id, rest.id]);
    const [a2, c] = after.rules[2].targets;
    expect(a2).toMatchObject({ id: a.id, weight: 10, results: { clicks: 2 } });
    expect(c.id).not.toBe(b.id);
    expect(c.results.clicks).toBe(0);
    // The click that went to the page taken out is still counted, apart
    expect(after.other.clicks).toBe(2);
  });

  it('lose a removed landing page, and are turned off instead of removed once used', async () => {
    const del = await marketing.request(`/api/admin/links/landing-pages/${pageId}`, { method: 'DELETE' });
    expect(del.status).toBe(200);
    const l = named((await marketing.request('/api/admin/links/smart')).body, name);
    expect(l.rules[1].targets).toEqual([]);
    expect((await marketing.request(`/api/admin/links/smart/${id}`, { method: 'DELETE' })).body).toEqual({
      removed: false,
    });
    expect(named((await marketing.request('/api/admin/links/smart')).body, name).isActive).toBe(false);
    expect(named((await partner.request('/api/affiliate/smart-links')).body, name)).toBeUndefined();
    const short = await partner.request('/api/affiliate/links', { json: { sl: code } });
    expect(short.status).toBe(400);
  });
});

describe('a partner’s own smart links', () => {
  const name = `Own ${run}`;
  let id = '';
  let code = '';

  it('are theirs alone, and can go into a short link', async () => {
    const made = await partner.request('/api/affiliate/smart-links', {
      json: { name, rules: [{ targets: [{}, { url: `${SITE}/b` }] }] },
    });
    expect(made.status).toBe(201);
    ({ id, code } = made.body);
    const l = named((await partner.request('/api/affiliate/smart-links')).body, name);
    expect(l).toMatchObject({ programme: false });
    expect(l.rules[0].targets[0]).toMatchObject({ landingPageId: null, url: null, weight: 1 });
    expect(named((await other.request('/api/affiliate/smart-links')).body, name)).toBeUndefined();
    // Not among the programme's; staff find it on the partner, to look at
    expect(named((await marketing.request('/api/admin/links/smart')).body, name)).toBeUndefined();
    const onPartner = await marketing.request(`/api/admin/affiliates/${me.id}/links/smart`);
    expect(onPartner.body.canEdit).toBe(false);
    expect(named(onPartner.body, name)).toMatchObject({ code, programme: false });
    expect((await marketing.request(`/api/admin/links/smart/${id}`, { method: 'DELETE' })).status).toBe(404);
    expect((await other.request('/api/affiliate/links', { json: { sl: code } })).status).toBe(400);
    expect((await other.request(`/api/affiliate/links/analytics?smartLink=${id}`)).status).toBe(404);
    expect(
      (await other.request(`/api/affiliate/smart-links/${id}`, { method: 'PATCH', json: { name: 'x' } }))
        .status,
    ).toBe(404);
    const short = await partner.request('/api/affiliate/links', { json: { sl: code, s1: 'bio' } });
    expect(short.status).toBe(201);
    const row = await prisma.shortLink.findUniqueOrThrow({ where: { code: short.body.code } });
    expect(row.params).toEqual({ sl: code, s1: 'bio' });
  });

  it('are used but not changed by a team member limited to some campaigns, who sees no results', async () => {
    const list = await limited.request('/api/affiliate/smart-links');
    expect(list.status).toBe(200);
    expect(list.body.canEdit).toBe(false);
    const l = named(list.body, name);
    expect(l.other).toBeNull();
    expect(l.rules[0].targets[0].results).toBeNull();
    const rules = [{ targets: [{}] }];
    expect((await limited.request('/api/affiliate/smart-links', { json: { name: 'x', rules } })).status).toBe(
      403,
    );
    expect(
      (await limited.request(`/api/affiliate/smart-links/${id}`, { method: 'PATCH', json: { name: 'x' } }))
        .status,
    ).toBe(403);
    expect((await limited.request(`/api/affiliate/smart-links/${id}`, { method: 'DELETE' })).status).toBe(
      403,
    );
    expect((await limited.request(`/api/affiliate/links/analytics?smartLink=${id}`)).status).toBe(403);
    const short = await limited.request('/api/affiliate/links', {
      json: { sl: code, campaign: campaign.key },
    });
    expect(short.status).toBe(201);
  });

  it('are removed while nobody used them', async () => {
    expect((await partner.request(`/api/affiliate/smart-links/${id}`, { method: 'DELETE' })).body).toEqual({
      removed: true,
    });
  });
});

describe('banner views and click-through rate', () => {
  let banner = '';
  const today = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);

  it('are counted per creative, for the partner and for everyone', async () => {
    banner = (
      await prisma.creative.create({
        data: {
          name: `Views ${run}`,
          kind: 'BANNER',
          externalUrl: 'https://cdn.example.org/b.png',
          publishedAt: new Date(),
        },
      })
    ).id;
    ids.creatives.push(banner);
    const day = { day: today(), brandId: DEFAULT_BRAND_ID, creativeId: banner };
    await prisma.impressionDay.createMany({
      data: [
        { ...day, affiliateId: me.id, country: 'DE', impressions: 150, s1: 'top|left' },
        { ...day, affiliateId: me.id, country: 'GB', impressions: 50, campaignId: campaign.id },
        { ...day, affiliateId: them.id, impressions: 800 },
        { ...day, day: new Date('2025-01-01T00:00:00Z'), affiliateId: me.id, impressions: 9 },
      ],
    });
    await prisma.click.createMany({
      data: [
        { affiliateId: me.id, creativeId: banner, fromBanner: true },
        { affiliateId: me.id, creativeId: banner, fromBanner: true },
        { affiliateId: me.id, creativeId: banner },
        { affiliateId: me.id, creativeId: banner, fromBanner: true, isBot: true },
      ],
    });
    const find = (body: { creatives: { id: string; stats: unknown }[] }) =>
      body.creatives.find((c) => c.id === banner)?.stats;
    expect(find((await partner.request('/api/affiliate/creatives')).body)).toMatchObject({
      impressions: 200,
      clicks: 3,
      bannerClicks: 2,
      clickRate: 0.01,
    });
    expect(find((await marketing.request('/api/admin/creatives')).body)).toMatchObject({
      impressions: 1000,
      bannerClicks: 2,
      clickRate: 0.002,
    });
    expect(find((await limited.request('/api/affiliate/creatives')).body)).toBeNull();
  });

  it('are measures in the reports, with the rows behind them', async () => {
    await refreshDailyStats(prisma);
    const q = 'report=campaigns&groupBy=country&measures=impressions,bannerClicks,clickRate&period=7d';
    const res = await partner.request(`/api/affiliate/reports?${q}`);
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ impressions: 200, bannerClicks: 2, clickRate: 0.01 });
    const rows = await partner.request(`/api/affiliate/reports/drill?measure=impressions&period=7d`);
    expect(rows.status).toBe(200);
    const list = rows.body.rows as { creative: string; s1: string; campaign: string; impressions: number }[];
    expect(list.map((r) => [r.creative, r.s1, r.campaign, r.impressions]).sort()).toEqual(
      [
        [`Views ${run}`, 'top|left', '', 150],
        [`Views ${run}`, '', campaign.key, 50],
      ].sort(),
    );
  });

  it('keep a banner with views from being deleted', async () => {
    const seen = await prisma.creative.create({
      data: { name: `Seen ${run}`, kind: 'BANNER', externalUrl: 'https://cdn.example.org/s.png' },
    });
    ids.creatives.push(seen.id);
    await prisma.impressionDay.create({
      data: {
        day: today(),
        brandId: DEFAULT_BRAND_ID,
        affiliateId: me.id,
        creativeId: seen.id,
        impressions: 1,
      },
    });
    const res = await marketing.request(`/api/admin/creatives/${seen.id}`, { method: 'DELETE' });
    expect(res.body.hidden).toBe(true);
  });
});

describe('favourites and new creatives', () => {
  it('are each person’s own, and staff see how many', async () => {
    const id = ids.creatives[0] as string;
    const mark = (c: TestClient, method: string, cr = id) =>
      c.request(`/api/affiliate/creatives/${cr}/favourite`, { method });
    expect((await mark(partner, 'PUT')).body).toEqual({ favourite: true });
    expect((await mark(partner, 'PUT')).status).toBe(200);
    expect((await mark(other, 'PUT')).status).toBe(200);
    expect((await mark(partner, 'PUT', 'nope')).status).toBe(404);
    expect((await mark(marketing, 'PUT')).status).toBe(403);
    const fav = async (c: TestClient) =>
      (await c.request('/api/affiliate/creatives')).body.creatives.find((x: { id: string }) => x.id === id)
        .favourite;
    expect([await fav(partner), await fav(other), await fav(limited)]).toEqual([true, true, false]);
    const staff = await marketing.request('/api/admin/creatives');
    expect(staff.body.creatives.find((x: { id: string }) => x.id === id).favourites).toBe(2);
    expect((await mark(partner, 'DELETE')).body).toEqual({ favourite: false });
    expect(await fav(partner)).toBe(false);
  });

  it('are new from the first time partners could see them', async () => {
    const form = new FormData();
    for (const [k, v] of Object.entries({
      kind: 'SOCIAL',
      name: `Post ${run}`,
      body: 'Join {link}',
      isActive: 'false',
    }))
      form.set(k, v);
    const made = await marketing.request('/api/admin/creatives', { form });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    ids.creatives.push(id);
    const published = async () =>
      (await prisma.creative.findUniqueOrThrow({ where: { id } })).publishedAt?.getTime() ?? null;
    const show = (isActive: boolean) =>
      marketing.request(`/api/admin/creatives/${id}`, { method: 'PATCH', json: { isActive } });
    expect(await published()).toBeNull();
    await show(true);
    const first = await published();
    expect(first).not.toBeNull();
    await show(false);
    await show(true);
    expect(await published()).toBe(first);
  });
});
