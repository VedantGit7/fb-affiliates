/**
 * Leads through the running app (P4 step 4.12, LEAD-1, LEAD-2, LEAD-4): the brand's lead settings
 * and an offer's rules and forwarding edited by staff and seen where they are used; the
 * advertiser's key never shown again; partners sending leads with an API key through the public
 * API, seeing only their own leads, masked; staff seeing details only with the permission
 * (audited); signed status updates; and a lead forwarded to the advertiser simulator.
 */
import { randomBytes } from 'node:crypto';
import { routes } from '@fb/api-contract';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { deliverDueLeads } from '@fb/ingest';
import { signEventsRequest } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { API_URL, BASE_URL, testIp } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
const SIM = process.env.SIMULATOR_URL ?? 'http://localhost:4010';
const advName = `adv${run}`;
type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let finance: Staff;
const pa = new TestClient();
const pb = new TestClient();
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;
let offerId = '';
let privateOfferId = '';
let advertiserId = '';
let writeKey = '';
let readKey = '';
let bKey = '';
let settingsBefore: Record<string, unknown> | null = null;
let consentBefore = 0;
let version = 0;
const SECRET = `adv-key-${randomBytes(6).toString('hex')}`;

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

async function key(client: TestClient, scopes: string[]) {
  const r = await client.request('/api/affiliate/api-keys', { json: { name: `leads ${run}`, scopes } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.key as string;
}

/** Calls the API as a program would: no cookie, no origin */
async function v1(path: string, k: string, json?: unknown) {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method: json === undefined ? 'GET' : 'POST',
    headers: {
      'x-forwarded-for': testIp(),
      authorization: `Bearer ${k}`,
      ...(json !== undefined && { 'content-type': 'application/json' }),
    },
    ...(json !== undefined && { body: JSON.stringify(json) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

let seq = 0;
const lead = (over: Record<string, unknown> = {}) => {
  seq++;
  return {
    offer_id: offerId,
    fields: {
      first_name: 'Ana',
      last_name: `García ${seq}`,
      email: `ana.${run}.${seq}@example.com`,
      phone: `+3461${String(2_000_000 + seq).slice(-7)}`,
      country: 'ES',
      experience: 'some',
    },
    consent: { given: true, at: new Date(Date.now() - 60_000).toISOString(), version },
    ...over,
  };
};

const SENT = [
  'enabled',
  'countries',
  'phoneRules',
  'alsoRequired',
  'duplicate',
  'dailyCap',
  'monthlyCap',
  'partnerDailyCap',
  'partnerMonthlyCap',
  'forward',
  'method',
  'url',
  'format',
  'mapping',
  'headers',
  'auth',
  'answer',
  'schedule',
  'retries',
  'idempotent',
  'timeoutSeconds',
  'statusMap',
];
async function productBody(id = offerId) {
  const r = await admin.client.request(`/api/admin/network/offers/${id}/leads`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return Object.fromEntries(SENT.map((k) => [k, r.body.product[k]])) as Record<string, unknown>;
}
async function putProduct(body: Record<string, unknown>, id = offerId, who = admin.client) {
  return who.request(`/api/admin/network/offers/${id}/leads`, { method: 'PUT', json: body });
}

beforeAll(async () => {
  [admin, finance] = await Promise.all([signInStaff(), signInStaff('finance')]);
  [a, b] = await Promise.all([partner(), partner()]);
  await Promise.all([pa.signIn(a.email, a.password), pb.signIn(b.email, b.password)]);
  settingsBefore = await prisma.leadSettings.findUnique({ where: { brandId: DEFAULT_BRAND_ID } });
  consentBefore =
    (
      await prisma.leadConsentText.findFirst({
        where: { brandId: DEFAULT_BRAND_ID },
        orderBy: { version: 'desc' },
      })
    )?.version ?? 0;
  const adv = await prisma.advertiser.create({ data: { name: `Lead advertiser ${run}`, status: 'active' } });
  advertiserId = adv.id;
  const o = await prisma.offer.create({
    data: {
      advertiserId,
      name: `Lead offer ${run}`,
      status: 'ACTIVE',
      joining: 'OPEN',
      countries: ['ES', 'DE'],
    },
  });
  offerId = o.id;
  const p = await prisma.offer.create({
    data: { advertiserId, name: `Private lead offer ${run}`, status: 'ACTIVE', visibility: 'PRIVATE' },
  });
  privateOfferId = p.id;
  await fetch(`${SIM}/advertiser/_sim/${advName}/mode`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'ok', apiKey: { header: 'x-api-key', value: SECRET } }),
  });
});

afterAll(async () => {
  await prisma.lead.deleteMany({ where: { offerId: { in: [offerId, privateOfferId] } } });
  await prisma.leadProduct.deleteMany({ where: { offerId: { in: [offerId, privateOfferId] } } });
  await prisma.offer.deleteMany({ where: { advertiserId } });
  await prisma.advertiser.deleteMany({ where: { id: advertiserId } });
  await prisma.leadConsentText.deleteMany({
    where: { brandId: DEFAULT_BRAND_ID, version: { gt: consentBefore } },
  });
  if (settingsBefore) {
    const { id: _i, brandId: _b, ...rest } = settingsBefore;
    await prisma.leadSettings.update({ where: { brandId: DEFAULT_BRAND_ID }, data: rest as never });
  } else await prisma.leadSettings.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
  await cleanup();
});

describe('lead settings (LEAD-1): editable, and seen where used', () => {
  it('staff change fields, statuses, consent wording and times; finance only looks', async () => {
    const before = await admin.client.request('/api/admin/leads/settings');
    expect(before.status).toBe(200);
    const fields = [
      ...before.body.fields.filter((f: { key: string }) => f.key !== 'experience'),
      {
        key: 'experience',
        label: { en: 'Trading experience', es: 'Experiencia' },
        type: 'select',
        required: true,
        options: ['none', 'some', 'lots'],
      },
    ];
    const statuses = [
      ...before.body.statuses.filter((s: { key: string }) => s.key !== 'ftd'),
      { key: 'ftd', label: { en: 'Deposited', es: 'Depositó' }, kind: 'converted' },
    ];
    const body = {
      fields,
      statuses,
      retentionDays: 30,
      consentMaxAgeHours: 48,
      consent: { en: `I agree to be called about trading (${run}).`, es: `Acepto que me llamen (${run}).` },
    };
    const put = await admin.client.request('/api/admin/leads/settings', { method: 'PUT', json: body });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    version = put.body.consent.version;
    expect(version).toBe(consentBefore + 1);
    expect(put.body).toMatchObject({ retentionDays: 30, consentMaxAgeHours: 48 });
    // The same wording again is no new version; a changed one is
    const same = await admin.client.request('/api/admin/leads/settings', { method: 'PUT', json: body });
    expect(same.body.consent.version).toBe(version);
    const audited = await prisma.auditLog.findFirst({
      where: { action: 'leads.settings.update', actorId: admin.user.id },
    });
    expect(audited).not.toBeNull();
    expect((await finance.client.request('/api/admin/leads/settings')).status).toBe(200);
    expect(
      (await finance.client.request('/api/admin/leads/settings', { method: 'PUT', json: body })).status,
    ).toBe(403);
    const bad = await admin.client.request('/api/admin/leads/settings', {
      method: 'PUT',
      json: { ...body, fields: fields.filter((f: { key: string }) => f.key !== 'email') },
    });
    expect(bad.status).toBe(400);
  });
});

describe('an offer’s leads and forwarding (LEAD-1, LEAD-2)', () => {
  it('checks the address and headers, and keeps the advertiser’s key write-only', async () => {
    const base = await productBody();
    const url = `${SIM}/advertiser/${advName}/leads`;
    expect(
      (await putProduct({ ...base, enabled: true, forward: true, url: 'ftp://x.example/leads' })).status,
    ).toBe(400);
    expect(
      (await putProduct({ ...base, enabled: true, forward: true, url: `${url}?id={lead_id}` })).status,
    ).toBe(400);
    expect(
      (
        await putProduct({
          ...base,
          enabled: true,
          forward: true,
          url,
          headers: [{ name: 'Idempotency-Key', value: 'x' }],
        })
      ).status,
    ).toBe(400);
    const body = {
      ...base,
      enabled: true,
      forward: true,
      url,
      auth: { type: 'api_key', header: 'x-api-key' },
      authSecret: SECRET,
      statusMap: [{ theirs: 'FTD', ours: 'ftd' }],
      duplicate: { match: 'email', days: 30, across: 'offer' },
      partnerDailyCap: 3,
    };
    expect((await putProduct(body, offerId, finance.client)).status).toBe(403);
    const saved = await putProduct(body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.hasAuthSecret).toBe(true);
    const got = await admin.client.request(`/api/admin/network/offers/${offerId}/leads`);
    expect(JSON.stringify(got.body)).not.toContain(SECRET);
    expect(got.body.product).toMatchObject({ enabled: true, forward: true, partnerDailyCap: 3 });
    const audits = await prisma.auditLog.findMany({
      where: { action: 'network.offer_leads_changed', objectId: offerId },
    });
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain(SECRET);
    // Saved again without a key: the key is kept
    const again = await putProduct({ ...body, authSecret: undefined });
    expect(again.body.hasAuthSecret).toBe(true);
    const preview = await admin.client.request(`/api/admin/network/offers/${offerId}/leads/preview`);
    expect(preview.status).toBe(200);
    expect(JSON.stringify(preview.body)).not.toContain(SECRET);
    // The private offer takes leads too, for partners let in
    const priv = await putProduct({ ...base, enabled: true }, privateOfferId);
    expect(priv.status, JSON.stringify(priv.body)).toBe(200);
  });

  it('makes a status secret shown once', async () => {
    const r = await admin.client.request(`/api/admin/network/offers/${offerId}/leads/status-secret`, {
      json: {},
    });
    expect(r.status).toBe(200);
    expect(r.body.secret).toMatch(/^fbls_/);
    const got = await admin.client.request(`/api/admin/network/offers/${offerId}/leads`);
    expect(got.body.product.hasStatusSecret).toBe(true);
    expect(JSON.stringify(got.body)).not.toContain(r.body.secret);
    statusSecret = r.body.secret;
  });
});
let statusSecret = '';
let leadId = '';

describe('partners send leads with an API key (LEAD-1)', () => {
  it('sees the offers that take leads, with the brand’s fields and wording', async () => {
    const r = await pa.request('/api/affiliate/lead-products');
    expect(r.status).toBe(200);
    const p = r.body.products.find((x: { id: string }) => x.id === offerId);
    expect(p).toBeTruthy();
    expect(p.fields.find((f: { key: string }) => f.key === 'experience')).toMatchObject({
      required: true,
      label: 'Trading experience',
    });
    expect(p.countries).toEqual(['ES', 'DE']);
    expect(r.body.consent).toMatchObject({ version, text: `I agree to be called about trading (${run}).` });
    expect(r.body.consentMaxAgeHours).toBe(48);
    expect(r.body.products.find((x: { id: string }) => x.id === privateOfferId)).toBeUndefined();
    expect((await pa.request('/api/affiliate/lead-products?brief=1')).body).toEqual({ any: true });
  });

  it('sends through the public API: taken, the same ID again, refused with a reason', async () => {
    writeKey = await key(pa, ['leads:write', 'leads:read']);
    readKey = await key(pa, ['leads:read']);
    bKey = await key(pb, ['leads:write', 'leads:read']);
    const products = await v1('/partner/lead-products', readKey);
    expect(products.status).toBe(200);
    expect(products.body.data.some((p: { id: string }) => p.id === offerId)).toBe(true);
    const body = lead({ partner_lead_id: `p-${run}-1`, sub1: 'spring' });
    const r = await v1('/partner/leads', writeKey, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ state: 'QUEUED', again: false });
    leadId = r.body.id;
    // The public API answers 201 with again: true (the portal's own route answers 200)
    const again = await v1('/partner/leads', writeKey, body);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ id: leadId, again: true });
    const stored = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(stored.apiKeyId).not.toBeNull();
    expect(stored.subIds).toEqual({ sub1: 'spring' });
    expect(Math.round(((stored.eraseAfter?.getTime() ?? 0) - Date.now()) / 86_400_000)).toBe(30);
    // The brand's new required field
    const missing = await v1(
      '/partner/leads',
      writeKey,
      lead({ fields: { ...lead().fields, experience: undefined } }),
    );
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ error: 'refused', reason: 'fields', field: 'experience' });
    expect(missing.body.lead_id).toBeTruthy();
    // The offer's duplicate rule
    const dup = await v1('/partner/leads', writeKey, {
      ...lead(),
      fields: { ...body.fields, last_name: 'Other' },
    });
    expect(dup.body).toMatchObject({ reason: 'duplicate' });
    // The brand's consent age
    const old = await v1(
      '/partner/leads',
      writeKey,
      lead({ consent: { given: true, at: new Date(Date.now() - 50 * 3600_000).toISOString(), version } }),
    );
    expect(old.body).toMatchObject({ reason: 'consent' });
    // A country the offer does not take
    expect(
      (await v1('/partner/leads', writeKey, lead({ fields: { ...lead().fields, country: 'FR' } }))).body,
    ).toMatchObject({ reason: 'country' });
    // A key that may only read
    const ro = await v1('/partner/leads', readKey, lead());
    expect(ro.status).toBe(403);
    // A private offer the partner is not let into: not found
    expect((await v1('/partner/leads', writeKey, lead({ offer_id: privateOfferId }))).status).toBe(404);
    // Not valid at all
    expect((await v1('/partner/leads', writeKey, { offer_id: offerId })).status).toBe(400);
  });

  it('holds the partner’s cap', async () => {
    const rs = [];
    for (let i = 0; i < 3; i++) rs.push(await v1('/partner/leads', writeKey, lead()));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 422]);
    expect(rs[2]?.body).toMatchObject({ reason: 'partner_cap' });
    // Another partner has a cap of their own
    expect((await v1('/partner/leads', bKey, lead())).status).toBe(201);
  });

  it('lists only the partner’s own leads, masked', async () => {
    const mine = await v1(`/partner/leads?offer_id=${offerId}`, readKey);
    expect(mine.status).toBe(200);
    const row = mine.body.data.find((l: { id: string }) => l.id === leadId);
    expect(row.email).toMatch(/^an•••@e•••\.com$/);
    expect(JSON.stringify(mine.body)).not.toContain('example.com');
    expect(mine.body.data.some((l: { state: string }) => l.state === 'REFUSED')).toBe(true);
    const theirs = await v1(`/partner/leads?offer_id=${offerId}`, bKey);
    expect(theirs.body.data.some((l: { id: string }) => l.id === leadId)).toBe(false);
    expect((await v1(`/partner/leads/${leadId}`, bKey)).status).toBe(404);
    expect((await v1(`/partner/leads/${leadId}`, readKey)).body).toMatchObject({
      id: leadId,
      offer: `Lead offer ${run}`,
    });
    // The portal page's own route answers the same
    const page = await pa.request(`/api/affiliate/leads?offer=${offerId}`);
    expect(page.body.leads.some((l: { id: string }) => l.id === leadId)).toBe(true);
  });
});

describe('forwarding to the advertiser, and their statuses (LEAD-2)', () => {
  it('a lead reaches the advertiser simulator once, with the key', async () => {
    // The running worker may send it first; either way it goes once
    await deliverDueLeads(prisma, { offerIds: [offerId], allowPrivateNetworks: true });
    for (let i = 0; i < 30; i++) {
      if ((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).state === 'SENT') break;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    const log = await fetch(`${SIM}/advertiser/_sim/${advName}/log`).then((x) => x.json());
    const kept = log.leads.find((l: { key: string }) => l.key === leadId);
    expect(kept).toMatchObject({ times: 1 });
    const l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(l.state).toBe('SENT');
    expect(l.externalId).toMatch(/^ADV-/);
  });

  it('takes signed status updates, refuses unsigned ones', async () => {
    const l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    const raw = JSON.stringify({ external_id: l.externalId, status: 'FTD', note: 'deposited 250' });
    const post = (sig: string | null) =>
      fetch(`${API_URL}/leads/${offerId}/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(sig && { 'x-fb-signature': sig }) },
        body: raw,
      });
    expect((await post(null)).status).toBe(401);
    expect((await post(signEventsRequest(raw, 'not-the-secret'))).status).toBe(401);
    const ok = await post(signEventsRequest(raw, statusSecret));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ lead_id: leadId, status: 'ftd' });
    const mine = await v1(`/partner/leads/${leadId}`, readKey);
    expect(mine.body).toMatchObject({ status: 'ftd', status_label: 'Deposited' });
    // The lead read answers as the contract says (the contract test has no lead to read)
    expect(routes.getLead.response.safeParse(mine.body).success).toBe(true);
  });
});

describe('staff see leads (LEAD-1)', () => {
  it('without details, unless they may; each look is audited', async () => {
    const list = await admin.client.request(`/api/admin/leads?offer=${offerId}`);
    expect(list.status).toBe(200);
    expect(list.body.leads.some((l: { id: string }) => l.id === leadId)).toBe(true);
    expect(JSON.stringify(list.body)).not.toContain('example.com');
    const one = await finance.client.request(`/api/admin/leads/${leadId}`);
    expect(one.status).toBe(200);
    expect(one.body.canSeeDetails).toBe(false);
    expect(one.body.tries.length).toBe(1);
    expect((await finance.client.request(`/api/admin/leads/${leadId}?details=1`)).status).toBe(403);
    const full = await admin.client.request(`/api/admin/leads/${leadId}?details=1`);
    expect(full.body.details.fields.email).toMatch(/@example\.com$/);
    expect(
      await prisma.auditLog.count({
        where: { action: 'lead.details.view', objectId: leadId, actorId: admin.user.id },
      }),
    ).toBe(1);
    // Finance may not change a lead; staff may set its status
    expect(
      (
        await finance.client.request(`/api/admin/leads/${leadId}`, {
          json: { action: 'status', status: 'qualified', note: null },
        })
      ).status,
    ).toBe(403);
    const set = await admin.client.request(`/api/admin/leads/${leadId}`, {
      json: { action: 'status', status: 'qualified', note: 'called' },
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const changes = await prisma.leadStatusChange.findMany({
      where: { leadId },
      orderBy: { createdAt: 'asc' },
    });
    expect(changes.map((c) => [c.status, c.source])).toEqual([
      ['ftd', 'advertiser'],
      ['qualified', 'staff'],
    ]);
    // A sent lead is not sent again
    expect(
      (await admin.client.request(`/api/admin/leads/${leadId}`, { json: { action: 'send_again' } })).status,
    ).toBe(409);
    // A partner cannot reach staff routes
    expect((await pa.request(`/api/admin/leads/${leadId}`)).status).toBe(403);
  });

  it('a refused lead keeps no details', async () => {
    const refused = await prisma.lead.findFirstOrThrow({ where: { offerId, state: 'REFUSED' } });
    expect(refused).toMatchObject({ data: null, emailHash: null, phoneHash: null, partnerRef: null });
  });
});
