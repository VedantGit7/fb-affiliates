/**
 * Step 4.8 against the running app and the simulators (SPEC APP-1): third-party apps. With every
 * app off nothing outside is allowed or loaded; each app loads only for the people, countries and
 * pages chosen, never on payout or settings pages and never while staff are signed in as a
 * partner; the CRM gets only the chosen fields and only changes, and forgets erased partners; tours
 * are shown once per version; the help chatbot answers only from the help texts and says when it
 * does not know. Every setting is saved on screen and audited. The settings are one row per brand,
 * so this file puts the brand's own back.
 */

import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type AppSettings as Row } from '@fb/db';
import { APPS_DEFAULTS, type AppsSettings } from '@fb/shared/apps';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, setPartnerStatus } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
const brandId = DEFAULT_BRAND_ID;
const SIM = (process.env.APPS_SIMULATOR_URL || 'http://127.0.0.1:4010/apps').replace(/\/+$/, '');
const AI = process.env.AI_SIMULATOR_URL || 'http://127.0.0.1:4010/ai';
const SIM_ORIGIN = new URL(SIM).origin;
const run = randomBytes(3).toString('hex');
const CRISP = '1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f';
let admin: Staff;
let marketing: Staff;
let analyst: Staff;
let finance: Staff;
let manager: Staff;
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;
const pa = new TestClient();
const pb = new TestClient();
let before: Row | null = null;

async function partner(country: string) {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  await prisma.user.update({ where: { id: p.user.id }, data: { name: `Apps ${run} Tester` } });
  await prisma.affiliate.update({ where: { id: p.affiliate.id }, data: { country } });
  return { ...p, affiliate: p.affiliate };
}

const call = async (base: string, p: string, json?: unknown) => {
  const res = await fetch(`${base}${p}`, {
    method: json === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  return res.json();
};
const simLog = (): Promise<{
  hits: unknown[];
  crm: { path: string; auth: string | null; body: unknown }[];
  contacts: { id: string; properties: Record<string, string> }[];
}> => call(SIM, '/_sim/log');
const aiNext = (text: string) => call(AI, '/_sim/next', { text });
const aiCount = async () => ((await call(AI, '/_sim/log')).requests as unknown[]).length;

const save = (app: string, value: unknown, who = admin) =>
  who.client.request('/api/admin/apps', { method: 'PUT', json: { app, value } });
const config = (who = pa) => who.request('/api/affiliate/apps');
const csp = async (path: string, who = pa) => {
  const r = await who.request(path);
  return r.headers.get('content-security-policy') ?? '';
};
const chat = (o: Partial<AppsSettings['chat']> & { secret?: string | null } = {}) => ({
  enabled: true,
  provider: 'crisp',
  accountId: CRISP,
  identify: false,
  audiences: ['partners'],
  countries: [],
  pages: ['/affiliate'],
  ...o,
});
const gtm = (o: Partial<AppsSettings['gtm']> = {}) => ({
  enabled: true,
  containerId: 'GTM-TEST123',
  extraOrigins: [],
  sendPartner: true,
  audiences: ['partners'],
  countries: [],
  pages: ['/affiliate/reports'],
  ...o,
});
const crm = (o: Partial<AppsSettings['crm']> & { token?: string | null } = {}) => ({
  enabled: true,
  provider: 'hubspot',
  fields: [
    { key: 'email', property: 'email', on: true },
    { key: 'firstname', property: 'firstname', on: true },
    { key: 'country', property: 'country', on: true },
    { key: 'phone', property: 'phone', on: false },
    { key: 'referralCode', property: 'fb_code', on: true },
  ],
  statuses: ['ACTIVE'],
  countries: ['AQ'],
  everyMinutes: 1440,
  ...o,
});
const bot = (o: Partial<AppsSettings['chatbot']> = {}) => ({
  ...APPS_DEFAULTS.chatbot,
  enabled: true,
  audiences: ['partners', 'staff'],
  ...o,
});
const allOff = async () => {
  for (const app of ['chat', 'gtm', 'crm', 'tours', 'chatbot'] as const)
    expect((await save(app, { ...APPS_DEFAULTS[app], enabled: false })).status).toBe(200);
};

beforeAll(async () => {
  [admin, marketing, analyst, finance, manager] = await Promise.all([
    signInStaff(),
    signInStaff('marketing'),
    signInStaff('analyst'),
    signInStaff('finance'),
    signInStaff('affiliate_manager'),
  ]);
  before = await prisma.appSettings.findUnique({ where: { brandId } });
  await prisma.appSettings.deleteMany({ where: { brandId } });
  [a, b] = await Promise.all([partner('AQ'), partner('DE')]);
  await Promise.all([pa.signIn(a.email, a.password), pb.signIn(b.email, b.password)]);
  await call(SIM, '/_sim/reset', {});
  await call(AI, '/_sim/reset', {});
  // The settings are kept for a few seconds in the app: a save clears them
  await allOff();
});

afterAll(async () => {
  await call(SIM, '/_sim/reset', {});
  await call(AI, '/_sim/reset', {});
  const ids = [a.affiliate.id, b.affiliate.id];
  await prisma.aiRun.deleteMany({ where: { affiliateId: { in: ids } } });
  await prisma.aiRun.deleteMany({ where: { userId: admin.user.id, kind: 'help' } });
  await prisma.crmContact.deleteMany({ where: { brandId, affiliateId: { in: ids } } });
  await prisma.crmSyncRun.deleteMany({
    where: { brandId, byId: { in: [admin.user.id, marketing.user.id] } },
  });
  await prisma.appSettings.deleteMany({ where: { brandId } });
  if (before)
    await prisma.appSettings.create({
      data: { ...before, settings: before.settings as object, secrets: before.secrets as object },
    });
  // Clear the app’s kept copy
  await admin.client.request('/api/admin/apps', {
    method: 'PUT',
    json: {
      app: 'tours',
      value: (before?.settings as AppsSettings | undefined)?.tours ?? APPS_DEFAULTS.tours,
    },
  });
  if (!before) await prisma.appSettings.deleteMany({ where: { brandId } });
  await cleanup();
});

describe('Who may see and change the apps', () => {
  it('view and manage are separate; finance sees nothing', async () => {
    expect((await analyst.client.request('/api/admin/apps')).status).toBe(200);
    expect((await manager.client.request('/api/admin/apps')).status).toBe(200);
    expect((await finance.client.request('/api/admin/apps')).status).toBe(403);
    expect((await save('gtm', gtm({ enabled: false }), analyst)).status).toBe(403);
    expect((await save('gtm', gtm({ enabled: false }), manager)).status).toBe(403);
    expect((await save('gtm', gtm({ enabled: false }), marketing)).status).toBe(200);
    // Sending to the CRM needs every partner in reach
    await prisma.user.update({ where: { id: manager.user.id }, data: { dataScope: 'ASSIGNED' } });
    expect((await manager.client.request('/api/admin/apps/crm')).status).toBe(403);
    await allOff();
  });
});

describe('With every app off', () => {
  it('nothing outside is allowed or loaded, on any page', async () => {
    const c = await config();
    expect(c.status).toBe(200);
    expect(c.body.scripts).toEqual([]);
    expect(c.body.tours).toEqual([]);
    expect(c.body.chatbot).toBeNull();
    expect(c.body.live).toBe(false);
    for (const p of ['/affiliate', '/affiliate/links', '/affiliate/reports', '/affiliate/payouts']) {
      const policy = await csp(p);
      expect(policy, p).toContain("connect-src 'self'");
      expect(policy, p).not.toContain(SIM_ORIGIN);
      expect(policy, p).not.toMatch(/crisp|intercom|googletagmanager/);
    }
  });
  it('the privacy list says every app is off', async () => {
    const v = await admin.client.request('/api/admin/apps');
    expect(v.body.privacy.every((p: { on: boolean }) => !p.on)).toBe(true);
    expect(v.body.privacy.map((p: { app: string }) => p.app)).toEqual([
      'chat',
      'gtm',
      'crm',
      'tours',
      'chatbot',
    ]);
  });
});

describe('Checks on what is saved', () => {
  it('refuses what could never be safe or would not work', async () => {
    const bad: [string, unknown][] = [
      ['chat', chat({ accountId: '' })],
      ['chat', chat({ accountId: 'not-a-crisp-id' })],
      ['chat', chat({ audiences: ['partners', 'staff'] })],
      ['chat', chat({ pages: ['/affiliate/payouts'] })],
      ['chat', chat({ pages: ['/admin'] })],
      ['chat', chat({ countries: ['Germany'] })],
      ['gtm', gtm({ containerId: 'UA-1234' })],
      ['gtm', gtm({ extraOrigins: ['http://insecure.example.com'] })],
      ['gtm', gtm({ extraOrigins: ['https://example.com/path'] })],
      ['crm', crm({ fields: [{ key: 'email', property: 'mail', on: true }] })],
      ['crm', crm({ statuses: [] })],
      ['crm', crm({ everyMinutes: 1 })],
      [
        'tours',
        {
          enabled: true,
          tours: [
            {
              ...APPS_DEFAULTS.tours.tours[0],
              steps: [
                { page: '/affiliate', target: '<img onerror=x>', title: { en: 'x' }, text: { en: 'y' } },
              ],
            },
          ],
        },
      ],
      [
        'tours',
        {
          enabled: true,
          tours: [{ ...APPS_DEFAULTS.tours.tours[0], audience: 'staff' }],
        },
      ],
      ['chatbot', bot({ welcome: { en: '', es: 'Hola' } })],
      [
        'chatbot',
        bot({
          articles: [
            {
              key: 'x',
              audience: 'all',
              active: true,
              title: { en: 'Contact' },
              body: { en: 'Write to help@example.com' },
            },
          ],
        }),
      ],
      ['nope', {}],
    ];
    for (const [app, value] of bad) {
      const r = await save(app, value);
      expect(r.status, `${app}: ${JSON.stringify(value).slice(0, 120)}`).toBe(400);
      expect(typeof r.body.error).toBe('string');
    }
  });
});

describe('Support chat and tag manager', () => {
  it('a save is audited with before and after, and shows where it is used', async () => {
    const r = await save('chat', chat());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.settings.chat.accountId).toBe(CRISP);
    expect(r.body.privacy.find((p: { app: string }) => p.app === 'chat').on).toBe(true);
    const log = await prisma.auditLog.findFirst({
      where: { action: 'apps.settings', actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    const payload = log?.payload as {
      app: string;
      before: { enabled: boolean };
      after: { enabled: boolean };
    };
    expect(payload.app).toBe('chat');
    expect(payload.before.enabled).toBe(false);
    expect(payload.after.enabled).toBe(true);
    // Saving the same again writes no audit line
    const n = await prisma.auditLog.count({ where: { action: 'apps.settings', actorId: admin.user.id } });
    await save('chat', chat());
    expect(await prisma.auditLog.count({ where: { action: 'apps.settings', actorId: admin.user.id } })).toBe(
      n,
    );
  });
  it('loads from the simulator, only on the chosen pages, and opens the policy only there', async () => {
    const c = await config();
    expect(c.body.scripts).toHaveLength(1);
    expect(c.body.scripts[0]).toMatchObject({ app: 'crisp', pages: ['/affiliate'] });
    expect(c.body.scripts[0].src).toBe(`${SIM}/crisp/l.js`);
    expect(c.body.scripts[0].init.CRISP_WEBSITE_ID).toBe(CRISP);
    expect(c.body.scripts[0].init.$crisp).toEqual([]);
    expect(await csp('/affiliate')).toContain(SIM_ORIGIN);
    expect(await csp('/affiliate/links')).not.toContain(SIM_ORIGIN);
    expect(await csp('/affiliate/payouts')).not.toContain(SIM_ORIGIN);
    expect(await csp('/affiliate/settings')).not.toContain(SIM_ORIGIN);
  });
  it('only for the chosen countries', async () => {
    await save('chat', chat({ countries: ['AQ'] }));
    expect((await config(pa)).body.scripts).toHaveLength(1);
    expect((await config(pb)).body.scripts).toEqual([]);
  });
  it('tells the chat who the partner is only when asked; the secret is kept encrypted and never shown', async () => {
    const secret = `sec-${randomBytes(12).toString('hex')}`;
    const r = await save(
      'chat',
      chat({ provider: 'intercom', accountId: 'abc12345', identify: true, secret }),
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.settings.chat.hasSecret).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(secret);
    const row = await prisma.appSettings.findUniqueOrThrow({ where: { brandId } });
    expect(JSON.stringify(row)).not.toContain(secret);
    const log = await prisma.auditLog.findFirst({
      where: { action: 'apps.settings', actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(log?.payload)).not.toContain(secret);
    expect((log?.payload as { storedValue?: unknown } | null)?.storedValue).toEqual({
      name: 'intercomSecret',
      change: 'replaced',
    });
    const s = (await config()).body.scripts[0];
    expect(s.src).toBe(`${SIM}/intercom/widget/abc12345`);
    expect(s.init.intercomSettings).toMatchObject({
      app_id: 'abc12345',
      email: a.email,
      partner_id: a.affiliate.id,
    });
    expect(s.init.intercomSettings.user_hash).toMatch(/^[0-9a-f]{64}$/);
    // Without “identify” nothing about the partner goes
    await save('chat', chat({ provider: 'intercom', accountId: 'abc12345', identify: false }));
    expect(JSON.stringify((await config()).body.scripts[0])).not.toContain(a.email);
    // Removing the secret
    const gone = await save(
      'chat',
      chat({ provider: 'intercom', accountId: 'abc12345', identify: true, secret: null }),
    );
    expect(gone.body.settings.chat.hasSecret).toBe(false);
  });
  it('the tag manager gets the partner ID and country, never the email', async () => {
    await save('chat', chat({ enabled: false }));
    expect((await save('gtm', gtm())).status).toBe(200);
    const s = (await config()).body.scripts[0];
    expect(s.app).toBe('gtm');
    expect(s.src).toBe(`${SIM}/gtm/gtm.js?id=GTM-TEST123`);
    expect(s.init.dataLayer[0]).toEqual({
      partner_id: a.affiliate.id,
      partner_country: 'AQ',
      audience: 'partners',
    });
    expect(JSON.stringify(s)).not.toContain(a.email);
    expect(await csp('/affiliate/reports')).toContain(SIM_ORIGIN);
    expect(await csp('/affiliate')).not.toContain(SIM_ORIGIN);
  });
  it('no outside script while staff are signed in as the partner', async () => {
    const start = await admin.client.request('/api/auth/impersonation/start', {
      json: { affiliateId: a.affiliate.id, readOnly: true },
    });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    try {
      const c = await config(admin.client);
      expect(c.status).toBe(200);
      expect(c.body.scripts).toEqual([]);
    } finally {
      await admin.client.request('/api/auth/impersonation/stop', { json: {} });
    }
    // Staff never get outside scripts in the back office
    expect((await admin.client.request('/api/admin/apps/me')).body.scripts).toEqual([]);
    await save('gtm', gtm({ enabled: false }));
  });
});

describe('CRM sync (HubSpot, simulator)', () => {
  it('sends the chosen fields of the chosen partners, then only what changed', async () => {
    expect((await admin.client.request('/api/admin/apps/crm', { json: { action: 'sync' } })).status).toBe(
      409,
    );
    const token = `pat-${randomBytes(10).toString('hex')}`;
    const r = await save('crm', crm({ token }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.settings.crm.hasToken).toBe(true);
    expect(JSON.stringify(await prisma.appSettings.findUniqueOrThrow({ where: { brandId } }))).not.toContain(
      token,
    );
    const test = await admin.client.request('/api/admin/apps/crm', { json: { action: 'test' } });
    expect(test.body.ok).toBe(true);

    const first = await admin.client.request('/api/admin/apps/crm', { json: { action: 'sync' } });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.run.error).toBeNull();
    expect(first.body.run.sent).toBeGreaterThanOrEqual(1);
    const log = await simLog();
    const mine = log.contacts.find((c) => c.properties.email === a.email.toLowerCase());
    expect(mine?.properties).toMatchObject({
      country: 'AQ',
      firstname: 'Apps',
      fb_code: a.affiliate.referralCode,
    });
    expect(mine?.properties).not.toHaveProperty('phone');
    expect(log.contacts.some((c) => c.properties.email === b.email.toLowerCase())).toBe(false);
    expect(log.crm.every((x) => x.auth === 'Bearer sim-hubspot-token')).toBe(true);
    const contact = await prisma.crmContact.findUniqueOrThrow({ where: { affiliateId: a.affiliate.id } });
    expect(contact.externalId).toBe(mine?.id);

    const again = await admin.client.request('/api/admin/apps/crm', { json: { action: 'sync' } });
    expect(again.body.run.sent).toBe(0);
    expect(again.body.run.unchanged).toBeGreaterThanOrEqual(1);

    await prisma.user.update({ where: { id: a.user.id }, data: { name: `Changed ${run}` } });
    const changed = await admin.client.request('/api/admin/apps/crm', { json: { action: 'sync' } });
    expect(changed.body.run.sent).toBe(1);
    expect(
      (await simLog()).contacts.find((c) => c.properties.email === a.email.toLowerCase())?.properties
        .firstname,
    ).toBe('Changed');
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'apps.crm_sync', actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ sent: 1 });
  });
  it('a CRM error is kept on the run, and the partner is sent again next time', async () => {
    await prisma.user.update({ where: { id: a.user.id }, data: { name: `Again ${run}` } });
    await call(SIM, '/_sim/next', { status: 500 });
    const failed = await admin.client.request('/api/admin/apps/crm', { json: { action: 'sync' } });
    expect(failed.body.run.failed).toBe(1);
    expect(failed.body.run.error).toMatch(/500/);
    const runs = await admin.client.request('/api/admin/apps/crm');
    expect(runs.body.failing).toBeGreaterThanOrEqual(1);
    const retry = await admin.client.request('/api/admin/apps/crm', { json: { action: 'sync' } });
    expect(retry.body.run.sent).toBe(1);
    expect(retry.body.run.error).toBeNull();
  });
});

describe('Guided tours', () => {
  it('shows a tour once per version; partners and staff get their own', async () => {
    expect((await save('tours', { ...APPS_DEFAULTS.tours, enabled: true })).status).toBe(200);
    const c = await config();
    expect(c.body.tours.map((t: { key: string }) => t.key)).toEqual(['welcome']);
    expect(c.body.tours[0].seen).toBe(false);
    expect(c.body.tours[0].steps[1].target).toBe('[data-tour="/affiliate/links"]');
    const staff = await admin.client.request('/api/admin/apps/me');
    expect(staff.body.tours.map((t: { key: string }) => t.key)).toEqual(['staff-start']);

    expect(
      (await pa.request('/api/affiliate/apps/tours/welcome', { json: { version: 1, status: 'skipped' } }))
        .status,
    ).toBe(200);
    expect((await config()).body.tours[0].seen).toBe(true);
    expect((await pa.request('/api/affiliate/apps/tours/nope', { json: { version: 1 } })).status).toBe(404);
    expect(
      (
        await admin.client.request('/api/admin/apps/me/tours/staff-start', {
          json: { version: 1, status: 'done' },
        })
      ).status,
    ).toBe(200);

    // A changed tour (new version and new text) is shown again, in the partner’s language
    const tours = structuredClone(APPS_DEFAULTS.tours);
    tours.enabled = true;
    const welcome = tours.tours[0];
    if (!welcome?.steps[0]) throw new Error('no example tour');
    welcome.version = 2;
    welcome.steps[0].title = { en: `Hello ${run}`, es: `Hola ${run}` };
    expect((await save('tours', tours)).status).toBe(200);
    await prisma.user.update({ where: { id: a.user.id }, data: { locale: 'es' } });
    const after = await config();
    expect(after.body.tours[0].seen).toBe(false);
    expect(after.body.tours[0].steps[0].title).toBe(`Hola ${run}`);
    await prisma.user.update({ where: { id: a.user.id }, data: { locale: 'en' } });
    expect((await prisma.appTourView.findMany({ where: { userId: a.user.id } })).length).toBe(1);
  });
});

describe('Help chatbot', () => {
  it('answers from the help texts and names the ones it used', async () => {
    expect((await save('chatbot', bot())).status).toBe(200);
    const c = await config();
    expect(c.body.chatbot.welcome).toContain('Ask a question');
    expect(c.body.chatbot.articles.map((x: { key: string }) => x.key)).toEqual(['when-paid', 'make-link']);
    const r = await pa.request('/api/affiliate/apps/help', {
      json: { question: 'When am I paid for my commissions?' },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.known).toBe(true);
    expect(r.body.answer).toMatch(/^Commissions are approved/);
    expect(r.body.sources.map((s: { key: string }) => s.key)).toEqual(['when-paid']);
    const run1 = await prisma.aiRun.findFirst({
      where: { affiliateId: a.affiliate.id, kind: 'help' },
      orderBy: { createdAt: 'desc' },
    });
    expect(run1?.status).toBe('answered');
  });
  it('answers in the partner’s language', async () => {
    await prisma.user.update({ where: { id: a.user.id }, data: { locale: 'es' } });
    const r = await pa.request('/api/affiliate/apps/help', { json: { question: '¿Cuándo me pagan?' } });
    await prisma.user.update({ where: { id: a.user.id }, data: { locale: 'en' } });
    expect(r.body.known).toBe(true);
    expect(r.body.answer).toMatch(/^Las comisiones se aprueban/);
    expect(r.body.sources[0].title).toBe('¿Cuándo me pagan?');
  });
  it('says it does not know, without asking the AI, when no help text matches', async () => {
    const n = await aiCount();
    const r = await pa.request('/api/affiliate/apps/help', {
      json: { question: 'What is the weather in Paris?' },
    });
    expect(r.body).toMatchObject({ known: false, sources: [] });
    expect(r.body.answer).toBe(APPS_DEFAULTS.chatbot.unknown.en);
    expect(await aiCount()).toBe(n);
  });
  it('never shows a bad answer: a made-up number, a text it was not given, a link, or no JSON', async () => {
    const bad = [
      JSON.stringify({ known: true, answer: 'You are paid within 3 days.', sources: ['when-paid'] }),
      JSON.stringify({
        known: true,
        answer: 'Commissions are approved after the hold period.',
        sources: ['secret-doc'],
      }),
      JSON.stringify({ known: true, answer: 'See https://example.com for payouts.', sources: ['when-paid'] }),
      JSON.stringify({ known: true, answer: 'Commissions are approved.', sources: [] }),
      'Commissions are approved.',
    ];
    for (const text of bad) {
      await aiNext(text);
      const r = await pa.request('/api/affiliate/apps/help', {
        json: { question: 'When are commissions paid?' },
      });
      expect(r.status).toBe(200);
      expect(r.body.known, text).toBe(false);
      expect(r.body.answer).toBe(APPS_DEFAULTS.chatbot.unknown.en);
    }
    const blocked = await prisma.aiRun.count({
      where: { affiliateId: a.affiliate.id, kind: 'help', status: 'blocked' },
    });
    expect(blocked).toBe(bad.length);
  });
  it('sends no question that holds an email address', async () => {
    const n = await aiCount();
    const r = await pa.request('/api/affiliate/apps/help', {
      json: { question: 'When is bob@example.com paid?' },
    });
    expect(r.status).toBe(400);
    expect(await aiCount()).toBe(n);
  });
  it('staff get the staff texts; partners not when the chatbot is not for them; a daily limit', async () => {
    const s = await admin.client.request('/api/admin/apps/me/help', {
      json: { question: 'How do I approve a partner?' },
    });
    expect(s.body.known, JSON.stringify(s.body)).toBe(true);
    expect(s.body.sources.map((x: { key: string }) => x.key)).toEqual(['staff-approve']);
    // Partners never see the staff texts
    const p = await pa.request('/api/affiliate/apps/help', {
      json: { question: 'How do I approve a partner?' },
    });
    expect(p.body.sources.map((x: { key: string }) => x.key)).not.toContain('staff-approve');

    const used = await prisma.aiRun.count({
      where: {
        userId: a.user.id,
        kind: 'help',
        createdAt: { gte: new Date(new Date().toISOString().slice(0, 10)) },
      },
    });
    await save('chatbot', bot({ dailyLimit: used + 1 }));
    expect(
      (await pa.request('/api/affiliate/apps/help', { json: { question: 'How do I make a link?' } })).status,
    ).toBe(200);
    const over = await pa.request('/api/affiliate/apps/help', {
      json: { question: 'How do I make a link?' },
    });
    expect(over.status).toBe(429);

    await save('chatbot', bot({ audiences: ['staff'] }));
    expect((await config()).body.chatbot).toBeNull();
    expect(
      (await pa.request('/api/affiliate/apps/help', { json: { question: 'How do I make a link?' } })).status,
    ).toBe(403);
  });
});

describe('Privacy', () => {
  it('the export holds the tours seen; erasure deletes them and the CRM contact', async () => {
    const exp = await pa.request('/api/affiliate/privacy');
    expect(exp.status).toBe(200);
    expect(exp.body.guidedTours.map((t: { tourKey: string }) => t.tourKey)).toContain('welcome');
    const email = a.email.toLowerCase();
    await setPartnerStatus(a.user.id, 'TERMINATED');
    const r = await admin.client.request(`/api/admin/affiliates/${a.affiliate.id}/privacy`, {
      method: 'DELETE',
      json: { confirm: a.affiliate.referralCode },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await prisma.appTourView.count({ where: { userId: a.user.id } })).toBe(0);
    expect(await prisma.crmContact.count({ where: { affiliateId: a.affiliate.id } })).toBe(0);
    const log = await simLog();
    expect(
      log.crm.some((x) => x.path.endsWith('/gdpr-delete') && JSON.stringify(x.body).includes(email)),
    ).toBe(true);
    expect(log.contacts.some((c) => c.properties.email === email)).toBe(false);
  });
});
