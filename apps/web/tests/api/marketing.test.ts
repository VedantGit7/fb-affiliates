/**
 * P2 step 2.9: marketing tools over HTTP. Creatives (upload checks, the public file, results per
 * creative, partners' view with their link), the landing-page catalogue, UTM templates, a
 * partner's campaigns with their plans, link analytics, and partners' own tracking domains.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(4).toString('hex');
const creativeIds: string[] = [];
const pageIds: string[] = [];
const planIds: string[] = [];

let admin: TestClient;
let marketing: TestClient;
let finance: TestClient;
let partner: TestClient;
let other: TestClient;
let me = { id: '', referralCode: '' };
let them = { id: '', referralCode: '' };
let brandBefore: {
  landingUrl: string | null;
  allowedRedirectHosts: string[];
  trackingDomain: string | null;
  partnerDomainsEnabled: boolean;
};

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const png = (w: number, h: number) =>
  new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...u32(13),
    73,
    72,
    68,
    82,
    ...u32(w),
    ...u32(h),
    8,
    6,
    0,
    0,
    0,
  ]);

function creativeForm(
  fields: Record<string, string>,
  file?: { bytes: Uint8Array<ArrayBuffer>; name: string; type: string },
) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (file) form.set('file', new File([file.bytes], file.name, { type: file.type }));
  return form;
}

async function partnerClient() {
  const made = await createTestUser({ role: 'AFFILIATE' });
  if (!made.affiliate) throw new Error('no affiliate');
  const client = new TestClient();
  expect((await client.signIn(made.email, made.password)).status).toBe(200);
  return { client, affiliate: { id: made.affiliate.id, referralCode: made.affiliate.referralCode } };
}

beforeAll(async () => {
  brandBefore = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: {
      landingUrl: true,
      allowedRedirectHosts: true,
      trackingDomain: true,
      partnerDomainsEnabled: true,
    },
  });
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: {
      landingUrl: 'https://www.fundedbeyond.test/',
      allowedRedirectHosts: ['checkout.fb-test.org'],
      partnerDomainsEnabled: false,
    },
  });
  ({ client: admin } = await signInStaff('super_admin'));
  ({ client: marketing } = await signInStaff('marketing'));
  ({ client: finance } = await signInStaff('finance'));
  ({ client: partner, affiliate: me } = await partnerClient());
  ({ client: other, affiliate: them } = await partnerClient());
});

afterAll(async () => {
  await prisma.planAssignment.deleteMany({ where: { planId: { in: planIds } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: planIds } } });
  await prisma.creative.deleteMany({ where: { id: { in: creativeIds } } });
  await prisma.landingPage.deleteMany({ where: { id: { in: pageIds } } });
  await prisma.utmTemplate.deleteMany({ where: { name: { startsWith: `t-${run}` } } });
  await prisma.partnerDomain.deleteMany({ where: { affiliateId: { in: [me.id, them.id] } } });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: brandBefore });
  await cleanup();
});

describe('who may manage creatives and link settings', () => {
  it('keeps creatives from staff without the permission and link settings to settings managers', async () => {
    expect((await finance.request('/api/admin/creatives')).status).toBe(403);
    expect((await marketing.request('/api/admin/creatives')).status).toBe(200);
    expect((await marketing.request('/api/admin/links')).status).toBe(200);
    expect(
      (
        await marketing.request('/api/admin/links/settings', {
          method: 'PUT',
          json: { partnerDomainsEnabled: true },
        })
      ).status,
    ).toBe(403);
    expect((await partner.request('/api/admin/creatives')).status).toBe(403);
  });

  it('answers the retired resources APIs with 410 and where to go', async () => {
    const staff = await admin.request('/api/admin/resources');
    expect(staff.status).toBe(410);
    expect(staff.body.instead).toMatch(/creatives/i);
    expect((await partner.request('/api/affiliate/resources')).status).toBe(410);
  });
});

describe('creatives', () => {
  let banner = '';

  it('uploads a banner, reading its type and size from the file', async () => {
    const res = await marketing.request('/api/admin/creatives', {
      form: creativeForm(
        { kind: 'BANNER', name: `Banner ${run}`, language: 'de', countries: 'de, at', tags: 'summer' },
        { bytes: png(728, 90), name: 'leaderboard.png', type: 'image/png' },
      ),
    });
    expect(res.status).toBe(201);
    banner = res.body.id;
    creativeIds.push(banner);
    const row = await prisma.creative.findUniqueOrThrow({ where: { id: banner } });
    expect(row).toMatchObject({
      mimeType: 'image/png',
      width: 728,
      height: 90,
      language: 'de',
      countries: ['DE', 'AT'],
    });
  });

  it('takes a file over 10 MB, up to the 25 MB the form promises (step 5.2)', async () => {
    const bytes = new Uint8Array(12 * 1024 * 1024);
    bytes.set(png(300, 250));
    const res = await marketing.request('/api/admin/creatives', {
      form: creativeForm(
        { kind: 'BANNER', name: `Big ${run}`, language: 'en' },
        { bytes, name: 'big.png', type: 'image/png' },
      ),
    });
    expect(res.status).toBe(201);
    creativeIds.push(res.body.id);
    expect((await prisma.creative.findUniqueOrThrow({ where: { id: res.body.id } })).fileSize).toBe(
      bytes.length,
    );
  });

  it('refuses files that do not suit the kind, whatever they are called', async () => {
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    for (const file of [
      { bytes: html, name: 'banner.png', type: 'image/png' },
      { bytes: svg, name: 'banner.svg', type: 'image/svg+xml' },
    ]) {
      const res = await marketing.request('/api/admin/creatives', {
        form: creativeForm({ kind: 'BANNER', name: `Bad ${run}` }, file),
      });
      expect(res.status).toBe(400);
    }
    const video = await marketing.request('/api/admin/creatives', {
      form: creativeForm(
        { kind: 'VIDEO', name: `Bad ${run}` },
        { bytes: png(10, 10), name: 'v.mp4', type: 'video/mp4' },
      ),
    });
    expect(video.status).toBe(400);
    expect(video.body.error).toMatch(/MP4/);
  });

  it('needs a subject and HTML for a mailer, and a file or link for a banner', async () => {
    const noSubject = await marketing.request('/api/admin/creatives', {
      form: creativeForm({ kind: 'MAILER', name: `Mail ${run}`, body: '<a href="{link}">Go</a>' }),
    });
    expect(noSubject.status).toBe(400);
    const noFile = await marketing.request('/api/admin/creatives', {
      form: creativeForm({ kind: 'BANNER', name: `Empty ${run}` }),
    });
    expect(noFile.status).toBe(400);
    const mail = await marketing.request('/api/admin/creatives', {
      form: creativeForm({
        kind: 'MAILER',
        name: `Mail ${run}`,
        subject: 'Your challenge',
        body: '<a href="{link}">Go</a>',
      }),
    });
    expect(mail.status).toBe(201);
    creativeIds.push(mail.body.id);
  });

  it('serves the file publicly, embeddable on other sites, and counts downloads', async () => {
    const anon = new TestClient();
    const res = await anon.request(`/cr/${banner}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-disposition')).toMatch(/^inline/);
    const dl = await anon.request(`/cr/${banner}?download=1`);
    expect(dl.headers.get('content-disposition')).toMatch(/^attachment; filename="leaderboard.png"/);
    expect((await prisma.creative.findUniqueOrThrow({ where: { id: banner } })).downloads).toBe(1);
    // Downloading again from the same address sends the file but is not counted again (step 5.2)
    const again = await anon.request(`/cr/${banner}?download=1`);
    expect(again.status).toBe(200);
    expect((await prisma.creative.findUniqueOrThrow({ where: { id: banner } })).downloads).toBe(1);
    await new TestClient().request(`/cr/${banner}?download=1`);
    expect((await prisma.creative.findUniqueOrThrow({ where: { id: banner } })).downloads).toBe(2);
    expect((await anon.request('/cr/nothere12345')).status).toBe(404);
  });

  it('shows partners active creatives with their link, landing page and own results', async () => {
    const page = await admin.request('/api/admin/links/landing-pages', {
      json: { name: `Page ${run}`, url: 'https://www.fundedbeyond.test/de/challenges', language: 'de' },
    });
    expect(page.status).toBe(201);
    pageIds.push(page.body.id);
    expect(
      (
        await marketing.request(`/api/admin/creatives/${banner}`, {
          method: 'PATCH',
          json: { landingPageId: page.body.id },
        })
      ).status,
    ).toBe(200);
    // Two human clicks and a bot on the banner from this partner, one click from another partner
    const clicks = await Promise.all([
      prisma.click.create({ data: { affiliateId: me.id, creativeId: banner, country: 'DE' } }),
      prisma.click.create({
        data: { affiliateId: me.id, creativeId: banner, country: 'AT', isUnique: false },
      }),
      prisma.click.create({ data: { affiliateId: me.id, creativeId: banner, isBot: true } }),
      prisma.click.create({ data: { affiliateId: them.id, creativeId: banner } }),
    ]);
    expect(clicks).toHaveLength(4);

    const res = await partner.request('/api/affiliate/creatives');
    expect(res.status).toBe(200);
    const c = res.body.creatives.find((x: { id: string }) => x.id === banner);
    const link = new URL(c.link);
    expect(link.pathname).toBe(`/r/${me.referralCode}`);
    expect(link.searchParams.get('cr')).toBe(banner);
    expect(link.searchParams.get('url')).toBe('https://www.fundedbeyond.test/de/challenges');
    expect(c.fileUrl).toMatch(new RegExp(`/cr/${banner}$`));
    expect(c.stats).toMatchObject({ clicks: 2, uniqueClicks: 1, signups: 0 });
    expect(c).not.toHaveProperty('downloads');

    const staff = await marketing.request('/api/admin/creatives');
    expect(staff.body.creatives.find((x: { id: string }) => x.id === banner).stats.clicks).toBe(3);

    await marketing.request(`/api/admin/creatives/${banner}`, { method: 'PATCH', json: { isActive: false } });
    const hidden = await partner.request('/api/affiliate/creatives');
    expect(hidden.body.creatives.some((x: { id: string }) => x.id === banner)).toBe(false);
    // Banners already on partners' sites keep working
    expect((await new TestClient().request(`/cr/${banner}`)).status).toBe(200);
  });

  it('hides a creative with clicks instead of deleting it, and deletes one without', async () => {
    const hide = await marketing.request(`/api/admin/creatives/${banner}`, { method: 'DELETE' });
    expect(hide.body.hidden).toBe(true);
    expect(await prisma.creative.findUnique({ where: { id: banner } })).not.toBeNull();
    const fresh = await marketing.request('/api/admin/creatives', {
      form: creativeForm(
        { kind: 'LOGO', name: `Logo ${run}` },
        { bytes: png(64, 64), name: 'logo.png', type: 'image/png' },
      ),
    });
    const del = await marketing.request(`/api/admin/creatives/${fresh.body.id}`, { method: 'DELETE' });
    expect(del.body.deleted).toBe(true);
    expect((await new TestClient().request(`/cr/${fresh.body.id}`)).status).toBe(404);
  });

  it('refuses a kind change the kept file does not suit', async () => {
    const res = await marketing.request(`/api/admin/creatives/${banner}`, {
      method: 'PATCH',
      json: { kind: 'VIDEO' },
    });
    expect(res.status).toBe(400);
  });
});

describe('landing pages and UTM templates', () => {
  it('only takes pages on the allowed hosts, and offers them to partners', async () => {
    const bad = await admin.request('/api/admin/links/landing-pages', {
      json: { name: `Evil ${run}`, url: 'https://evil.test/' },
    });
    expect(bad.status).toBe(400);
    const links = await partner.request('/api/affiliate/links');
    expect(links.body.landingPages.some((p: { id: string }) => p.id === pageIds[0])).toBe(true);
  });

  it('gives partners brand templates and their own, which only they can remove', async () => {
    const brand = await marketing.request('/api/admin/links/utm-templates', {
      json: { name: `t-${run}-brand`, source: 'partner', medium: 'affiliate', campaign: '{campaign}' },
    });
    expect(brand.status).toBe(201);
    expect(
      (await marketing.request('/api/admin/links/utm-templates', { json: { name: `t-${run}-empty` } }))
        .status,
    ).toBe(400);
    const mine = await partner.request('/api/affiliate/utm-templates', {
      json: { name: `t-${run}-mine`, source: 'youtube' },
    });
    expect(mine.status).toBe(201);
    const list = (await partner.request('/api/affiliate/links')).body.utmTemplates;
    expect(list.find((t: { id: string }) => t.id === brand.body.id)?.mine).toBe(false);
    expect(list.find((t: { id: string }) => t.id === mine.body.id)?.mine).toBe(true);
    const theirs = (await other.request('/api/affiliate/links')).body.utmTemplates;
    expect(theirs.some((t: { id: string }) => t.id === mine.body.id)).toBe(false);
    expect(
      (await partner.request(`/api/affiliate/utm-templates/${brand.body.id}`, { method: 'DELETE' })).status,
    ).toBe(404);
    expect(
      (await other.request(`/api/affiliate/utm-templates/${mine.body.id}`, { method: 'DELETE' })).status,
    ).toBe(404);
    expect(
      (await partner.request(`/api/affiliate/utm-templates/${mine.body.id}`, { method: 'DELETE' })).status,
    ).toBe(200);
  });

  it('keeps UTM values on short links', async () => {
    const res = await partner.request('/api/affiliate/links', {
      json: { campaign: `utm${run}`, utm_source: 'news letter', utm_medium: 'email' },
    });
    expect(res.status).toBe(201);
    const link = await prisma.shortLink.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(link.params).toMatchObject({ utm_source: 'news letter', utm_medium: 'email' });
  });
});

describe('campaigns and their plans', () => {
  it('lets a partner add campaigns, once per key', async () => {
    const res = await partner.request('/api/affiliate/campaigns', {
      json: { key: `May-${run}`, name: 'May' },
    });
    expect(res.status).toBe(201);
    expect(res.body.key).toBe(`may-${run}`);
    expect((await partner.request('/api/affiliate/campaigns', { json: { key: `may-${run}` } })).status).toBe(
      409,
    );
    expect((await partner.request('/api/affiliate/campaigns', { json: { key: 'bad key!' } })).status).toBe(
      400,
    );
    const id = res.body.id;
    expect(
      (await other.request(`/api/affiliate/campaigns/${id}`, { method: 'PATCH', json: { status: 'PAUSED' } }))
        .status,
    ).toBe(404);
    expect(
      (
        await partner.request(`/api/affiliate/campaigns/${id}`, {
          method: 'PATCH',
          json: { status: 'PAUSED' },
        })
      ).status,
    ).toBe(200);
  });

  it('shows the plan a campaign earns under now and the change already scheduled', async () => {
    const campaign = await prisma.campaign.findFirstOrThrow({
      where: { affiliateId: me.id, key: `may-${run}` },
    });
    const [now, later] = await Promise.all([
      prisma.commissionPlan.create({ data: { name: `Now ${run}`, type: 'CPA', cpaCents: 5000 } }),
      prisma.commissionPlan.create({
        data: {
          name: `Later ${run}`,
          type: 'REVSHARE',
          revSharePercent: '12.5',
          revShareScope: 'ALL_PURCHASES',
        },
      }),
    ]);
    planIds.push(now.id, later.id);
    const switchAt = new Date(Date.now() + 10 * 86_400_000);
    await prisma.planAssignment.create({
      data: {
        planId: now.id,
        campaignId: campaign.id,
        effectiveFrom: new Date(Date.now() - 86_400_000),
        effectiveTo: switchAt,
      },
    });
    await prisma.planAssignment.create({
      data: { planId: later.id, campaignId: campaign.id, effectiveFrom: switchAt },
    });

    const res = await partner.request('/api/affiliate/campaigns');
    expect(res.status).toBe(200);
    const c = res.body.campaigns.find((x: { id: string }) => x.id === campaign.id);
    expect(c.ownPlan).toBe(true);
    expect(c.status).toBe('PAUSED');
    expect(c.plans.current).toMatchObject({ name: `Now ${run}` });
    expect(c.plans.current.headline).toMatch(/\$50\.00/);
    expect(c.plans.upcoming).toHaveLength(1);
    expect(c.plans.upcoming[0]).toMatchObject({ name: `Later ${run}`, from: switchAt.toISOString() });
    expect(c.plans.upcoming[0].headline).toMatch(/12\.5%/);
    expect(res.body.withoutCampaign.plans.current?.name).not.toBe(`Now ${run}`);
  });
});

describe('link analytics', () => {
  it('breaks a partner’s clicks down, decodes UTM values, and keeps other partners out', async () => {
    const link = await prisma.shortLink.create({ data: { affiliateId: me.id, code: `a${run}`, params: {} } });
    await prisma.click.createMany({
      data: [
        {
          affiliateId: me.id,
          shortLinkId: link.id,
          country: 'DE',
          device: 'mobile',
          landingUrl: 'https://www.fundedbeyond.test/?utm_source=news%20letter',
        },
        {
          affiliateId: me.id,
          shortLinkId: link.id,
          country: 'DE',
          device: 'desktop',
          referrer: 'https://www.youtube.com/watch?v=1',
        },
        { affiliateId: me.id, shortLinkId: link.id, country: 'FR', isBot: true },
      ],
    });
    const country = await partner.request(`/api/affiliate/links/analytics?shortLink=${link.id}&by=country`);
    expect(country.status).toBe(200);
    expect(country.body.totals).toMatchObject({ clicks: 2, bots: 1 });
    expect(country.body.breakdown.rows).toEqual([expect.objectContaining({ value: 'DE', clicks: 2 })]);
    expect(country.body.series.reduce((n: number, d: { clicks: number }) => n + d.clicks, 0)).toBe(2);
    expect(country.body.latest).toHaveLength(3);
    const utm = await partner.request(`/api/affiliate/links/analytics?shortLink=${link.id}&by=utm_source`);
    expect(utm.body.breakdown.rows.map((r: { value: string }) => r.value).sort()).toEqual([
      '',
      'news letter',
    ]);
    const ref = await partner.request(`/api/affiliate/links/analytics?shortLink=${link.id}&by=referrer`);
    expect(ref.body.breakdown.rows.map((r: { value: string }) => r.value)).toContain('www.youtube.com');
    expect((await other.request(`/api/affiliate/links/analytics?shortLink=${link.id}`)).status).toBe(404);
    expect((await partner.request('/api/affiliate/links/analytics?by=password')).status).toBe(400);
    expect(
      (await partner.request('/api/affiliate/links/analytics?from=2020-01-01&to=2026-12-31')).status,
    ).toBe(400);
  });
});

describe('partners’ own tracking domains', () => {
  const domain = `go.p${run}.example.org`;

  it('is off until the programme turns it on', async () => {
    expect((await partner.request('/api/affiliate/domain')).body.enabled).toBe(false);
    expect((await partner.request('/api/affiliate/domain', { json: { domain } })).status).toBe(403);
    const on = await admin.request('/api/admin/links/settings', {
      method: 'PUT',
      json: { partnerDomainsEnabled: true },
    });
    expect(on.status).toBe(200);
  });

  it('refuses internal names and the programme’s own domains', async () => {
    for (const bad of ['localhost', '192.168.1.10', 'go.site.test']) {
      const res = await partner.request('/api/affiliate/domain', { json: { domain: bad } });
      expect(res.status).toBe(400);
    }
    // An allowed landing host, a name under it, and its parent all belong to the programme
    for (const ours of ['checkout.fb-test.org', 'pay.checkout.fb-test.org', 'fb-test.org']) {
      const res = await partner.request('/api/affiliate/domain', { json: { domain: ours } });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/belongs to the programme/);
    }
  });

  it('adds one domain per partner with the DNS records to create, and one partner per domain', async () => {
    const res = await partner.request('/api/affiliate/domain', {
      json: { domain: `https://${domain.toUpperCase()}/` },
    });
    expect(res.status).toBe(201);
    expect(res.body.domain).toMatchObject({ domain, status: 'PENDING' });
    expect(res.body.domain.record.name).toBe(`_fb-verify.${domain}`);
    expect(res.body.domain.record.value).toMatch(/^fb-verify=[a-f0-9]{32}$/);
    expect((await partner.request('/api/affiliate/domain', { json: { domain: `x.${domain}` } })).status).toBe(
      409,
    );
    expect((await other.request('/api/affiliate/domain', { json: { domain } })).status).toBe(409);
  });

  it('uses the domain in the partner’s links once staff activate it, and keeps it when turned off', async () => {
    const before = await partner.request('/api/affiliate/links');
    expect(before.body.trackerUrl).not.toContain(domain);
    const row = await prisma.partnerDomain.findUniqueOrThrow({ where: { domain } });
    expect(
      (
        await marketing.request(`/api/admin/links/domains/${row.id}`, {
          method: 'PATCH',
          json: { action: 'activate' },
        })
      ).status,
    ).toBe(403);
    const act = await admin.request(`/api/admin/links/domains/${row.id}`, {
      method: 'PATCH',
      json: { action: 'activate' },
    });
    expect(act.body.status).toBe('ACTIVE');
    const after = await partner.request('/api/affiliate/links');
    expect(after.body.trackerUrl).toBe(`https://${domain}`);
    expect(after.body.defaultLink).toBe(`https://${domain}/r/${me.referralCode}`);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'partner_domain.activate', objectId: me.id },
    });
    expect(audit).not.toBeNull();

    await admin.request(`/api/admin/links/domains/${row.id}`, {
      method: 'PATCH',
      json: { action: 'disable' },
    });
    expect((await partner.request('/api/affiliate/links')).body.trackerUrl).not.toContain(domain);
    // A domain the programme turned off cannot be removed and added again by the partner
    expect((await partner.request('/api/affiliate/domain', { method: 'DELETE' })).status).toBe(409);
    expect((await admin.request(`/api/admin/links/domains/${row.id}`, { method: 'DELETE' })).status).toBe(
      200,
    );
  });
});

describe('brand link settings', () => {
  it('checks the tracking domain and hosts, and records the change', async () => {
    const bad = await admin.request('/api/admin/links/settings', {
      method: 'PUT',
      json: { trackingDomain: 'localhost' },
    });
    expect(bad.status).toBe(400);
    const badHost = await admin.request('/api/admin/links/settings', {
      method: 'PUT',
      json: { allowedRedirectHosts: ['ok.example.org', 'not a host'] },
    });
    expect(badHost.status).toBe(400);
    const ok = await admin.request('/api/admin/links/settings', {
      method: 'PUT',
      json: { allowedRedirectHosts: ['*.Checkout.Example.org', 'checkout.example.org'] },
    });
    expect(ok.status).toBe(200);
    const b = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
    expect(b.allowedRedirectHosts).toEqual(['*.checkout.example.org', 'checkout.example.org']);
  });
});
