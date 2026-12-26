/**
 * Onboarding depth (SPEC ONB-1, ONB-5, ONB-6; step 3.6) through the running app and the
 * simulator on 4010: the sign-up form's built-in fields and questions by country and type, the
 * country of the address an applicant applies from, identity checks through the Sumsub simulator
 * (webhook, worker pass, payee lock), and virus scanning of uploads with the clamd stand-in.
 * Needs local.env's UPLOAD_SCAN=clamav, CLAMAV_PORT=3311 and SIGNUP_COUNTRY_HEADER=cf-ipcountry,
 * and the worker stopped (so only these requests talk to the simulator).
 */
import { randomBytes } from 'node:crypto';
import { refreshCompliance, runIdentityChecks } from '@fb/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, signupFields } from '../helpers/db';
import { BASE_URL, uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomBytes(3).toString('hex');
const SIM = (process.env.IDENTITY_SIMULATOR_URL || 'http://127.0.0.1:4010/identity').replace(/\/+$/, '');
const SIM_ROOT = SIM.replace(/\/identity$/, '');
// Simulator-only test values (apps/connector/src/simulator/identity.ts)
const SIM_SUMSUB = {
  appToken: 'sim-sumsub-token',
  secretKey: 'sim-sumsub-secret',
  webhookSecret: 'sim-sumsub-webhook',
};

let risk: TestClient;
let admin: TestClient;
const profiles: string[] = [];
const accounts: string[] = [];
let savedApplication: { questions: unknown[]; rules: unknown[]; signupFields: unknown } | null = null;

const sim = (path: string, body?: object) =>
  fetch(`${SIM}/_sim/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json());

async function application(change: { questions?: unknown[]; rules?: unknown[]; signupFields?: unknown }) {
  const cur = await risk.request('/api/admin/compliance/application');
  const r = await risk.request('/api/admin/compliance/application', {
    method: 'PUT',
    json: {
      questions: cur.body.questions
        .filter((q: { active: boolean }) => q.active)
        .map(({ active: _a, ...q }: { active: boolean }) => q),
      rules: cur.body.rules,
      ...change,
    },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

async function register(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const country = (body.country as string) ?? 'DE';
  return new TestClient().request('/api/auth/register', {
    json: {
      name: 'Onboarding Tester',
      email: uniqueEmail(`onb-${run}`),
      password: 'a-long-password-1',
      ...(await signupFields(country)),
      ...body,
    },
    headers,
  });
}

beforeAll(async () => {
  [{ client: risk }, { client: admin }] = await Promise.all([
    signInStaff('risk'),
    signInStaff('super_admin'),
  ]);
  const app = await risk.request('/api/admin/compliance/application');
  savedApplication = {
    questions: app.body.questions
      .filter((q: { active: boolean }) => q.active)
      .map(({ active: _a, ...q }: { active: boolean }) => q),
    rules: app.body.rules,
    signupFields: app.body.signupFields,
  };
  await sim('reset', {});
});

afterAll(async () => {
  if (savedApplication)
    await risk.request('/api/admin/compliance/application', { method: 'PUT', json: savedApplication });
  await prisma.applicationQuestion.deleteMany({ where: { label: { contains: run } } });
  // Registered partners: their users are made by the app, so remove them by email
  const users = await prisma.user.findMany({
    where: { email: { contains: `onb-${run}` } },
    select: { id: true },
  });
  try {
    await prisma.affiliate.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    await cleanup();
  } finally {
    await prisma.identityCheck.deleteMany({ where: { providerId: { in: accounts } } });
    await prisma.identityProviderAccount.deleteMany({ where: { id: { in: accounts } } });
    await prisma.complianceProfile.deleteMany({ where: { id: { in: profiles } } });
    await sim('reset', {});
  }
});

describe('sign-up fields and questions (ONB-1)', () => {
  it('asks the fields staff switch on, by partner type, and stores them on the partner', async () => {
    const saved = await application({
      signupFields: {
        phone: { mode: 'required', appliesTo: null, label: null, help: null },
        website: { mode: 'optional', appliesTo: 'COMPANY', label: 'Company website', help: null },
        trafficSources: { mode: 'required', appliesTo: null, label: null, help: null },
        socialLinks: { mode: 'optional', appliesTo: null, label: null, help: null },
        expectedVolume: { mode: 'optional', appliesTo: null, label: null, help: null },
      },
    });
    expect(saved.signupFields.phone.mode).toBe('required');
    expect(saved.signupFields.address.mode).toBe('off');

    const ind = await new TestClient().request('/api/auth/application?country=DE&type=INDIVIDUAL');
    const keys = ind.body.fields.map((f: { key: string }) => f.key);
    expect(keys).toContain('phone');
    expect(keys).not.toContain('website'); // companies only
    const co = await new TestClient().request('/api/auth/application?country=DE&type=COMPANY');
    expect(co.body.fields.find((f: { key: string }) => f.key === 'website')).toMatchObject({
      label: 'Company website',
      required: false,
    });

    const noPhone = await register({ fields: { trafficSources: ['Social media'] } });
    expect(noPhone.status).toBe(400);
    expect(noPhone.body.field).toBe('phone');
    const badSource = await register({ fields: { phone: '+49 30 1234567', trafficSources: ['Billboards'] } });
    expect(badSource.status).toBe(400);
    expect(badSource.body.field).toBe('trafficSources');

    const email = uniqueEmail(`onb-${run}`);
    const ok = await register({
      email,
      fields: {
        phone: '+49 30 1234567',
        trafficSources: ['Social media', 'YouTube'],
        socialLinks: ['instagram.com/tester', ''],
        expectedVolume: '11–50 sales a month',
        // Companies only: ignored for an individual
        website: 'https://example.com',
      },
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const a = await prisma.affiliate.findFirstOrThrow({ where: { user: { email } } });
    expect(a).toMatchObject({
      phone: '+49 30 1234567',
      trafficSources: ['YouTube', 'Social media'],
      socialLinks: ['https://instagram.com/tester'],
      expectedVolume: '11–50 sales a month',
      website: null,
    });
    const staff = await risk.request(`/api/admin/affiliates/${a.id}/compliance`);
    expect(staff.body.signup).toMatchObject({ phone: '+49 30 1234567', ipCountry: null });

    // Back to the defaults for the rest of the file
    await application({
      signupFields: {
        phone: { mode: 'off', appliesTo: null, label: null, help: null },
        trafficSources: { mode: 'optional', appliesTo: null, label: null, help: null },
      },
    });
  });

  it('asks a question only of the countries and partner type it is for', async () => {
    await application({
      questions: [
        ...(savedApplication?.questions ?? []),
        {
          label: `Malta licence number ${run}`,
          help: null,
          kind: 'TEXT',
          options: [],
          required: true,
          countries: ['MT'],
          appliesTo: 'COMPANY',
        },
      ],
    });
    const label = (b: { questions: { label: string }[] }) => b.questions.some((q) => q.label.includes(run));
    expect(
      label((await new TestClient().request('/api/auth/application?country=DE&type=COMPANY')).body),
    ).toBe(false);
    expect(
      label((await new TestClient().request('/api/auth/application?country=MT&type=INDIVIDUAL')).body),
    ).toBe(false);
    expect(
      label((await new TestClient().request('/api/auth/application?country=MT&type=COMPANY')).body),
    ).toBe(true);
    const missing = await register({
      country: 'MT',
      partnerType: 'COMPANY',
      companyName: `Tester ${run} Ltd`,
    });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/Malta licence number/);
    // Asked of others it is not shown to, it is not needed
    expect(
      (await register({ country: 'DE', partnerType: 'COMPANY', companyName: `Tester ${run} GmbH` })).status,
    ).toBe(200);
    const bad = await risk.request('/api/admin/compliance/application', {
      method: 'PUT',
      json: {
        questions: [{ label: `Nowhere ${run}`, kind: 'TEXT', options: [], countries: ['ZZ'] }],
        rules: [],
      },
    });
    expect(bad.status).toBe(400);
  });
});

describe('the country they apply from (ONB-6)', () => {
  it('refuses a blocked country by address, and holds auto-approval when it differs', async () => {
    const blocked = await risk.request('/api/admin/compliance/profiles', {
      json: { name: `Closed ${run}`, countries: ['CU'], blockSignups: true },
    });
    expect(blocked.status).toBe(201);
    profiles.push(blocked.body.id);

    const fromCuba = { 'cf-ipcountry': 'CU' };
    const app = await new TestClient().request('/api/auth/application?country=DE', { headers: fromCuba });
    expect(app.body).toMatchObject({ blocked: true, suggestedCountry: 'CU' });
    expect(app.body.message).toMatch(/Cuba/);
    const email = uniqueEmail(`onb-${run}`);
    expect((await register({ email }, fromCuba)).status).toBe(403);
    expect(await prisma.user.count({ where: { email } })).toBe(0);
    // Unknown or Tor: not used
    expect(
      (await new TestClient().request('/api/auth/application', { headers: { 'cf-ipcountry': 'T1' } })).body
        .suggestedCountry,
    ).toBeNull();

    // An auto-approve rule for Luxembourg
    const cur = await risk.request('/api/admin/compliance/application');
    await application({
      rules: [
        ...cur.body.rules,
        { name: `Luxembourg ${run}`, countries: ['LU'], partnerType: null, answers: [] },
      ],
    });
    const same = uniqueEmail(`onb-${run}`);
    expect((await register({ email: same, country: 'LU' }, { 'cf-ipcountry': 'LU' })).status).toBe(200);
    const elsewhere = uniqueEmail(`onb-${run}`);
    expect((await register({ email: elsewhere, country: 'LU' }, { 'cf-ipcountry': 'FR' })).status).toBe(200);
    const [u1, u2] = await Promise.all(
      [same, elsewhere].map((e) =>
        prisma.user.findUniqueOrThrow({ where: { email: e }, include: { affiliates: true } }),
      ),
    );
    expect(u1.status).toBe('ACTIVE');
    expect(u1.affiliates[0]?.signupIpCountry).toBe('LU');
    expect(u2.status).toBe('PENDING');
    expect(u2.affiliates[0]?.signupIpCountry).toBe('FR');
    const staff = await risk.request(`/api/admin/affiliates/${u2.affiliates[0]?.id}/compliance`);
    expect(staff.body.signup).toMatchObject({ ipCountry: 'FR', ipCountryDiffers: true });
    await application({ rules: cur.body.rules });
  });
});

describe('identity checks through Sumsub (ONB-5)', () => {
  let accountId: string;

  beforeAll(async () => {
    const made = await risk.request('/api/admin/identity-providers', {
      json: {
        provider: 'sumsub',
        name: `Sumsub sim ${run}`,
        environment: 'SIMULATOR',
        baseUrl: `${SIM}/sumsub`,
        credentials: SIM_SUMSUB,
      },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    accountId = made.body.account.id;
    accounts.push(accountId);
    const profile = await risk.request('/api/admin/compliance/profiles', {
      json: {
        name: `Malta ${run}`,
        countries: ['MT'],
        requirements: [{ type: 'IDENTITY_CHECK', label: 'Identity check' }],
      },
    });
    expect(profile.status, JSON.stringify(profile.body)).toBe(201);
    profiles.push(profile.body.id);
  });

  async function maltese() {
    const p = await createTestUser({ role: 'AFFILIATE', compliance: 'none', prefix: `idc-${run}` });
    const id = p.affiliate?.id as string;
    await prisma.affiliate.update({ where: { id }, data: { country: 'MT' } });
    await refreshCompliance(prisma, id);
    const c = new TestClient();
    expect((await c.signIn(p.email, p.password)).status).toBe(200);
    return { ...p, id, c };
  }
  /** What the partner does on the provider's page */
  async function sendOnPage(url: string, fields: Record<string, string>) {
    const res = await fetch(url, { method: 'POST', body: new URLSearchParams(fields) });
    expect(res.status).toBe(200);
    return res.text();
  }

  it('lets staff set up, test and switch on the account; keys are never sent back', async () => {
    const list = await risk.request('/api/admin/identity-providers');
    const a = list.body.accounts.find((x: { id: string }) => x.id === accountId);
    expect(a).toMatchObject({ status: 'PAUSED', credentialsSet: ['appToken', 'secretKey', 'webhookSecret'] });
    expect(JSON.stringify(list.body)).not.toContain(SIM_SUMSUB.secretKey);
    expect(a.webhookUrl).toMatch(/\/api\/webhook\/identity\/sumsub$/);
    expect(list.body.accounts.some((x: { name: string }) => x.name.startsWith('Placeholder'))).toBe(false);

    // Not without compliance.manage; live is refused on this server
    const { client: analyst } = await signInStaff('analyst');
    expect(
      (await analyst.request(`/api/admin/identity-providers/${accountId}/test`, { method: 'POST' })).status,
    ).toBe(403);
    expect(
      (
        await risk.request(`/api/admin/identity-providers/${accountId}`, {
          method: 'PUT',
          json: { environment: 'LIVE' },
        })
      ).status,
    ).toBe(400);

    const test = await risk.request(`/api/admin/identity-providers/${accountId}/test`, { method: 'POST' });
    expect(test.body).toMatchObject({ ok: true });
    const on = await risk.request(`/api/admin/identity-providers/${accountId}`, {
      method: 'PUT',
      json: { status: 'ACTIVE' },
    });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'identity_provider.created', objectId: accountId },
    });
    expect(JSON.stringify(audit.payload)).not.toContain(SIM_SUMSUB.secretKey);
  });

  it('verifies a partner on the provider page and sets their verified name (webhooks)', async () => {
    await sim('mode', { outcome: 'approve' });
    const p = await maltese();
    const comp = await p.c.request('/api/affiliate/compliance');
    expect(comp.body.items[0]).toMatchObject({
      type: 'IDENTITY_CHECK',
      status: 'MISSING',
      identityStatus: null,
    });
    expect(comp.body.identity.available).toBe(true);
    // Documents cannot be uploaded for an identity check
    const f = new FormData();
    f.set('file', new Blob(['%PDF-1.4\n%%EOF\n'], { type: 'application/pdf' }), 'id.pdf');
    f.set('requirementId', comp.body.items[0].requirementId);
    expect((await p.c.request('/api/affiliate/compliance/documents', { form: f })).status).toBe(404);

    const start = await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    expect(start.body.url).toMatch(/\/identity\/sumsub\/websdk\//);
    const started = await p.c.request('/api/affiliate/compliance');
    expect(started.body.items[0]).toMatchObject({ status: 'MISSING', identityStatus: 'STARTED' });

    const html = await sendOnPage(start.body.url, { firstName: 'Maria', lastName: 'Borg', country: 'MLT' });
    expect(html).toMatch(/Your documents were sent/);
    expect(html).toMatch(/affiliate\/compliance\?identity=back/);

    const check = await prisma.identityCheck.findFirstOrThrow({
      where: { affiliateId: p.id, providerId: accountId },
    });
    expect(check).toMatchObject({ status: 'APPROVED', verifiedName: 'Maria Borg', verifiedCountry: 'MT' });
    const a = await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } });
    expect(a).toMatchObject({ verifiedName: 'Maria Borg', verifiedNameSource: 'sumsub' });
    const done = await p.c.request('/api/affiliate/compliance');
    expect(done.body.items[0]).toMatchObject({ status: 'OK', identityStatus: 'APPROVED' });
    expect(done.body.state).toBe('COMPLETE');
    expect(await prisma.emailMessage.count({ where: { affiliateId: p.id, kind: 'identity_verified' } })).toBe(
      1,
    );
    // Verified: no new link
    expect((await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' })).status).toBe(409);

    const staff = await risk.request(`/api/admin/affiliates/${p.id}/compliance`);
    expect(staff.body.identity.checks[0]).toMatchObject({ status: 'APPROVED', verifiedName: 'Maria Borg' });
    expect(staff.body.payee.verifiedName).toBe('Maria Borg');
  });

  it('asks for the ID again, tells staff when the country differs, and refuses unsigned webhooks', async () => {
    await sim('mode', { outcome: 'retry', clientComment: 'The photo is blurred.' });
    const p = await maltese();
    const start = await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' });
    await sendOnPage(start.body.url, { firstName: 'Joe', lastName: 'Vella', country: 'ITA' });
    const comp = await p.c.request('/api/affiliate/compliance');
    expect(comp.body.items[0]).toMatchObject({
      status: 'REJECTED',
      identityStatus: 'RETRY',
      detail: 'The photo is blurred.',
    });
    expect(await prisma.emailMessage.count({ where: { affiliateId: p.id, kind: 'identity_retry' } })).toBe(1);
    // They may send it again
    expect((await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' })).status).toBe(200);

    const forged = await fetch(`${BASE_URL}/api/webhook/identity/sumsub`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-payload-digest': 'f'.repeat(64),
        'x-payload-digest-alg': 'HMAC_SHA256_HEX',
      },
      body: JSON.stringify({
        type: 'applicantReviewed',
        externalUserId: `${p.id}-individual`,
        reviewResult: { reviewAnswer: 'GREEN' },
      }),
    });
    expect(forged.status).toBe(401);
    expect((await prisma.identityCheck.findFirstOrThrow({ where: { affiliateId: p.id } })).status).toBe(
      'RETRY',
    );

    // Sent again and approved, with an Italian ID while the partner said Malta: staff are told
    await sim('mode', { outcome: 'approve' });
    const again = await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' });
    await sendOnPage(again.body.url, { firstName: 'Joe', lastName: 'Vella', country: 'ITA' });
    const check = await prisma.identityCheck.findFirstOrThrow({ where: { affiliateId: p.id } });
    expect(
      await prisma.notification.count({
        where: { kind: 'staff.identity', dedupeKey: { startsWith: `identity:${check.id}:country` } },
      }),
    ).toBeGreaterThan(0);
    expect(check).toMatchObject({ status: 'APPROVED', verifiedCountry: 'IT' });
  });

  it('asks a partner checked as a person again when they become a company', async () => {
    await sim('mode', { outcome: 'approve' });
    const p = await maltese();
    const start = await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' });
    await sendOnPage(start.body.url, { firstName: 'Rita', lastName: 'Zammit', country: 'MLT' });
    expect((await p.c.request('/api/affiliate/compliance')).body.state).toBe('COMPLETE');

    const changed = await risk.request(`/api/admin/affiliates/${p.id}/compliance`, {
      method: 'PUT',
      json: { partnerType: 'COMPANY' },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const now = await p.c.request('/api/affiliate/compliance');
    expect(now.body.items[0]).toMatchObject({ status: 'MISSING', identityStatus: null });
    expect(now.body.identity.newest).toBeNull();
    expect((await risk.request(`/api/admin/affiliates/${p.id}/identity`, { method: 'POST' })).status).toBe(
      404,
    );

    // Their company is its own applicant, at the company level; the person's approval is kept
    const company = await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' });
    expect(company.status, JSON.stringify(company.body)).toBe(200);
    const asked = await risk.request(`/api/admin/affiliates/${p.id}/identity`, { method: 'POST' });
    expect(asked.body).toMatchObject({ status: 'STARTED' });
    await sendOnPage(company.body.url, { companyName: 'Zammit Trading Ltd', country: 'MLT' });
    const rows = await prisma.identityCheck.findMany({
      where: { affiliateId: p.id },
      orderBy: { startedAt: 'asc' },
    });
    expect(rows.map((r) => [r.partnerType, r.levelName, r.status, r.verifiedName])).toEqual([
      ['INDIVIDUAL', 'basic-kyc-level', 'APPROVED', 'Rita Zammit'],
      ['COMPANY', 'basic-kyb-level', 'APPROVED', 'Zammit Trading Ltd'],
    ]);
    expect(new Set(rows.map((r) => r.applicantId)).size).toBe(2);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } })).verifiedName).toBe(
      'Zammit Trading Ltd',
    );
    expect((await p.c.request('/api/affiliate/compliance')).body.state).toBe('COMPLETE');
  });

  it('settles a check by the worker pass when the webhook is lost, and staff can ask again', async () => {
    await sim('mode', { outcome: 'manual' });
    const lost = await sim('config', { webhookUrl: 'http://127.0.0.1:9/lost' });
    expect(lost.webhookUrl).toMatch(/lost/);
    try {
      const p = await maltese();
      const start = await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' });
      await sendOnPage(start.body.url, { firstName: 'Anna', lastName: 'Camilleri', country: 'MLT' });
      expect((await prisma.identityCheck.findFirstOrThrow({ where: { affiliateId: p.id } })).status).toBe(
        'STARTED',
      );

      // Staff ask the provider: under review now
      const asked = await risk.request(`/api/admin/affiliates/${p.id}/identity`, { method: 'POST' });
      expect(asked.body).toMatchObject({ status: 'PENDING', changed: true });
      await sim('review', { externalUserId: `${p.id}-individual`, answer: 'GREEN' });
      await prisma.identityCheck.updateMany({
        where: { affiliateId: p.id },
        data: { nextCheckAt: new Date(Date.now() - 1000) },
      });
      const r = await runIdentityChecks(prisma);
      const mine = r.results.find((x) => x.affiliateId === p.id);
      expect(mine).toMatchObject({ status: 'APPROVED', changed: true, verifiedName: 'Anna Camilleri' });
      expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } })).verifiedName).toBe(
        'Anna Camilleri',
      );
    } finally {
      await sim('config', {
        webhookUrl: `${BASE_URL}/api/webhook/identity/sumsub`,
      });
    }
  });

  it('keeps an account partners were checked with', async () => {
    const del = await risk.request(`/api/admin/identity-providers/${accountId}`, { method: 'DELETE' });
    expect(del.status).toBe(409);
    expect(
      (
        await risk.request(`/api/admin/identity-providers/${accountId}`, {
          method: 'PUT',
          json: { status: 'PAUSED' },
        })
      ).status,
    ).toBe(200);
    // Nothing on: partners are told it opens soon
    const p = await maltese();
    expect((await p.c.request('/api/affiliate/compliance')).body.identity.available).toBe(false);
    expect((await p.c.request('/api/affiliate/compliance/identity', { method: 'POST' })).status).toBe(409);
  });
});

describe('virus scanning of uploads', () => {
  // The clamd stand-in reports files with this mark as infected (not the real EICAR file, so local
  // virus scanners leave this source alone)
  const infected = () =>
    new Blob([`%PDF-1.4\n% ${'EICAR-STANDARD'}-ANTIVIRUS-TEST-FILE ${run}\n%%EOF\n`], {
      type: 'application/pdf',
    });
  const clean = () => new Blob([`%PDF-1.4\n% clean ${run}\n%%EOF\n`], { type: 'application/pdf' });
  const clamd = (down: boolean) =>
    fetch(`${SIM_ROOT}/clamd/_sim/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ down }),
    });

  it('refuses infected documents and creatives, keeps clean ones, and fails closed', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', compliance: 'none', prefix: `scan-${run}` });
    const id = p.affiliate?.id as string;
    await prisma.affiliate.update({ where: { id }, data: { country: 'DE' } });
    await refreshCompliance(prisma, id);
    const c = new TestClient();
    expect((await c.signIn(p.email, p.password)).status).toBe(200);
    const comp = await c.request('/api/affiliate/compliance');
    await c.request('/api/affiliate/compliance/agreements', {
      json: { versionIds: comp.body.agreementsDue },
    });
    const req = comp.body.items.find((i: { type: string }) => i.type === 'TAX_FORM').requirementId;
    const upload = (file: Blob) => {
      const f = new FormData();
      f.set('file', file, 'w8.pdf');
      f.set('requirementId', req);
      return c.request('/api/affiliate/compliance/documents', { form: f });
    };

    const bad = await upload(infected());
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatch(/did not pass our virus check/);
    expect(await prisma.complianceDocument.count({ where: { affiliateId: id } })).toBe(0);

    const good = await upload(clean());
    expect(good.status, JSON.stringify(good.body)).toBe(201);
    const doc = await prisma.complianceDocument.findFirstOrThrow({ where: { affiliateId: id } });
    expect(doc.scannedWith).toMatch(/ClamAV/);
    expect(doc.scannedAt).toBeTruthy();

    await clamd(true);
    try {
      const down = await upload(clean());
      expect(down.status).toBe(503);
      expect(down.body.error).toMatch(/can’t check files for viruses/);
    } finally {
      await clamd(false);
    }

    // Creatives too: a GIF by its first bytes, with and without the mark
    const gif = (mark: string) => {
      const f = new FormData();
      const head = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x2c, 0x01, 0xfa, 0x00, 0, 0, 0]);
      f.set('file', new Blob([head, mark], { type: 'image/gif' }), 'banner.gif');
      f.set('name', `Scan ${run}`);
      f.set('kind', 'BANNER');
      return f;
    };
    const cr = await admin.request('/api/admin/creatives', { form: gif(await infected().text()) });
    expect(cr.status, JSON.stringify(cr.body)).toBe(422);
    expect(await prisma.creative.count({ where: { name: `Scan ${run}` } })).toBe(0);
    const ok = await admin.request('/api/admin/creatives', { form: gif('clean') });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    await prisma.creative.delete({ where: { id: ok.body.id } });
  });
});

describe('S3 storage adapter against the simulator', () => {
  it('stores, reads and deletes objects, signed', async () => {
    const { S3Client } = await import('@fb/shared/s3');
    const s3 = new S3Client({
      bucket: 'fb-sim',
      region: 'us-east-1',
      accessKeyId: 'sim-s3-access',
      secretAccessKey: 'sim-s3-secret',
      endpoint: `${SIM_ROOT}/s3`,
      pathStyle: true,
      prefix: `test-${run}`,
    });
    const key = `documents/${run}.bin`;
    const bytes = new TextEncoder().encode(`hello ${run}`);
    await s3.put(key, bytes);
    expect(new TextDecoder().decode(await s3.get(key))).toBe(`hello ${run}`);
    await s3.delete(key);
    await expect(s3.get(key)).rejects.toThrow();
    await s3.delete(key); // gone already: fine
    const wrong = new S3Client({
      bucket: 'fb-sim',
      region: 'us-east-1',
      accessKeyId: 'sim-s3-access',
      secretAccessKey: 'not-the-secret',
      endpoint: `${SIM_ROOT}/s3`,
      pathStyle: true,
    });
    await expect(wrong.put('x', bytes)).rejects.toThrow();
  });
});
