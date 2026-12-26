/**
 * The tracker against the real database (DATABASE_URL). Calls the app in-process; no server.
 */
import { randomBytes } from 'node:crypto';
import { type Brand, createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import { friendKeyContext, readFriendLink } from '@fb/shared/friend-tokens';
import { encryptSecret } from '@fb/shared/secret-box';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { TrackerConfig } from '../src/config';
import { ImpressionCounter } from '../src/impressions';

const prisma = createPrismaClient();
const LANDING = 'https://www.fundedbeyond.test/';
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

const config: TrackerConfig = {
  port: 0,
  production: false,
  devLanding: true,
  ipHashSecret: randomBytes(32).toString('hex'),
  countryHeader: 'cf-ipcountry',
  defaultLandingUrl: 'https://unused.test/',
  clientIp: { trustedHeaders: [], trustedProxies: [] },
  dataCentreRanges: [],
  settingsCacheMs: 0,
};
const app = createApp({ prisma, config, brandTtlMs: 0 });

const users: string[] = [];
let saved: Brand;
let code = '';
let affiliateId = '';

async function makeAffiliate(status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE') {
  const user = await prisma.user.create({
    data: {
      email: `trk.${Date.now()}.${randomBytes(3).toString('hex')}@fb.test`,
      name: 'Tracker test',
      role: 'AFFILIATE',
      status,
    },
  });
  users.push(user.id);
  return prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      referralCode: `TRK${randomBytes(4).toString('hex').toUpperCase()}`,
      payoutDetails: {},
    },
  });
}

const randomIp = () => `198.51.${1 + Math.floor(Math.random() * 254)}.${1 + Math.floor(Math.random() * 254)}`;

/** A click through the tracker, as a browser at `ip` would make it. */
function click(path: string, opts: { ip?: string; headers?: Record<string, string>; method?: string } = {}) {
  return app.request(
    path,
    { method: opts.method ?? 'GET', headers: { 'user-agent': CHROME, ...opts.headers } },
    { incoming: { socket: { remoteAddress: opts.ip ?? randomIp() } } } as never,
  );
}

const location = (res: Response) => new URL(res.headers.get('location') ?? '');
const cookies = (res: Response) =>
  Object.fromEntries(
    res.headers.getSetCookie().map((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      return [pair.slice(0, i), { value: pair.slice(i + 1), raw: c }];
    }),
  );

beforeAll(async () => {
  saved = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
  const a = await makeAffiliate();
  code = a.referralCode;
  affiliateId = a.id;
});

beforeEach(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: {
      landingUrl: LANDING,
      allowedRedirectHosts: ['checkout.fundedbeyond.test'],
      attributionModel: 'LAST_CLICK',
      attributionWindowDays: 60,
      duplicateClickMinutes: 30,
    },
  });
});

afterAll(async () => {
  const { landingUrl, allowedRedirectHosts, attributionModel, attributionWindowDays, duplicateClickMinutes } =
    saved;
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: {
      landingUrl,
      allowedRedirectHosts,
      attributionModel,
      attributionWindowDays,
      duplicateClickMinutes,
    },
  });
  await prisma.user.deleteMany({ where: { id: { in: users } } }); // cascades to affiliates, clicks, campaigns
  await prisma.$disconnect();
});

describe('GET /r/:code', () => {
  it('records the click, sets cookies and lands with the click ID (TRK-1..3)', async () => {
    const ip = randomIp();
    const res = await click(`/r/${code}?c=YouTube&s1=video-42&s2=%20top%20&utm_source=yt`, {
      ip,
      headers: { 'cf-ipcountry': 'gb', referer: 'https://youtube.com/watch?v=1' },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const to = location(res);
    expect(to.origin + to.pathname).toBe(LANDING);
    expect(to.searchParams.get('fbp_ref')).toBe(code);
    expect(to.searchParams.get('utm_source')).toBe('yt');
    expect(to.searchParams.has('s1')).toBe(false);

    const id = to.searchParams.get('fbp_cid')!;
    const row = await prisma.click.findUniqueOrThrow({ where: { id }, include: { campaign: true } });
    expect(row).toMatchObject({
      affiliateId,
      s1: 'video-42',
      s2: 'top',
      country: 'GB',
      device: 'desktop',
      os: 'Windows',
      browser: 'Chrome',
      isBot: false,
      isUnique: true,
      referrer: 'https://youtube.com/watch?v=1',
      ipPrefix: `${ip.split('.').slice(0, 3).join('.')}.0/24`,
    });
    expect(row.campaign?.key).toBe('youtube');
    expect(row.ipHash).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(ip); // no raw IP stored anywhere

    const set = cookies(res);
    expect(set.fbp_cid.value).toBe(id);
    expect(set.fbp_ref.value).toBe(code);
    expect(set.fbp_cid.raw).toMatch(/Max-Age=5184000/);
    expect(set.fbp_cid.raw).toMatch(/SameSite=Lax/);
  });

  it('sends unknown or inactive partners to the landing page without recording', async () => {
    const before = await prisma.click.count();
    const res = await click('/r/NO-SUCH-CODE?utm_campaign=x');
    expect(res.status).toBe(302);
    expect(location(res).toString()).toBe(`${LANDING}?utm_campaign=x`);
    expect(res.headers.getSetCookie()).toEqual([]);

    const inactive = await makeAffiliate('INACTIVE');
    const res2 = await click(`/r/${inactive.referralCode}`);
    expect(location(res2).searchParams.has('fbp_cid')).toBe(false);
    expect(await prisma.click.count()).toBe(before);
  });

  it('keeps the partner code when the database is away, though the click is not counted (step 5.3)', async () => {
    let down = false;
    const away = () => Promise.reject(new Error('the database is away'));
    // The models the tracker reads fail while `down`, as they would with Postgres stopped
    const flaky = new Proxy(prisma, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (!down || typeof key !== 'string' || key.startsWith('$')) return value;
        return new Proxy(value as object, { get: () => away });
      },
    });
    const visit = (a: ReturnType<typeof createApp>, path: string) =>
      a.request(path, { headers: { 'user-agent': CHROME } }, {
        incoming: { socket: { remoteAddress: randomIp() } },
      } as never);
    const { referralParam } = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });

    const warm = createApp({ prisma: flaky as never, config, brandTtlMs: 0 });
    expect(location(await visit(warm, `/r/${code}`)).searchParams.has('fbp_cid')).toBe(true);
    const before = await prisma.click.count();
    down = true;
    const res = await visit(warm, `/r/${code}`);
    expect(res.status).toBe(302);
    // The brand's own landing page and parameter, from the settings read before
    expect(`${location(res).origin}/`).toBe(LANDING);
    expect(location(res).searchParams.get(referralParam)).toBe(code);
    expect(location(res).searchParams.has('fbp_cid')).toBe(false);

    // A tracker that has read nothing yet still lands the visitor, with the code
    const cold = createApp({ prisma: flaky as never, config, brandTtlMs: 0 });
    const res2 = await visit(cold, `/r/${code}`);
    expect(location(res2).origin).toBe('https://unused.test');
    expect(location(res2).searchParams.get('fbp_ref')).toBe(code);
    down = false;
    expect(await prisma.click.count()).toBe(before);
  });

  it('follows deep links only to allowed hosts (no open redirect)', async () => {
    const ok = await click(
      `/r/${code}?url=${encodeURIComponent('https://checkout.fundedbeyond.test/buy?plan=100k')}`,
    );
    expect(location(ok).host).toBe('checkout.fundedbeyond.test');
    expect(location(ok).searchParams.get('plan')).toBe('100k');
    expect(location(ok).searchParams.has('fbp_cid')).toBe(true);

    const evil = await click(`/r/${code}?url=${encodeURIComponent('https://evil.test/phish')}`);
    expect(location(evil).host).toBe('www.fundedbeyond.test');
  });

  it('marks repeat clicks from the same visitor as not unique (TRK-8)', async () => {
    const ip = randomIp();
    const first = await click(`/r/${code}?c=dupes`, { ip });
    const second = await click(`/r/${code}?c=dupes`, { ip });
    const other = await click(`/r/${code}?c=other-campaign`, { ip });
    const unique = async (res: Response) =>
      (await prisma.click.findUniqueOrThrow({ where: { id: location(res).searchParams.get('fbp_cid')! } }))
        .isUnique;
    expect(await unique(first)).toBe(true);
    expect(await unique(second)).toBe(false);
    expect(await unique(other)).toBe(true);
  });

  it('records bots without a click ID or cookies', async () => {
    const res = await click(`/r/${code}?c=bot-test`, { headers: { 'user-agent': 'curl/8.9.1' } });
    const to = location(res);
    expect(to.searchParams.has('fbp_cid')).toBe(false);
    expect(to.searchParams.get('fbp_ref')).toBe(code);
    expect(res.headers.getSetCookie()).toEqual([]);
    const row = await prisma.click.findFirstOrThrow({
      where: { affiliateId },
      orderBy: { createdAt: 'desc' },
    });
    expect(row).toMatchObject({ isBot: true, device: 'bot', campaignId: null });
    expect(row.botReason).toMatch(/curl/);
  });

  it('does not record prefetches or HEAD requests', async () => {
    const before = await prisma.click.count({ where: { affiliateId } });
    expect((await click(`/r/${code}`, { headers: { 'sec-purpose': 'prefetch' } })).status).toBe(503);
    expect((await click(`/r/${code}`, { method: 'HEAD' })).status).toBe(302);
    expect(await prisma.click.count({ where: { affiliateId } })).toBe(before);
  });

  it('applies the attribution model: last click replaces, first click keeps (TRK-5)', async () => {
    const other = await makeAffiliate();
    const first = await click(`/r/${code}`);
    const firstId = location(first).searchParams.get('fbp_cid')!;
    const cookie = `fbp_cid=${firstId}; fbp_ref=${code}`;

    const last = await click(`/r/${other.referralCode}`, { headers: { cookie } });
    expect(location(last).searchParams.get('fbp_ref')).toBe(other.referralCode);
    expect(cookies(last).fbp_cid.value).not.toBe(firstId);

    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { attributionModel: 'FIRST_CLICK' } });
    const kept = await click(`/r/${other.referralCode}`, { headers: { cookie } });
    expect(location(kept).searchParams.get('fbp_cid')).toBe(firstId);
    expect(location(kept).searchParams.get('fbp_ref')).toBe(code);
    // The second click is still recorded for the other partner's reports
    expect(await prisma.click.count({ where: { affiliateId: other.id } })).toBe(2);

    // An expired earlier click does not count
    await prisma.click.update({
      where: { id: firstId },
      data: { createdAt: new Date(Date.now() - 61 * 86_400_000) },
    });
    const fresh = await click(`/r/${other.referralCode}`, { headers: { cookie } });
    expect(location(fresh).searchParams.get('fbp_ref')).toBe(other.referralCode);
  });

  it('stores a valid creative and ignores an unknown one', async () => {
    const resource = await prisma.creative.create({
      data: { name: 'Banner 300x250', kind: 'BANNER', externalUrl: 'https://cdn.test/b.png' },
    });
    try {
      const res = await click(`/r/${code}?cr=${resource.id}`);
      const row = await prisma.click.findUniqueOrThrow({
        where: { id: location(res).searchParams.get('fbp_cid')! },
      });
      expect(row.creativeId).toBe(resource.id);
      const res2 = await click(`/r/${code}?cr=nope`);
      const row2 = await prisma.click.findUniqueOrThrow({
        where: { id: location(res2).searchParams.get('fbp_cid')! },
      });
      expect(row2.creativeId).toBeNull();
    } finally {
      await prisma.creative.delete({ where: { id: resource.id } });
    }
  });
});

describe('platform registration hand-off (connector settings)', () => {
  const made: string[] = [];
  afterAll(async () => {
    await prisma.connector.deleteMany({ where: { id: { in: made } } });
  });

  it('sends direct registration links with the platform parameters', async () => {
    const tag = randomBytes(3).toString('hex');
    const conn = await prisma.connector.create({
      data: {
        platform: 'match_trader',
        name: `MT test ${tag}`,
        environment: 'SIMULATOR',
        settings: {
          registration: {
            hosts: ['register.fundedbeyond.test'],
            params: { cid: '{click_id}', aff: '{ref}', utm_campaign: '{campaign}', utm_term: '{s1}' },
          },
        },
      },
    });
    made.push(conn.id);
    // An unknown platform and a disabled connector are ignored, not fatal
    made.push(
      (
        await prisma.connector.create({
          data: { platform: 'not_built_yet', name: `x ${tag}`, environment: 'LIVE' },
        })
      ).id,
      (
        await prisma.connector.create({
          data: {
            platform: 'match_trader',
            name: `off ${tag}`,
            environment: 'LIVE',
            status: 'DISABLED',
            settings: { registration: { hosts: ['off.fundedbeyond.test'], params: { x: '{ref}' } } },
          },
        })
      ).id,
    );

    const target = encodeURIComponent('https://register.fundedbeyond.test/sign-up?lang=en');
    const res = await click(`/r/${code}?c=yt&s1=v1&url=${target}`);
    const to = location(res);
    expect(to.host).toBe('register.fundedbeyond.test');
    expect(to.searchParams.get('lang')).toBe('en');
    expect(to.searchParams.get('aff')).toBe(code);
    expect(to.searchParams.get('utm_campaign')).toBe('yt');
    expect(to.searchParams.get('utm_term')).toBe('v1');
    expect(to.searchParams.has('fbp_cid')).toBe(false);
    const row = await prisma.click.findUniqueOrThrow({ where: { id: to.searchParams.get('cid') ?? '' } });
    expect(row.affiliateId).toBe(affiliateId);
    expect(cookies(res).fbp_cid.value).toBe(row.id);

    // The disabled connector's host is not a registration page (nor an allowed deep link)
    const off = await click(`/r/${code}?url=${encodeURIComponent('https://off.fundedbeyond.test/')}`);
    expect(location(off).host).toBe('www.fundedbeyond.test');

    // The site script gets the same rule
    const js = await (await app.request('/t.js')).text();
    expect(js).toContain('"hosts":["register.fundedbeyond.test"]');
    expect(js).not.toContain('off.fundedbeyond.test');
  });
});

describe('GET /s/:code (short links, PRT-4)', () => {
  it('records the click with the stored campaign, sub-IDs and landing page', async () => {
    const campaign = await prisma.campaign.create({ data: { affiliateId, key: 'tiktok', name: 'tiktok' } });
    const link = await prisma.shortLink.create({
      data: {
        affiliateId,
        code: `Sx${randomBytes(3).toString('hex')}`,
        campaignId: campaign.id,
        params: { s1: 'bio', url: 'https://checkout.fundedbeyond.test/buy' },
      },
    });
    const res = await click(`/s/${link.code}?utm_source=tt&s2=extra`);
    expect(res.status).toBe(302);
    const to = location(res);
    expect(to.host).toBe('checkout.fundedbeyond.test');
    expect(to.searchParams.get('utm_source')).toBe('tt');
    const row = await prisma.click.findUniqueOrThrow({ where: { id: to.searchParams.get('fbp_cid') ?? '' } });
    expect(row).toMatchObject({
      affiliateId,
      campaignId: campaign.id,
      shortLinkId: link.id,
      s1: 'bio',
      s2: 'extra',
    });
  });

  it('sends unknown, malformed or switched-off links to the landing page without recording', async () => {
    const off = await prisma.shortLink.create({
      data: { affiliateId, code: `Of${randomBytes(3).toString('hex')}`, params: {}, isActive: false },
    });
    const before = await prisma.click.count({ where: { affiliateId } });
    for (const path of [`/s/${off.code}`, '/s/Nope0000', '/s/a$b']) {
      const res = await click(path);
      expect(res.status).toBe(302);
      expect(location(res).toString()).toBe(LANDING);
    }
    expect(await prisma.click.count({ where: { affiliateId } })).toBe(before);
  });
});

describe('POST /c (direct links, PRT-4)', () => {
  const ORIGIN = 'https://www.fundedbeyond.test';
  const post = (body: unknown, origin: string | null = ORIGIN) =>
    app.request(
      '/c',
      {
        method: 'POST',
        headers: { 'user-agent': CHROME, 'content-type': 'text/plain', ...(origin && { origin }) },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      },
      { incoming: { socket: { remoteAddress: randomIp() } } } as never,
    );

  it('records a click from a page on the brand’s site and returns the click ID', async () => {
    const res = await post({
      ref: code,
      page: `${ORIGIN}/challenges?fbp_ref=${code}`,
      c: 'Insta',
      s1: 'story',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const body = (await res.json()) as { clickId: string; ref: string; days: number };
    expect(body).toMatchObject({ ref: code, days: 60 });
    const row = await prisma.click.findUniqueOrThrow({
      where: { id: body.clickId },
      include: { campaign: true },
    });
    expect(row).toMatchObject({ affiliateId, s1: 'story' });
    expect(row.campaign?.key).toBe('insta');
  });

  it('refuses other sites, and pages that are not on the calling site', async () => {
    expect((await post({ ref: code, page: 'https://evil.test/' }, 'https://evil.test')).status).toBe(403);
    expect((await post({ ref: code, page: `${ORIGIN}/` }, null)).status).toBe(403);
    // Allowed origin, but the page claims another allowed host
    expect((await post({ ref: code, page: 'https://checkout.fundedbeyond.test/' })).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
    expect((await post({ ref: code, page: `${ORIGIN}/`, pad: 'x'.repeat(5000) })).status).toBe(413);
    // A body without a length that never ends is cut off at 4 KB, not read to the end (step 5.2)
    const endless = new ReadableStream({
      pull(ctl) {
        ctl.enqueue(new TextEncoder().encode('x'.repeat(1024)));
      },
    });
    const cut = await app.request(
      '/c',
      {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'text/plain' },
        body: endless,
        duplex: 'half',
      } as RequestInit,
      { incoming: { socket: { remoteAddress: randomIp() } } } as never,
    );
    expect(cut.status).toBe(413);
  });

  it('records nothing for an unknown or inactive partner', async () => {
    const inactive = await makeAffiliate('INACTIVE');
    for (const ref of ['NOPE1234', inactive.referralCode]) {
      const res = await post({ ref, page: `${ORIGIN}/` });
      expect(await res.json()).toEqual({ clickId: null });
    }
    expect(await prisma.click.count({ where: { affiliateId: inactive.id } })).toBe(0);
  });
});

describe('rate limit (SEC-6)', () => {
  it('stops recording clicks from an IP over the limit, but still sends the visitor on', async () => {
    const limited = createApp({ prisma, config: { ...config, clicksPerMinute: 2 }, brandTtlMs: 0 });
    const ip = randomIp();
    const go = () =>
      limited.request(`/r/${code}`, { headers: { 'user-agent': CHROME } }, {
        incoming: { socket: { remoteAddress: ip } },
      } as never);
    const before = await prisma.click.count({ where: { affiliateId } });
    const responses = [await go(), await go(), await go()];
    expect(responses.map((r) => r.status)).toEqual([302, 302, 302]);
    const ids = responses.map((r) => location(r).searchParams.get('fbp_cid'));
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBeTruthy();
    // Over the limit: lands with the partner code, but no click ID and no cookies
    expect(ids[2]).toBeNull();
    expect(location(responses[2]).searchParams.get('fbp_ref')).toBe(code);
    expect(responses[2].headers.getSetCookie()).toEqual([]);
    expect(await prisma.click.count({ where: { affiliateId } })).toBe(before + 2);
    // Another visitor is not affected
    expect(location(await click(`/r/${code}`)).searchParams.get('fbp_cid')).toBeTruthy();
  });
});

describe('other routes', () => {
  it('answers only on the addresses SECURITY.md lists (step 5.2)', () => {
    // A new address must be added here and to docs/SECURITY.md: who may call it, what it
    // reveals, its limit and its test
    const routes = [
      ...new Set(app.routes.filter((r) => r.method !== 'ALL').map((r) => `${r.method} ${r.path}`)),
    ];
    expect(routes.sort()).toEqual(
      [
        'GET /',
        'GET /_dev/landing',
        'GET /_domains/check',
        'GET /f/:code',
        'GET /health',
        'GET /i/:code',
        'GET /o/:offer/:code',
        'GET /r/:code',
        'GET /s/:code',
        'GET /t.js',
        'POST /c',
      ].sort(),
    );
  });

  it('every answer says nosniff and may not be framed, redirects included (step 5.2)', async () => {
    for (const res of [
      await app.request('/t.js'),
      await app.request('/health'),
      await app.request('/r/NO-SUCH-CODE'),
      await app.request('/i/NO-SUCH-CODE'),
      await app.request('/nowhere'),
    ]) {
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      // Websites load the script and the pixel: nothing may stop that
      expect(res.headers.get('cross-origin-resource-policy') ?? 'cross-origin').toBe('cross-origin');
    }
  });

  it('serves the site script with the attribution window', async () => {
    const res = await app.request('/t.js');
    expect(res.headers.get('content-type')).toContain('javascript');
    const js = await res.text();
    expect(js).toContain('"days":60');
    expect(js).toContain('window.FundedBeyondPartners');
  });

  it('uses the brand’s own link parameter, and still reads the old ones (BEY-2)', async () => {
    await prisma.brand.update({
      where: { id: DEFAULT_BRAND_ID },
      data: { referralParam: 'partner', oldReferralParams: ['ref'] },
    });
    try {
      const js = await (await app.request('/t.js')).text();
      expect(js).toContain('"refParams":["partner","ref","fbp_ref"]');
      const to = location(await click(`/r/${code}`));
      expect(to.searchParams.get('partner')).toBe(code);
      expect(to.searchParams.get('fbp_cid')).toBeTruthy();
      expect(to.searchParams.has('fbp_ref')).toBe(false);
    } finally {
      await prisma.brand.update({
        where: { id: DEFAULT_BRAND_ID },
        data: { referralParam: saved.referralParam, oldReferralParams: saved.oldReferralParams },
      });
    }
  });

  it('reports health', async () => {
    expect(await (await app.request('/health')).json()).toEqual({ ok: true, service: 'tracker' });
  });
});

describe('partners’ own tracking domains and UTM on short links (P2 step 2.9)', () => {
  const host = `go.trk-${randomBytes(3).toString('hex')}.example.org`;
  let domainId = '';
  beforeAll(async () => {
    const d = await prisma.partnerDomain.create({
      data: { affiliateId, domain: host, verifyToken: 'x', status: 'PENDING' },
    });
    domainId = d.id;
  });
  afterAll(async () => {
    await prisma.partnerDomain.deleteMany({ where: { id: domainId } });
  });

  it('only answers the certificate check for active partner domains', async () => {
    expect((await app.request(`/_domains/check?domain=${host}`)).status).toBe(404);
    await prisma.partnerDomain.update({ where: { id: domainId }, data: { status: 'ACTIVE' } });
    expect((await app.request(`/_domains/check?domain=${host.toUpperCase()}`)).status).toBe(200);
    expect((await app.request('/_domains/check?domain=evil.example.org')).status).toBe(404);
    expect((await app.request('/_domains/check')).status).toBe(404);
  });

  it('treats the root of an active domain as the partner’s link, cookies for that host only', async () => {
    await prisma.partnerDomain.update({ where: { id: domainId }, data: { status: 'ACTIVE' } });
    const res = await click('/?s1=fb-ads&utm_source=yt', { headers: { host } });
    expect(res.status).toBe(302);
    const to = location(res);
    expect(to.searchParams.get('fbp_ref')).toBe(code);
    expect(to.searchParams.get('utm_source')).toBe('yt');
    const row = await prisma.click.findUniqueOrThrow({ where: { id: to.searchParams.get('fbp_cid')! } });
    expect(row.affiliateId).toBe(affiliateId);
    expect(row.s1).toBe('fb-ads');
    expect(cookies(res).fbp_cid).toBeDefined();
    expect(cookies(res).fbp_cid?.raw).not.toMatch(/domain=/i);
  });

  it('credits the domain’s partner for any /r/ code on it, and nothing when the domain is off', async () => {
    const other = await makeAffiliate();
    await prisma.partnerDomain.update({ where: { id: domainId }, data: { status: 'ACTIVE' } });
    const res = await click(`/r/${other.referralCode}`, { headers: { host } });
    expect(location(res).searchParams.get('fbp_ref')).toBe(code);
    await prisma.partnerDomain.update({ where: { id: domainId }, data: { status: 'DISABLED' } });
    expect((await click('/', { headers: { host } })).status).toBe(404);
    const elsewhere = await click(`/r/${other.referralCode}`, { headers: { host } });
    expect(location(elsewhere).searchParams.get('fbp_ref')).toBe(other.referralCode);
  });

  it('follows only the domain partner’s short links on their domain, and passes saved UTM values', async () => {
    await prisma.partnerDomain.update({ where: { id: domainId }, data: { status: 'ACTIVE' } });
    const mine = await prisma.shortLink.create({
      data: {
        affiliateId,
        code: `m${randomBytes(4).toString('hex')}`,
        params: { s2: 'x', utm_source: 'newsletter', utm_campaign: 'may' },
      },
    });
    const other = await makeAffiliate();
    const theirs = await prisma.shortLink.create({
      data: { affiliateId: other.id, code: `t${randomBytes(4).toString('hex')}`, params: {} },
    });
    const res = await click(`/s/${mine.code}`, { headers: { host } });
    const to = location(res);
    expect(to.searchParams.get('fbp_ref')).toBe(code);
    expect(to.searchParams.get('utm_source')).toBe('newsletter');
    expect(to.searchParams.get('utm_campaign')).toBe('may');
    const blocked = await click(`/s/${theirs.code}`, { headers: { host } });
    expect(location(blocked).searchParams.get('fbp_ref')).toBeNull();
    // On the brand's own address the other partner's short link works as usual
    expect(location(await click(`/s/${theirs.code}`)).searchParams.get('fbp_ref')).toBe(other.referralCode);
  });
});

describe('smart links (TRK-11)', () => {
  let smartId = '';
  let smartCode = '';
  let pageId = '';
  let otherId = '';

  const FIREFOX_PHONE = 'Mozilla/5.0 (Android 15; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0';

  beforeAll(async () => {
    otherId = (await makeAffiliate()).id;
    const page = await prisma.landingPage.create({
      data: { name: 'Tracker test DE', url: `${LANDING}de?lang=de` },
    });
    pageId = page.id;
    smartCode = `sm${randomBytes(4).toString('hex')}`;
    const made = await prisma.smartLink.create({
      data: {
        code: smartCode,
        name: 'Tracker test',
        rules: {
          create: [
            {
              position: 0,
              countries: ['DE', 'AT'],
              devices: ['mobile'],
              targets: { create: [{ position: 0, url: `${LANDING}de-phone` }] },
            },
            {
              position: 1,
              countries: ['DE', 'AT'],
              targets: { create: [{ position: 0, landingPageId: page.id }] },
            },
            { position: 2, languages: ['ar'], targets: { create: [{ position: 0, url: `${LANDING}ar` }] } },
            {
              position: 3,
              countries: ['FR'],
              targets: { create: [{ position: 0, url: 'https://evil.example.org/' }] },
            },
            {
              position: 4,
              countries: ['GB', 'FR'],
              targets: {
                create: [
                  { position: 0, url: `${LANDING}a`, weight: 1 },
                  { position: 1, url: `${LANDING}b`, weight: 1 },
                ],
              },
            },
          ],
        },
      },
    });
    smartId = made.id;
  });
  afterAll(async () => {
    await prisma.smartLink.deleteMany({ where: { id: smartId } });
    await prisma.landingPage.deleteMany({ where: { id: pageId } });
  });

  const visit = (h: Record<string, string>, opts: { ip?: string; extra?: string } = {}) =>
    click(`/r/${code}?sl=${smartCode}${opts.extra ?? ''}`, { headers: h, ip: opts.ip });

  it('sends a visitor to the page of the first rule that matches, and records which', async () => {
    const phone = location(
      await visit(
        { 'cf-ipcountry': 'DE', 'user-agent': FIREFOX_PHONE, 'accept-language': 'de-DE,en;q=0.5' },
        { extra: '&utm_source=yt&s1=ad1' },
      ),
    );
    expect(phone.pathname).toBe('/de-phone');
    expect(phone.searchParams.get('utm_source')).toBe('yt');
    expect(phone.searchParams.get('sl')).toBeNull();
    const row = await prisma.click.findUniqueOrThrow({
      where: { id: phone.searchParams.get('fbp_cid') as string },
      include: { smartTarget: { include: { rule: true } } },
    });
    expect(row).toMatchObject({
      smartLinkId: smartId,
      language: 'de',
      country: 'DE',
      device: 'mobile',
      s1: 'ad1',
    });
    expect(row.smartTarget?.rule.position).toBe(0);

    const desk = location(await visit({ 'cf-ipcountry': 'AT' }));
    expect(desk.pathname).toBe('/de');
    expect(desk.searchParams.get('lang')).toBe('de');
    expect(location(await visit({ 'cf-ipcountry': 'AE', 'accept-language': 'ar' })).pathname).toBe('/ar');
  });

  it('uses the link’s own page when no rule matches, and leaves out hidden pages and other sites', async () => {
    const own = encodeURIComponent(`${LANDING}start`);
    const us = location(await visit({ 'cf-ipcountry': 'US' }, { extra: `&url=${own}` }));
    expect(us.pathname).toBe('/start');
    const row = await prisma.click.findUniqueOrThrow({
      where: { id: us.searchParams.get('fbp_cid') as string },
    });
    expect(row).toMatchObject({ smartLinkId: smartId, smartTargetId: null });
    // The rule for France only has a page on another site, so the next rule is used
    const fr = location(await visit({ 'cf-ipcountry': 'FR' }));
    expect(fr.hostname).toBe('www.fundedbeyond.test');
    expect(['/a', '/b']).toContain(fr.pathname);
    await prisma.landingPage.update({ where: { id: pageId }, data: { isActive: false } });
    expect(location(await visit({ 'cf-ipcountry': 'AT' })).pathname).toBe('/');
    await prisma.landingPage.update({ where: { id: pageId }, data: { isActive: true } });
  });

  it('splits visitors between pages, and gives the same visitor the same page', async () => {
    const seen: Record<string, number> = { '/a': 0, '/b': 0 };
    for (let i = 1; i <= 60; i++) {
      const ip = `203.0.${100 + (i % 2)}.${i}`;
      const first = location(await visit({ 'cf-ipcountry': 'GB' }, { ip })).pathname;
      if (i <= 10) expect(location(await visit({ 'cf-ipcountry': 'GB' }, { ip })).pathname).toBe(first);
      seen[first] += 1;
    }
    // 60 visitors at 50/50: fewer than 12 on one side happens about once in a million runs
    expect(Math.min(seen['/a'], seen['/b'])).toBeGreaterThanOrEqual(12);
  });

  it('works from a short link, and ignores one that is off or another partner’s', async () => {
    const short = await prisma.shortLink.create({
      data: { affiliateId, code: `k${randomBytes(4).toString('hex')}`, params: { sl: smartCode } },
    });
    const at = { headers: { 'cf-ipcountry': 'AT' } };
    expect(location(await click(`/s/${short.code}`, at)).pathname).toBe('/de');
    await prisma.smartLink.update({ where: { id: smartId }, data: { isActive: false } });
    expect(location(await click(`/s/${short.code}`, at)).pathname).toBe('/');
    await prisma.smartLink.update({ where: { id: smartId }, data: { isActive: true, affiliateId: otherId } });
    const to = location(await visit({ 'cf-ipcountry': 'AT' }));
    expect(to.pathname).toBe('/');
    const row = await prisma.click.findUniqueOrThrow({
      where: { id: to.searchParams.get('fbp_cid') as string },
    });
    expect(row.smartLinkId).toBeNull();
    await prisma.smartLink.update({ where: { id: smartId }, data: { affiliateId: null } });
  });
});

describe('banner views (TRK-12)', () => {
  let creativeId = '';
  const counter = new ImpressionCounter(prisma);
  const viewer = createApp({
    prisma,
    config: { ...config, viewsPerMinute: 5 },
    brandTtlMs: 0,
    impressions: counter,
  });
  const view = (path: string, opts: { ip?: string; headers?: Record<string, string> } = {}) =>
    viewer.request(path, { headers: { 'user-agent': CHROME, ...opts.headers } }, {
      incoming: { socket: { remoteAddress: opts.ip ?? randomIp() } },
    } as never);
  const rows = () =>
    prisma.impressionDay.findMany({ where: { affiliateId, creativeId }, orderBy: { country: 'asc' } });

  beforeAll(async () => {
    creativeId = (
      await prisma.creative.create({
        data: { name: 'Tracker test banner', kind: 'BANNER', externalUrl: 'https://cdn.example.org/b.png' },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.creative.deleteMany({ where: { id: creativeId } });
  });

  it('answers with an image, no cookie, and adds views up per day, campaign, s1 and country', async () => {
    const campaign = await prisma.campaign.create({ data: { affiliateId, key: 'views', name: 'Views' } });
    const url = `/i/${code}?cr=${creativeId}`;
    const res = await view(`${url}&c=views&s1=side`, { headers: { 'cf-ipcountry': 'DE' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/gif');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(res.headers.getSetCookie()).toEqual([]);
    expect((await res.arrayBuffer()).byteLength).toBe(43);
    await view(`${url}&c=views&s1=side`, { headers: { 'cf-ipcountry': 'DE' } });
    await view(`${url}&c=not-made-yet`, { headers: { 'cf-ipcountry': 'GB' } });
    expect(await rows()).toEqual([]);
    await counter.flush();
    await view(`${url}&c=views&s1=side`, { headers: { 'cf-ipcountry': 'DE' } });
    await counter.flush();
    const today = new Date().toISOString().slice(0, 10);
    expect(
      (await rows()).map((r) => [
        r.day.toISOString().slice(0, 10),
        r.country,
        r.campaignId,
        r.s1,
        r.impressions,
      ]),
    ).toEqual([
      [today, 'DE', campaign.id, 'side', 3],
      [today, 'GB', '', '', 1],
    ]);
    expect(await prisma.campaign.count({ where: { affiliateId, key: 'not-made-yet' } })).toBe(0);
  });

  it('counts a view on the day it is in the reports’ time zone (SET-1)', async () => {
    await prisma.impressionDay.deleteMany({ where: { affiliateId, creativeId } });
    // Never on the same calendar day as each other
    const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'];
    const dayIn = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
    try {
      for (const timeZone of zones) {
        await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { timeZone } });
        await view(`/i/${code}?cr=${creativeId}`, { headers: { 'cf-ipcountry': 'DE' } });
        await counter.flush();
      }
    } finally {
      await prisma.brand.update({
        where: { id: DEFAULT_BRAND_ID },
        data: { timeZone: saved.timeZone },
      });
    }
    expect((await rows()).map((r) => r.day.toISOString().slice(0, 10)).sort()).toEqual(
      zones.map(dayIn).sort(),
    );
    await prisma.impressionDay.deleteMany({ where: { affiliateId, creativeId } });
  });

  it('does not count bots, prefetches, unknown banners or partners, or a visitor over the limit', async () => {
    const total = async () => {
      await counter.flush();
      return (await rows()).reduce((s, r) => s + r.impressions, 0);
    };
    const before = await total();
    const url = `/i/${code}?cr=${creativeId}`;
    for (const res of [
      await view(url, { headers: { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' } }),
      await view(url, { headers: { 'sec-purpose': 'prefetch' } }),
      await view(`/i/${code}`),
      await view(`/i/${code}?cr=nope`),
      await view(`/i/NOBODY?cr=${creativeId}`),
    ])
      expect(res.headers.get('content-type')).toBe('image/gif');
    expect(await total()).toBe(before);
    const ip = randomIp();
    for (let i = 0; i < 9; i++) await view(url, { ip });
    expect(await total()).toBe(before + 5);
  });

  it('keeps counting when a banner was deleted before its views were written', async () => {
    const gone = await prisma.creative.create({
      data: { name: 'Tracker test gone', kind: 'BANNER', externalUrl: 'https://cdn.example.org/g.png' },
    });
    await view(`/i/${code}?cr=${gone.id}`);
    await view(`/i/${code}?cr=${creativeId}`, { headers: { 'cf-ipcountry': 'PT' } });
    await prisma.creative.delete({ where: { id: gone.id } });
    await counter.flush();
    expect((await rows()).find((r) => r.country === 'PT')?.impressions).toBe(1);
    expect(await prisma.impressionDay.count({ where: { creativeId: gone.id } })).toBe(0);
  });

  it('marks clicks on the embedded banner, and only those', async () => {
    const id = (res: Response) => location(res).searchParams.get('fbp_cid') as string;
    const banner = id(await click(`/r/${code}?cr=${creativeId}&bn=1`));
    const plain = id(await click(`/r/${code}?cr=${creativeId}`));
    const none = id(await click(`/r/${code}?bn=1`));
    const at = async (x: string) => (await prisma.click.findUniqueOrThrow({ where: { id: x } })).fromBanner;
    expect([await at(banner), await at(plain), await at(none)]).toEqual([true, false, false]);
  });
});

describe('GET /f/:code: refer a friend (RAF-1)', () => {
  const key = randomBytes(32).toString('base64url');
  const friendCode = `FR-${randomBytes(4).toString('hex').toUpperCase()}`;
  let memberId = '';
  let traderId = '';
  let before: Awaited<ReturnType<typeof prisma.friendProgram.findUnique>>;
  const program = (data: { enabled?: boolean; settings?: object }) =>
    prisma.friendProgram.update({ where: { brandId: DEFAULT_BRAND_ID }, data });

  beforeAll(async () => {
    before = await prisma.friendProgram.findUnique({ where: { brandId: DEFAULT_BRAND_ID } });
    const data = {
      enabled: true,
      settings: { linkDays: 10 },
      linkKeyEnc: encryptSecret(key, friendKeyContext(DEFAULT_BRAND_ID, 'link')),
    };
    await prisma.friendProgram.upsert({
      where: { brandId: DEFAULT_BRAND_ID },
      create: { brandId: DEFAULT_BRAND_ID, ...data },
      update: data,
    });
    const trader = await prisma.trader.create({
      data: { platform: 'trk_test', externalId: friendCode },
    });
    traderId = trader.id;
    memberId = (await prisma.friendMember.create({ data: { traderId, code: friendCode } })).id;
  });
  afterAll(async () => {
    await prisma.trader.delete({ where: { id: traderId } });
    if (before)
      await program({
        enabled: before.enabled,
        settings: before.settings as object,
        ...{ linkKeyEnc: before.linkKeyEnc },
      });
    else await prisma.friendProgram.delete({ where: { brandId: DEFAULT_BRAND_ID } });
  });
  const opens = async () =>
    (await prisma.friendOpenDay.findMany({ where: { memberId } })).reduce((s, r) => s + r.opens, 0);

  it('sends the friend on with a signed value, and records no partner click', async () => {
    const res = await click(`/f/${friendCode.toLowerCase()}?utm_source=chat&fbp_cid=forged`);
    expect(res.status).toBe(302);
    const to = location(res);
    expect(to.origin + to.pathname).toBe(LANDING);
    expect(to.searchParams.get('utm_source')).toBe('chat');
    expect(to.searchParams.has('fbp_cid')).toBe(false);
    const token = to.searchParams.get('fbp_friend') as string;
    expect(readFriendLink(token, key)).toMatchObject({ code: friendCode, valid: true });
    expect(Object.keys(cookies(res))).toEqual(['fbp_friend']);
    expect(cookies(res).fbp_friend?.raw).toContain(`Max-Age=${10 * 86_400}`);
    expect(await opens()).toBe(1);
  });

  it('counts people only, and goes where staff say', async () => {
    const n = await opens();
    await click(`/f/${friendCode}`, { headers: { 'user-agent': 'WhatsApp/2.23' } });
    expect((await click(`/f/${friendCode}`, { headers: { 'sec-purpose': 'prefetch' } })).status).toBe(503);
    await program({ settings: { landingUrl: 'https://checkout.fundedbeyond.test/invited' } });
    expect(location(await click(`/f/${friendCode}`)).pathname).toBe('/invited');
    expect(await opens()).toBe(n + 1);
    // Never to a website that is not ours
    await program({ settings: { landingUrl: 'https://elsewhere.test/' } });
    expect(location(await click(`/f/${friendCode}`)).origin).toBe(new URL(LANDING).origin);
    await program({ settings: {} });
  });

  it('lands without a value for unknown and blocked traders, and while it is off', async () => {
    const plain = async (c: string) => {
      const res = await click(`/f/${c}`);
      expect(res.status).toBe(302);
      expect(location(res).searchParams.has('fbp_friend')).toBe(false);
    };
    await plain('NOBODY-1');
    await plain('x%27;--');
    await prisma.friendMember.update({
      where: { id: memberId },
      data: { status: 'BLOCKED', blockedReason: 'x' },
    });
    await plain(friendCode);
    await prisma.friendMember.update({
      where: { id: memberId },
      data: { status: 'ACTIVE', blockedReason: null },
    });
    await program({ enabled: false });
    await plain(friendCode);
    const off = await (await app.request('/t.js')).text();
    expect(off).toContain('"friendDays":0');
    await program({ enabled: true });
    expect(await (await app.request('/t.js')).text()).toContain('"friendDays":30');
  });
});

describe('GET /o/:offer/:code: offer links (network mode, NET-2)', () => {
  const made: { advertisers: string[] } = { advertisers: [] };
  afterAll(async () => {
    await prisma.click.deleteMany({ where: { offer: { advertiserId: { in: made.advertisers } } } });
    await prisma.offer.deleteMany({ where: { advertiserId: { in: made.advertisers } } });
    await prisma.advertiser.deleteMany({ where: { id: { in: made.advertisers } } });
  });

  async function offerWith(data: Record<string, unknown> = {}) {
    const adv = await prisma.advertiser.create({
      data: { name: `Trk adv ${randomBytes(3).toString('hex')}`, status: 'active' },
    });
    made.advertisers.push(adv.id);
    return prisma.offer.create({
      data: {
        advertiserId: adv.id,
        name: 'Trk offer',
        status: 'ACTIVE',
        joining: 'OPEN',
        linkPattern: '{landing}?cid={click_id}&aff={partner_id}&s={sub1}&c={country}&l={lang}',
        fallbackUrl: 'https://fallback.example/',
        landingPages: {
          create: [
            { language: 'default', url: 'https://adv.example/en' },
            { language: 'es', url: 'https://adv.example/es?x=1' },
          ],
        },
        ...data,
      },
    });
  }

  it('sends the visitor to the landing page in their language, with the click and sub-IDs', async () => {
    const o = await offerWith();
    const res = await click(`/o/${o.id}/${code}?s1=a%26b`, {
      headers: { 'accept-language': 'es-MX,es;q=0.9', 'cf-ipcountry': 'MX' },
    });
    expect(res.status).toBe(302);
    const to = location(res);
    expect(`${to.origin}${to.pathname}`).toBe('https://adv.example/es');
    const clickId = to.searchParams.get('cid') as string;
    expect(to.searchParams.get('x')).toBe('1');
    expect(to.searchParams.get('aff')).toBe(code);
    expect(to.searchParams.get('s')).toBe('a&b');
    expect(to.searchParams.get('c')).toBe('MX');
    expect(to.searchParams.get('l')).toBe('es');
    // The click is recorded on the offer; no cookies for the brand's site
    const row = await prisma.click.findUniqueOrThrow({ where: { id: clickId } });
    expect(row).toMatchObject({ offerId: o.id, affiliateId, s1: 'a&b', country: 'MX' });
    expect(res.headers.getSetCookie()).toEqual([]);
    // Another language: the default page
    const en = location(await click(`/o/${o.id}/${code}`, { headers: { 'accept-language': 'fr' } }));
    expect(`${en.origin}${en.pathname}`).toBe('https://adv.example/en');
  });

  it('sends visitors to the fallback when the offer cannot take them, and records nothing', async () => {
    const before = await prisma.click.count({ where: { affiliateId } });
    const only = await offerWith({ countries: ['ES'] });
    expect(location(await click(`/o/${only.id}/${code}`, { headers: { 'cf-ipcountry': 'FR' } })).host).toBe(
      'fallback.example',
    );
    const priv = await offerWith({ visibility: 'PRIVATE' });
    expect(location(await click(`/o/${priv.id}/${code}`)).host).toBe('fallback.example');
    await prisma.offerAccess.create({ data: { offerId: priv.id, affiliateId } });
    expect(location(await click(`/o/${priv.id}/${code}`)).host).toBe('adv.example');
    const paused = await offerWith({ status: 'PAUSED', fallbackUrl: null });
    const page = await click(`/o/${paused.id}/${code}`);
    expect(page.status).toBe(404);
    expect(await page.text()).toMatch(/no está disponible/);
    const full = await offerWith({ dailyCap: 0 });
    expect(location(await click(`/o/${full.id}/${code}`)).host).toBe('fallback.example');
    expect((await click(`/o/nope/${code}`)).status).toBe(404);
    expect((await click(`/o/${only.id}/NOPE`, { headers: { 'cf-ipcountry': 'ES' } })).status).toBe(302);
    expect(await prisma.click.count({ where: { affiliateId } })).toBe(before + 1);
    await prisma.offerAccess.deleteMany({ where: { offerId: priv.id } });
  });
});
