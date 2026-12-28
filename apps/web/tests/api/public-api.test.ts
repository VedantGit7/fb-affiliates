/**
 * The public API through the running app (SPEC API-1, BEY-17): making keys (stored hashed, shown
 * once, only scopes one holds), every route against its contract, and everything that must be
 * refused: wrong, paused, revoked and expired keys, other people's data, missing scopes, addresses
 * not allowed, too many calls, and keys of people who lost their access.
 */
import { createHash, randomBytes } from 'node:crypto';
import { type RouteKey, routes } from '@fb/api-contract';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, setPartnerStatus } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
const source = `pub_${run}`;
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
const ALL_STAFF = [
  'reports:read',
  'partners:read',
  'partners:write',
  'traders:read',
  'sales:read',
  'commissions:read',
  'payments:read',
  'events:read',
  'promo_codes:read',
  'promo_codes:write',
];
const ALL_PARTNER = [
  'reports:read',
  'traders:read',
  'commissions:read',
  'payments:read',
  'links:read',
  'links:write',
  'promo_codes:read',
  'creatives:read',
  'leads:read',
];

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;
const pa = new TestClient();
const pb = new TestClient();
let staffKey = '';
let partnerKey = '';

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

const ADMIN_KEYS = '/api/admin/api-keys';
const OWN_KEYS = '/api/affiliate/api-keys';

async function make(client: TestClient, path: string, scopes: string[], extra: object = {}) {
  const r = await client.request(path, { json: { name: `k ${run}`, scopes, ...extra } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; key: string; prefix: string };
}

/** Calls the API as a program would: no cookie, no origin. */
async function call(
  path: string,
  key: string | null,
  init: { method?: string; json?: unknown; ip?: string; headers?: Record<string, string>; raw?: string } = {},
) {
  const body = init.raw ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined);
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method: init.method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: {
      'x-forwarded-for': init.ip ?? testIp(),
      ...(key && { authorization: `Bearer ${key}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...init.headers,
    },
    body,
  });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
}

beforeAll(async () => {
  admin = await signInStaff();
  [a, b] = await Promise.all([partner(), partner()]);
  await Promise.all([pa.signIn(a.email, a.password), pb.signIn(b.email, b.password)]);
  const campaign = await prisma.campaign.create({
    data: { affiliateId: a.affiliate.id, key: `api${run}`, name: 'Via API' },
  });
  const click = await prisma.click.create({
    data: {
      affiliateId: a.affiliate.id,
      campaignId: campaign.id,
      s1: 'x',
      country: 'GB',
      createdAt: at('2026-03-10', 9),
    },
  });
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${run}`, country: 'DE' };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${run}`,
      occurredAt: at('2026-03-10', 13),
      trader,
      attribution: { clickId: click.id },
      raw: {},
    },
    ctx,
    { now: at('2026-03-10', 14) },
  );
  await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `o-${run}`,
      orderId: `o-${run}`,
      occurredAt: at('2026-03-11', 12),
      trader,
      amountCents: 20_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: at('2026-03-11', 13) },
  );
  await refreshDailyStats(prisma, { range: { from: '2026-03-01', to: '2026-04-01' } });
  staffKey = (await make(admin.client, ADMIN_KEYS, ALL_STAFF, { rateLimit: 600 })).key;
  partnerKey = (await make(pa, OWN_KEYS, ALL_PARTNER)).key;
});

afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.coupon.deleteMany({ where: { code: { endsWith: run.toUpperCase() } } });
  await cleanup();
});

describe('keys', () => {
  it('are shown once and stored as a hash', async () => {
    const k = await make(admin.client, ADMIN_KEYS, ['reports:read'], {
      allowedIps: ['203.0.113.0/24'],
      expiresInDays: 30,
    });
    expect(k.key).toMatch(/^fbk_[A-Za-z0-9_-]{43}$/);
    const row = await prisma.apiKey.findUniqueOrThrow({ where: { id: k.id } });
    expect(row.keyHash).toBe(createHash('sha256').update(k.key).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(k.key);
    const list = await admin.client.request(ADMIN_KEYS);
    expect(JSON.stringify(list.body)).not.toContain(k.key);
    expect(JSON.stringify(list.body)).not.toContain(row.keyHash);
    const shown = list.body.keys.find((x: { id: string }) => x.id === k.id);
    expect(shown).toMatchObject({ state: 'ACTIVE', mine: true, allowedIps: ['203.0.113.0/24'] });
    const audit = await prisma.auditLog.findFirst({ where: { action: 'api_key.create', objectId: k.id } });
    expect(JSON.stringify(audit?.payload)).not.toContain(k.key);
  });

  it('only take scopes the person holds, sensible limits and real addresses', async () => {
    const bad = async (json: object) => {
      const r = await pa.request(OWN_KEYS, { json: { name: 'x', scopes: ['reports:read'], ...json } });
      expect(r.status).toBe(400);
      return r.body.error as string;
    };
    expect(await bad({ scopes: ['partners:write'] })).toMatch(/partners:write/);
    expect(await bad({ scopes: [] })).toMatch(/scope/i);
    expect(await bad({ name: ' ' })).toMatch(/name/i);
    expect(await bad({ rateLimit: 500 })).toMatch(/120/);
    expect(await bad({ allowedIps: ['10.0.0.300'] })).toMatch(/Not an IP/);
    expect(await bad({ allowedIps: ['0.0.0.0/0'] })).toMatch(/every address/);
    // An analyst reads but may not approve partners
    const analyst = await signInStaff('analyst');
    const offered = await analyst.client.request(ADMIN_KEYS);
    if (offered.status === 200)
      expect(offered.body.scopes.map((s: { key: string }) => s.key)).not.toContain('partners:write');
  });

  it('belong to their owner: others cannot rename, pause or use them up', async () => {
    const k = await make(pa, OWN_KEYS, ['reports:read']);
    expect(
      (await pb.request(`${OWN_KEYS}/${k.id}`, { method: 'PATCH', json: { name: 'mine' } })).status,
    ).toBe(404);
    expect((await pb.request(`${OWN_KEYS}/${k.id}`, { method: 'DELETE' })).status).toBe(404);
    expect(
      (await admin.client.request(`${ADMIN_KEYS}/${k.id}`, { method: 'PATCH', json: { name: 'x' } })).status,
    ).toBe(404);
    expect((await pb.request(OWN_KEYS)).body.keys).toEqual([]);
    // Staff who see every partner can revoke it, and it cannot be turned on again
    expect((await admin.client.request(`${ADMIN_KEYS}/${k.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call('/me', k.key)).status).toBe(401);
    expect(
      (await pa.request(`${OWN_KEYS}/${k.id}`, { method: 'PATCH', json: { isActive: true } })).status,
    ).toBe(404);
  });

  it('are out of reach for staff signed in as the partner', async () => {
    const { impersonationBlocks } = await import('../../src/lib/impersonation');
    expect(impersonationBlocks('POST', OWN_KEYS, false)).toBeTruthy();
    expect(impersonationBlocks('DELETE', `${OWN_KEYS}/x`, false)).toBeTruthy();
    expect(impersonationBlocks('GET', OWN_KEYS, false)).toBeNull();
  });
});

describe('refusals', () => {
  it('no key, a made-up key, a cookie instead of a key', async () => {
    const none = await call('/me', null);
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toBe('Bearer');
    expect(none.body).toEqual({ error: 'unauthorized', message: expect.any(String) });
    expect((await call('/me', 'nonsense')).status).toBe(401);
    // HEAD is a read like any other
    expect((await call('/admin/partners', null, { method: 'HEAD' })).status).toBe(401);
    expect((await call('/admin/partners', staffKey, { method: 'HEAD' })).status).toBe(200);
    expect((await call('/me', `fbk_${randomBytes(32).toString('base64url')}`)).status).toBe(401);
    expect((await admin.client.request('/api/v1/admin/partners')).status).toBe(401);
  });

  it('identity headers sent by the client mean nothing', async () => {
    const r = await call('/admin/partners', null, {
      headers: { 'x-user-id': admin.user.id, 'x-user-permissions': 'affiliates.view', 'x-api-key-id': 'x' },
    });
    expect(r.status).toBe(401);
    const only = (await make(pa, OWN_KEYS, ['reports:read'])).key;
    const up = await call('/partner/balance', only, {
      headers: { 'x-api-permissions': 'portal.payouts.view', 'x-user-id': b.user.id },
    });
    expect(up.status).toBe(403);
  });

  it('paused and expired keys', async () => {
    const k = await make(pa, OWN_KEYS, ['reports:read']);
    const path = `${OWN_KEYS}/${k.id}`;
    await pa.request(path, { method: 'PATCH', json: { isActive: false } });
    expect((await call('/me', k.key)).status).toBe(401);
    await pa.request(path, { method: 'PATCH', json: { isActive: true } });
    expect((await call('/me', k.key)).status).toBe(200);
    await prisma.apiKey.update({ where: { id: k.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const r = await call('/me', k.key);
    expect(r.status).toBe(401);
    expect(r.body.message).toMatch(/expired/);
  });

  it('the wrong kind of key, and a missing scope', async () => {
    expect((await call('/admin/partners', partnerKey)).body.error).toBe('forbidden');
    expect((await call('/partner/balance', staffKey)).body.error).toBe('forbidden');
    const k = await make(pa, OWN_KEYS, ['reports:read']);
    const r = await call('/partner/balance', k.key);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('insufficient_scope');
    // Lists behind the totals keep their own scope
    expect((await call('/partner/report-lists/clicks', k.key)).status).toBe(200);
    for (const list of ['signups', 'transactions', 'commissions', 'payments'])
      expect((await call(`/partner/report-lists/${list}`, k.key)).status, list).toBe(403);
    expect((await call('/partner/report-options', k.key)).body.lists).toEqual(['clicks']);
    // And reading is not writing
    const read = await make(pa, OWN_KEYS, ['links:read']);
    expect((await call('/partner/campaigns', read.key, { json: { key: `no${run}` } })).status).toBe(403);
  });

  it('an address that is not allowed', async () => {
    const k = await make(pa, OWN_KEYS, ['reports:read'], {
      allowedIps: ['198.51.100.0/28', '2001:db8::/32'],
    });
    expect((await call('/me', k.key, { ip: '198.51.100.7' })).status).toBe(200);
    expect((await call('/me', k.key, { ip: '2001:db8::1' })).status).toBe(200);
    const r = await call('/me', k.key, { ip: '198.51.100.99' });
    expect([r.status, r.body.error]).toEqual([403, 'ip_not_allowed']);
  });

  it('too many calls: 429 with the time to wait', async () => {
    const k = await make(pa, OWN_KEYS, ['reports:read'], { rateLimit: 3 });
    const seen = [];
    // Two windows' worth, in case the minute turns meanwhile
    for (let i = 0; i < 8; i++) seen.push(await call('/me', k.key));
    const over = seen.find((r) => r.status === 429);
    expect(over?.body.error).toBe('rate_limited');
    expect(Number(over?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(seen[0]?.headers.get('x-ratelimit-limit')).toBe('3');
  });

  it('guessing keys from one address', async () => {
    // TEST-NET-3, which testIp() never gives: the address stays blocked for a minute, and a later
    // call from a random test address must not land on it (CI run 52278887434 did once)
    const ip = `203.0.113.${1 + Math.floor(Math.random() * 254)}`;
    let status = 0;
    for (let i = 0; i < 65 && status !== 429; i++) status = (await call('/me', 'guess', { ip })).status;
    expect(status).toBe(429);
  });

  it('a person who lost access: suspended, signed out by staff, demoted, two-step off', async () => {
    const p = await partner();
    const c = new TestClient();
    await c.signIn(p.email, p.password);
    const k = await make(c, OWN_KEYS, ['reports:read']);
    expect((await call('/me', k.key)).status).toBe(200);
    await setPartnerStatus(p.user.id, 'SUSPENDED');
    expect((await call('/me', k.key)).status).toBe(403);
    await setPartnerStatus(p.user.id, 'ACTIVE');
    expect((await call('/me', k.key)).status).toBe(200);
    const out = await admin.client.request(`/api/admin/affiliates/${p.affiliate.id}/access`, {
      method: 'DELETE',
    });
    expect(out.body.apiKeys).toBe(1);
    expect((await call('/me', k.key)).status).toBe(401);

    const s = await signInStaff();
    const sk = await make(s.client, ADMIN_KEYS, ['partners:read', 'partners:write']);
    const approve = () =>
      call(`/admin/partners/${a.affiliate.id}/status`, sk.key, { json: { status: 'ACTIVE' } });
    expect((await approve()).status).not.toBe(403);
    await prisma.user.update({ where: { id: s.user.id }, data: { staffRole: 'analyst' } });
    expect((await approve()).status).toBe(403);
    expect((await call('/admin/partners', sk.key)).status).toBe(200);
    await prisma.user.update({ where: { id: s.user.id }, data: { twoFactorEnabled: false } });
    expect((await call('/admin/partners', sk.key)).status).toBe(403);
    await prisma.user.update({
      where: { id: s.user.id },
      data: { twoFactorEnabled: true, staffRole: null },
    });
    expect((await call('/admin/partners', sk.key)).status).toBe(403);
  });

  it('requests that are not valid say what is wrong', async () => {
    const bad = async (path: string, key = staffKey) => {
      const r = await call(path, key);
      expect(r.status, path).toBe(400);
      expect(r.body.error).toBe('invalid_request');
      return r.body.message as string;
    };
    expect(await bad('/admin/partners?page=0')).toMatch(/page/);
    expect(await bad('/admin/partners?colour=red')).toMatch(/colour/);
    expect(await bad('/admin/partners?status=WRONG')).toBeTruthy();
    expect(await bad('/admin/reports?measures=clicks,nonsense')).toMatch(/nonsense/);
    expect(await bad('/admin/reports?group_by=moon')).toBeTruthy();
    expect(await bad('/admin/reports?period=sometime')).toMatch(/period/);
    expect(await bad('/admin/reports?from=2026-03-01')).toMatch(/from and to/);
    expect(await bad('/admin/reports?from=2026-03-02&to=2026-03-01')).toMatch(/after/);
    // A partner asking for what only staff see
    expect(await bad('/partner/reports?measures=trader_payout_cents', partnerKey)).toMatch(/trader_payout/);
    expect(await bad('/partner/reports?group_by=affiliate', partnerKey)).toMatch(/affiliate/);
    const notJson = await call('/partner/campaigns', partnerKey, { raw: '{oops' });
    expect([notJson.status, notJson.body.error]).toEqual([400, 'invalid_request']);
    const missing = await call('/nothing', staffKey);
    expect([missing.status, missing.body.error]).toEqual([404, 'not_found']);
    expect((await call('/me', staffKey, { method: 'DELETE' })).status).toBe(404);
  });
});

describe('answers', () => {
  it('every read route answers as its contract says', async () => {
    for (const key of Object.keys(routes) as RouteKey[]) {
      const r = routes[key];
      if (r.method !== 'get') continue;
      if (key === 'getLead') continue; // needs a lead: leads.test.ts checks it against the contract
      const path = r.path.replace('{id}', a.affiliate.id).replace('{list}', 'clicks');
      const res = await call(path, r.access.audience === 'PARTNER' ? partnerKey : staffKey);
      expect(res.status, `${key}: ${JSON.stringify(res.body)}`).toBe(200);
      const parsed = r.response.safeParse(res.body);
      expect(parsed.success, key).toBe(true);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    for (const list of ['signups', 'transactions', 'commissions', 'payments'])
      for (const [area, key] of [
        ['admin', staffKey],
        ['partner', partnerKey],
      ] as const)
        expect((await call(`/${area}/report-lists/${list}`, key)).status, `${area} ${list}`).toBe(200);
  });

  it('staff: the partner, their trader, the sale and the report', async () => {
    const id = a.affiliate.id;
    const p = await call(`/admin/partners/${id}`, staffKey);
    expect(p.body).toMatchObject({
      id,
      referral_code: a.affiliate.referralCode,
      status: 'ACTIVE',
      totals: { clicks: 1, signups: 1, customers: 1 },
    });
    // Nothing the contract does not name: no tax ID, address or payout accounts
    expect(Object.keys(p.body)).not.toContain('tax_id');
    expect(JSON.stringify(p.body)).not.toMatch(/payout_?accounts/i);
    expect((await call('/admin/partners/nobody', staffKey)).status).toBe(404);
    const list = await call(`/admin/partners?q=${a.affiliate.referralCode}`, staffKey);
    expect(list.body).toMatchObject({ total: 1, data: [{ id }] });

    const t = await call(`/admin/traders?partner_id=${id}`, staffKey);
    expect(t.body.data).toMatchObject([
      { external_id: `tr-${run}`, net_sales_cents: 20_000, purchases: 1, campaign: `api${run}`, s1: 'x' },
    ]);
    const e = await call(`/admin/events?q=o-${run}`, staffKey);
    expect(e.body.data).toMatchObject([{ type: 'PURCHASE', net_base_cents: 20_000, partner: { id } }]);
    const rep = await call(
      `/admin/reports?from=2026-03-01&to=2026-03-31&group_by=affiliate&measures=clicks,signups,net_revenue_cents&partner_id=${id}`,
      staffKey,
    );
    expect(rep.body).toMatchObject({
      period: { from: '2026-03-01', to: '2026-04-01' },
      measures: ['clicks', 'signups', 'net_revenue_cents'],
      data: [{ keys: { affiliate: id }, values: { clicks: 1, signups: 1, net_revenue_cents: 20_000 } }],
      totals: { clicks: 1, signups: 1, net_revenue_cents: 20_000 },
    });
    expect(Object.keys(rep.body.totals)).toHaveLength(3);
  });

  it('pages with a cursor, without gaps or repeats', async () => {
    const one = await call('/admin/events?limit=1', staffKey);
    expect(one.body.data).toHaveLength(1);
    expect(one.body.next_cursor).toBeTruthy();
    const two = await call(`/admin/events?limit=1&cursor=${one.body.next_cursor}`, staffKey);
    expect(two.body.data[0].id).not.toBe(one.body.data[0].id);
  });

  it('a partner sees only their own', async () => {
    const other = (await make(pb, OWN_KEYS, ALL_PARTNER)).key;
    expect((await call('/me', partnerKey)).body.partner).toEqual({
      id: a.affiliate.id,
      referral_code: a.affiliate.referralCode,
    });
    expect((await call('/partner/traders', partnerKey)).body.data).toMatchObject([
      { external_id: `tr-${run}`, via: 'link', purchases: 1 },
    ]);
    expect((await call('/partner/traders', other)).body.total).toBe(0);
    const q = 'from=2026-03-01&to=2026-03-31';
    expect((await call(`/partner/reports?${q}&measures=clicks`, partnerKey)).body.totals).toEqual({
      clicks: 1,
    });
    expect((await call(`/partner/reports?${q}&measures=clicks`, other)).body.totals).toEqual({ clicks: 0 });
    const links = await call('/partner/links', partnerKey);
    expect(links.body.tracking_link).toContain(a.affiliate.referralCode);
  });

  it('staff who see some partners get only those, also with a key', async () => {
    const s = await signInStaff();
    const k = await make(s.client, ADMIN_KEYS, ['partners:read', 'events:read', 'traders:read']);
    await prisma.user.update({ where: { id: s.user.id }, data: { dataScope: 'ASSIGNED' } });
    expect((await call('/admin/partners', k.key)).body.total).toBe(0);
    await prisma.affiliate.update({ where: { id: b.affiliate.id }, data: { managerId: s.user.id } });
    const mine = await call('/admin/partners', k.key);
    expect(mine.body.data.map((p: { id: string }) => p.id)).toEqual([b.affiliate.id]);
    expect((await call(`/admin/partners/${a.affiliate.id}`, k.key)).status).toBe(404);
    expect((await call('/admin/events', k.key)).status).toBe(403);
    expect((await call(`/admin/traders?partner_id=${a.affiliate.id}`, k.key)).body.total).toBe(0);
    // They see and revoke only their own keys
    const keys = await s.client.request(ADMIN_KEYS);
    expect(keys.body.keys.every((x: { mine: boolean }) => x.mine)).toBe(true);
    await prisma.affiliate.update({ where: { id: b.affiliate.id }, data: { managerId: null } });
  });
});

describe('changes', () => {
  it('a partner makes a campaign and a short link', async () => {
    const key = `made${run}`;
    const c = await call('/partner/campaigns', partnerKey, { json: { key, name: 'Made by a program' } });
    expect([c.status, c.body.key]).toEqual([201, key]);
    expect((await call('/partner/campaigns', partnerKey, { json: { key } })).body.error).toBe('conflict');
    const l = await call('/partner/links', partnerKey, { json: { name: 'Bot', campaign: key, s1: 'bot' } });
    expect(l.status).toBe(201);
    expect(l.body.url).toContain(l.body.code);
    const links = await call('/partner/links', partnerKey);
    expect(links.body.short_links.find((x: { id: string }) => x.id === l.body.id)).toMatchObject({
      campaign: key,
      name: 'Bot',
    });
    const off = await call('/partner/links', partnerKey, { json: { landing_url: 'https://evil.example/' } });
    expect(off.status).toBe(400);
  });

  it('staff make a promo code for a partner and turn it off', async () => {
    const code = `API-${run}`;
    const made = await call('/admin/promo-codes', staffKey, {
      json: { code, discount_value: 10, partner_id: a.affiliate.id, max_uses: 5 },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({
      code: code.toUpperCase(),
      discount_type: 'PERCENTAGE',
      is_active: true,
      partner: { id: a.affiliate.id },
    });
    expect((await call('/admin/promo-codes', staffKey, { json: { code, discount_value: 1 } })).status).toBe(
      409,
    );
    expect(
      (await call('/admin/promo-codes', staffKey, { json: { code: `P${code}`, discount_value: 101 } }))
        .status,
    ).toBe(400);
    const off = await call(`/admin/promo-codes/${made.body.id}`, staffKey, {
      method: 'PATCH',
      json: { is_active: false },
    });
    expect([off.status, off.body.is_active, off.body.max_uses]).toEqual([200, false, 5]);
    expect((await call('/partner/promo-codes', partnerKey)).body.data).toMatchObject([{ state: 'PAUSED' }]);
    expect(
      (await call('/admin/promo-codes/none', staffKey, { method: 'PATCH', json: { is_active: false } }))
        .status,
    ).toBe(404);
    // The audit log names the person and the key
    const audit = await prisma.auditLog.findFirst({
      where: { actorId: admin.user.id, action: 'coupon.create' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.actorType).toBe('api_key');
    expect(audit?.payload).toMatchObject({ viaKeyId: expect.any(String) });
  });

  it('staff approve and suspend a partner; a reason is needed', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', status: 'PENDING' });
    const path = `/admin/partners/${p.affiliate?.id}/status`;
    expect((await call(path, staffKey, { json: { status: 'ACTIVE' } })).body).toMatchObject({
      status: 'ACTIVE',
    });
    expect((await call(path, staffKey, { json: { status: 'SUSPENDED' } })).status).toBeGreaterThanOrEqual(
      400,
    );
    expect((await call(path, staffKey, { json: { status: 'SUSPENDED', reason: 'Test' } })).body.status).toBe(
      'SUSPENDED',
    );
  });
});

describe('usage log and document', () => {
  it('records each call with a shortened address, and refused ones too', async () => {
    const k = await make(pa, OWN_KEYS, ['reports:read']);
    await call(`/partner/reports?s1=private`, k.key, { ip: '198.51.100.77' });
    await call('/partner/balance', k.key);
    const rows = await prisma.apiUsageLog.findMany({
      where: { apiKeyId: k.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => [r.endpoint, r.statusCode])).toEqual([
      ['/v1/partner/reports', 200],
      ['/v1/partner/balance', 403],
    ]);
    expect(JSON.stringify(rows)).not.toContain('198.51.100.77');
    expect(JSON.stringify(rows)).not.toContain('private');
    const own = await pa.request(OWN_KEYS);
    expect(own.body.keys.find((x: { id: string }) => x.id === k.id)).toMatchObject({ calls30d: 2 });
    expect(own.body.usage.total).toBeGreaterThanOrEqual(2);
    const all = await admin.client.request(`/api/admin/api-usage?days=1&keyId=${k.id}`);
    expect(all.body).toMatchObject({ total: 2, errors: 1 });
    expect(all.body.daily).toHaveLength(1);
    expect(all.body.daily[0]).toMatchObject({ calls: 2, errors: 1 });
  });

  it('serves the OpenAPI document without a key', async () => {
    const d = await call('/openapi.json', null);
    expect(d.status).toBe(200);
    expect(d.body.openapi).toBe('3.1.0');
    expect(Object.keys(d.body.paths)).toContain('/api/v1/partner/balance');
  });
});
