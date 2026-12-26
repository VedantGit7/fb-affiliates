/**
 * Lead distribution and lead reports through the running app (P4 step 4.13, LEAD-3, LEAD-5):
 * staff make, change and delete distributions (checked, audited, permission-gated); an offer
 * chooses one; the simulator answers with today's counts; a lead sent through the public API is
 * routed by the rules, refused when no rule takes its country (with the brand's text, in the
 * lead's language), and counted in the staff and partner reports. Advertisers are the simulator.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { deliverDueLeads } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
const SIM = process.env.SIMULATOR_URL ?? 'http://localhost:4010';
type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let finance: Staff;
const pc = new TestClient();
let p: Awaited<ReturnType<typeof createTestUser>>;
let key = '';
let consentId = '';
let version = 0;
const advertisers: string[] = [];
const ids = { entry: '', a: '', b: '', bare: '' };
let distId = '';

async function offer(name: string, forwardTo: string | null, product = true) {
  const adv = await prisma.advertiser.create({ data: { name: `${name} ${run}`, status: 'active' } });
  advertisers.push(adv.id);
  const o = await prisma.offer.create({
    data: { advertiserId: adv.id, name: `${name} offer ${run}`, status: 'ACTIVE', joining: 'OPEN' },
  });
  if (product)
    await prisma.leadProduct.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        offerId: o.id,
        enabled: true,
        forward: !!forwardTo,
        url: forwardTo ? `${SIM}/advertiser/${forwardTo}/leads` : null,
        answer: { okPath: 'status', okValues: ['accepted'], idPath: 'data.id', reasonPath: 'reason' },
        duplicate: { match: 'off', days: 30, across: 'offer' },
      },
    });
  return o.id;
}
const rule = (targetOfferId: string, over: Record<string, unknown> = {}) => ({
  targetOfferId,
  priority: 1,
  weight: 1,
  countries: ['ES'],
  schedule: null,
  dailyCap: null,
  monthlyCap: null,
  active: true,
  ...over,
});
const body = (over: Record<string, unknown> = {}) => ({
  name: `Spain ${run}`,
  whenNobody: 'keep',
  waitHours: 24,
  refuseNoRoute: true,
  texts: { no_route: { en: `Not this country (${run})`, es: `No este país (${run})` } },
  routes: [rule(ids.a), rule(ids.b, { priority: 2 })],
  ...over,
});
async function v1(k: string, json: unknown) {
  const res = await fetch(`${BASE_URL}/api/v1/partner/leads`, {
    method: 'POST',
    headers: {
      'x-forwarded-for': testIp(),
      authorization: `Bearer ${k}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(json),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
let seq = 0;
const lead = (country: string, language = 'en') => ({
  offer_id: ids.entry,
  fields: {
    first_name: 'Ana',
    last_name: `Ruiz ${++seq}`,
    email: `dist.${run}.${seq}@example.com`,
    phone:
      country === 'ES'
        ? `+3461${String(3_000_000 + seq).slice(-7)}`
        : `+3361${String(3_000_000 + seq).slice(-7)}`,
    country,
  },
  consent: { given: true, at: new Date(Date.now() - 60_000).toISOString(), version },
  language,
});

beforeAll(async () => {
  [admin, finance] = await Promise.all([signInStaff(), signInStaff('finance')]);
  p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  await pc.signIn(p.email, p.password);
  const last = await prisma.leadConsentText.findFirst({
    where: { brandId: DEFAULT_BRAND_ID },
    orderBy: { version: 'desc' },
  });
  version = (last?.version ?? 0) + 1;
  consentId = (
    await prisma.leadConsentText.create({
      data: { brandId: DEFAULT_BRAND_ID, version, texts: { en: 'I agree.', es: 'Acepto.' } },
    })
  ).id;
  ids.entry = await offer('Entry', null);
  ids.a = await offer('Broker A', `distA${run}`);
  ids.b = await offer('Broker B', `distB${run}`);
  ids.bare = await offer('No leads', null, false);
  for (const [n, mode] of [
    [`distA${run}`, 'reject'],
    [`distB${run}`, 'ok'],
  ])
    await fetch(`${SIM}/advertiser/_sim/${n}/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
  const made = await pc.request('/api/affiliate/api-keys', {
    json: { name: `dist ${run}`, scopes: ['leads:write', 'leads:read'] },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  key = made.body.key;
});

afterAll(async () => {
  const all = Object.values(ids);
  await prisma.lead.deleteMany({ where: { offerId: { in: all } } });
  await prisma.leadProduct.updateMany({ where: { offerId: { in: all } }, data: { distributionId: null } });
  await prisma.leadDistribution.deleteMany({ where: { name: { contains: run } } });
  await prisma.leadProduct.deleteMany({ where: { offerId: { in: all } } });
  await prisma.offer.deleteMany({ where: { id: { in: all } } });
  await prisma.advertiser.deleteMany({ where: { id: { in: advertisers } } });
  await prisma.leadConsentText.deleteMany({ where: { id: consentId } });
  await cleanup();
});

describe('distributions (LEAD-3): editable, checked, audited', () => {
  it('staff make one; finance only looks; bad rules are refused with the rule named', async () => {
    const bad = [
      [body({ routes: [rule(ids.a, { weight: 0 })] }), /Rule 1/],
      [body({ routes: [rule(ids.a, { countries: ['XX'] })] }), /Not a country: XX/],
      [body({ routes: [rule(ids.bare)] }), /Rule 1: set up leads on that offer first/],
      [body({ routes: [rule('nope')] }), /Rule 1: there is no such offer/],
      [body({ waitHours: 0 }), /Wait 1 to 720 hours/],
      [body({ texts: { nobody: { en: 'x'.repeat(301) } } }), /at most 300 characters/],
      [{ ...body(), extra: 1 }, /./],
    ] as const;
    for (const [json, error] of bad) {
      const r = await admin.client.request('/api/admin/leads/distributions', { json });
      expect(r.status, JSON.stringify(json)).toBe(400);
      expect(r.body.error).toMatch(error);
    }
    expect((await finance.client.request('/api/admin/leads/distributions', { json: body() })).status).toBe(
      403,
    );

    const made = await admin.client.request('/api/admin/leads/distributions', { json: body() });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    distId = made.body.id;
    expect(made.body.routes.map((r: { targetOfferId: string }) => r.targetOfferId)).toEqual([ids.a, ids.b]);
    expect(made.body.texts.no_route.es).toBe(`No este país (${run})`);
    expect(
      await prisma.auditLog.findFirst({
        where: { action: 'leads.distribution_created', actorId: admin.user.id, objectId: distId },
      }),
    ).not.toBeNull();
    const seen = await finance.client.request('/api/admin/leads/distributions');
    expect(seen.status).toBe(200);
    expect(seen.body.canManage).toBe(false);
    expect(seen.body.distributions.find((d: { id: string }) => d.id === distId)).toBeTruthy();
  });

  it('an offer chooses it; the simulator says where a lead goes, and why', async () => {
    const o = await admin.client.request(`/api/admin/network/offers/${ids.entry}/leads`);
    expect(o.body.distributions.map((d: { id: string }) => d.id)).toContain(distId);
    const SENT = Object.keys(o.body.product).filter(
      (k) => !['exists', 'updatedAt', 'hasAuthSecret', 'hasStatusSecret', 'statusUrl'].includes(k),
    );
    const product = Object.fromEntries(SENT.map((k) => [k, o.body.product[k]]));
    const wrong = await admin.client.request(`/api/admin/network/offers/${ids.entry}/leads`, {
      method: 'PUT',
      json: { ...product, distributionId: 'nope' },
    });
    expect(wrong.status).toBe(400);
    const put = await admin.client.request(`/api/admin/network/offers/${ids.entry}/leads`, {
      method: 'PUT',
      json: { ...product, distributionId: distId },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.distributionId).toBe(distId);

    const sim = await finance.client.request(`/api/admin/leads/distributions/${distId}/simulate`, {
      json: { country: 'es', at: null },
    });
    expect(sim.status, JSON.stringify(sim.body)).toBe(200);
    expect(sim.body.country).toBe('ES');
    expect(
      sim.body.steps.map(
        (s: { plan: { chosen: { targetOfferId: string } | null } }) => s.plan.chosen?.targetOfferId ?? null,
      ),
    ).toEqual([ids.a, ids.b, null]);
    expect(sim.body.names[sim.body.steps[0].plan.chosen.routeId].target).toBe(`Broker A offer ${run}`);
    const fr = await finance.client.request(`/api/admin/leads/distributions/${distId}/simulate`, {
      json: { country: 'FR' },
    });
    expect(fr.body.steps).toHaveLength(1);
    expect(fr.body.steps[0].result).toBe('nobody');
    expect(fr.body.steps[0].plan.verdicts.map((v: { verdict: string }) => v.verdict)).toEqual([
      'country',
      'country',
    ]);
    expect(
      (
        await finance.client.request(`/api/admin/leads/distributions/${distId}/simulate`, {
          json: { country: 'Atlantis' },
        })
      ).status,
    ).toBe(400);
  });

  it('routes real leads as the simulator said; refuses a country no rule takes, in the lead’s language', async () => {
    const refused = await v1(key, lead('FR', 'es'));
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ reason: 'no_route' });
    expect(JSON.stringify(refused.body)).toContain(`No este país (${run})`);

    const taken = await v1(key, lead('ES'));
    expect(taken.status, JSON.stringify(taken.body)).toBe(201);
    for (let i = 0; i < 3; i++)
      await deliverDueLeads(prisma, { offerIds: [ids.entry], allowPrivateNetworks: true });
    await expect
      .poll(async () => (await prisma.lead.findUniqueOrThrow({ where: { id: taken.body.id } })).state, {
        timeout: 20_000,
      })
      .toBe('SENT');
    const l = await admin.client.request(`/api/admin/leads/${taken.body.id}`);
    expect(l.body.lead.targetOfferId).toBe(ids.b);
    expect(l.body.lead.target).toBe(`Broker B offer ${run}`);
    expect(
      l.body.routings.map((r: { outcome: string; targetOfferId: string }) => [r.outcome, r.targetOfferId]),
    ).toEqual([
      ['chosen', ids.a],
      ['rejected', ids.a],
      ['chosen', ids.b],
    ]);
    expect(l.body.offerNames[ids.a]).toEqual({
      offer: `Broker A offer ${run}`,
      advertiser: `Broker A ${run}`,
    });
    const list = await admin.client.request(`/api/admin/leads?target=${ids.b}`);
    expect(list.body.leads.map((x: { id: string }) => x.id)).toEqual([taken.body.id]);
  });

  it('staff change the rules and see the change used; deleting waits until no offer uses it', async () => {
    const before = await admin.client.request(`/api/admin/leads/distributions/${distId}`);
    const [ra, rb] = before.body.routes;
    // B first now, and France too; the rule ids are kept
    const changed = await admin.client.request(`/api/admin/leads/distributions/${distId}`, {
      method: 'PUT',
      json: body({
        name: `Spain and France ${run}`,
        routes: [
          { ...rule(ids.b, { countries: ['ES', 'FR'] }), id: rb.id },
          { ...rule(ids.a, { priority: 2 }), id: ra.id },
        ],
      }),
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.routes.map((r: { id: string }) => r.id)).toEqual([rb.id, ra.id]);
    expect(changed.body.routes[0].heldToday).toBe(1);
    const sim = await admin.client.request(`/api/admin/leads/distributions/${distId}/simulate`, {
      json: { country: 'FR' },
    });
    expect(sim.body.steps[0].plan.chosen.targetOfferId).toBe(ids.b);
    const other = await prisma.leadDistribution.create({
      data: { brandId: DEFAULT_BRAND_ID, name: `Other ${run}` },
    });
    const stolen = await prisma.leadRoute.create({
      data: { brandId: DEFAULT_BRAND_ID, distributionId: other.id, targetOfferId: ids.a },
    });
    const foreign = await admin.client.request(`/api/admin/leads/distributions/${distId}`, {
      method: 'PUT',
      json: body({ routes: [{ ...rule(ids.a), id: stolen.id }] }),
    });
    expect(foreign.status).toBe(400);
    expect(
      await prisma.auditLog.findFirst({ where: { action: 'leads.distribution_changed', objectId: distId } }),
    ).not.toBeNull();

    const inUse = await admin.client.request(`/api/admin/leads/distributions/${distId}`, {
      method: 'DELETE',
    });
    expect(inUse.status).toBe(409);
    expect(inUse.body.error).toContain(`Entry offer ${run}`);
    expect(
      (await admin.client.request(`/api/admin/leads/distributions/${other.id}`, { method: 'DELETE' })).status,
    ).toBe(200);
    expect(await prisma.leadRoute.count({ where: { id: stolen.id } })).toBe(0);
  });
});

describe('lead reports (LEAD-5)', () => {
  it('staff see counts per partner, offer and advertiser; the partner sees their own', async () => {
    const r = await finance.client.request('/api/admin/leads/report?by=partner');
    expect(r.status).toBe(200);
    const mine = r.body.rows.find((x: { key: string }) => x.key === p.affiliate?.id);
    expect(mine).toMatchObject({ received: 2, accepted: 1, refused: 1, sent: 1, movedOn: 1 });
    const adv = await finance.client.request('/api/admin/leads/report?by=advertiser');
    const a = adv.body.rows.find((x: { name: string }) => x.name === `Broker A ${run}`);
    const b = adv.body.rows.find((x: { name: string }) => x.name === `Broker B ${run}`);
    expect(a).toMatchObject({ sent: 0, movedOn: 1 });
    expect(b).toMatchObject({ sent: 1, movedOn: 0 });
    for (const q of [
      'by=nope',
      'from=2026-13-01',
      'from=2026-02-01&to=2026-01-01',
      'from=2024-01-01&to=2026-01-01',
    ])
      expect((await finance.client.request(`/api/admin/leads/report?${q}`)).status, q).toBe(400);

    const own = await pc.request('/api/affiliate/leads/report');
    expect(own.status).toBe(200);
    expect(own.body.rows).toEqual([
      expect.objectContaining({
        offer_id: ids.entry,
        received: 2,
        accepted: 1,
        refused: 1,
        sent: 1,
        unplaced: 0,
      }),
    ]);
    // What happened at which advertiser is not the partner's to see
    expect(JSON.stringify(own.body)).not.toContain('Broker');
    expect(own.body.rows[0]).not.toHaveProperty('movedOn');
  });
});
