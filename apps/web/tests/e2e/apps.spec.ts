/**
 * Third-party apps in the browser (step 4.8, APP-1), at 800px and on a phone. With every app off,
 * no page of the portal or the back office asks anything of another address. Staff then switch
 * each app on on its screen (support chat, tag manager, CRM sync, guided tours, help chatbot) and
 * change a setting of each. A partner in Spanish gets the chat from the simulator on the dashboard
 * only, is taken through the tour, asks the chatbot, and on payouts the chat is gone because the
 * page is loaded again without it. The settings are one row per brand, so this file puts the
 * brand's own back at the end.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const brandId = DEFAULT_BRAND_ID;
const run = randomUUID().slice(0, 6);
const SIM = (process.env.APPS_SIMULATOR_URL || 'http://127.0.0.1:4010/apps').replace(/\/+$/, '');
const AI = process.env.AI_SIMULATOR_URL || 'http://127.0.0.1:4010/ai';
const SIM_ORIGIN = new URL(SIM).origin;
const OWN = new URL(BASE_URL).origin;
const CRISP = '1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f';
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
let before: { settings: unknown; secrets: unknown; portalLanguages: string[] } | null;
let partner: Awaited<ReturnType<typeof createTestUser>>;
const staffIds: string[] = [];

async function shot(page: Page, name: string) {
  for (const [k, size] of [
    ['800', TABLET],
    ['phone', PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    const wide = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - innerWidth,
        ...[...document.querySelectorAll('main')].map((m) => m.scrollWidth - m.clientWidth),
      ),
    );
    expect(wide, `${name} at ${k} is too wide`).toBeLessThanOrEqual(0);
    if (process.env.WALK_DIR)
      await page.screenshot({ path: `${process.env.WALK_DIR}/apps-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
// This spec's own visitor address, on its calls only: sign-in limits are per address, and a header
// on the whole page would also go to the outside scripts this spec watches
const IP = testIp();
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL, 'x-forwarded-for': IP } });
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'appse2e' });
  staffIds.push(s.user.id);
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
  return s;
}
const simCall = async (base: string, path: string, json?: unknown) =>
  (
    await fetch(`${base}${path}`, {
      method: json === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: json === undefined ? undefined : JSON.stringify(json),
    })
  ).json();
/** Every address the browser asks for that is not this app (data: and blob: are local) */
function outside(context: BrowserContext) {
  const seen: string[] = [];
  context.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith('data:') && !u.startsWith('blob:') && new URL(u).origin !== OWN) seen.push(u);
  });
  return seen;
}
async function sending(page: Page, button: string, path: string, method = 'PUT', status = 200) {
  const answer = page.waitForResponse((r) => r.url().includes(path) && r.request().method() === method);
  await page.getByRole('button', { name: button, exact: true }).click();
  expect((await answer).status(), button).toBe(status);
}
const settings = async () =>
  ((await prisma.appSettings.findUniqueOrThrow({ where: { brandId } })).settings ?? {}) as Record<
    string,
    any
  >;

test.beforeAll(async () => {
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { portalLanguages: true },
  });
  const row = await prisma.appSettings.findUnique({ where: { brandId } });
  before = {
    settings: row?.settings ?? null,
    secrets: row?.secrets ?? null,
    portalLanguages: brand.portalLanguages,
  };
  await prisma.appSettings.deleteMany({ where: { brandId } });
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: ['en', 'es'] } });
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'appse2e' });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });
  await prisma.affiliate.update({ where: { id: partner.affiliate?.id }, data: { country: 'AQ' } });
  await simCall(SIM, '/_sim/reset', {});
  await simCall(AI, '/_sim/reset', {});
});

test.afterAll(async () => {
  await simCall(SIM, '/_sim/reset', {});
  await simCall(AI, '/_sim/reset', {});
  await prisma.aiRun.deleteMany({ where: { affiliateId: partner.affiliate?.id } });
  await prisma.crmContact.deleteMany({ where: { affiliateId: partner.affiliate?.id } });
  await prisma.crmSyncRun.deleteMany({ where: { brandId, byId: { in: staffIds } } });
  await prisma.appSettings.deleteMany({ where: { brandId } });
  if (before?.settings)
    await prisma.appSettings.create({
      data: { brandId, settings: before.settings as object, secrets: (before.secrets ?? {}) as object },
    });
  if (before)
    await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: before.portalLanguages } });
  await cleanup();
});

test.describe.configure({ mode: 'serial' });

test('with every app off, no page asks anything of another address', async ({ browser }) => {
  test.setTimeout(180_000);
  const staffCtx = await browser.newContext({ viewport: TABLET });
  const partnerCtx = await browser.newContext({ viewport: TABLET });
  const seen = [...[staffCtx, partnerCtx].map(outside)];
  await signInStaff(staffCtx);
  await post(partnerCtx, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  const sp = await staffCtx.newPage();
  for (const p of ['/admin', '/admin/apps', '/admin/affiliates', '/admin/reports']) {
    await sp.goto(p);
    await sp.waitForLoadState('networkidle');
  }
  await expect(sp.getByTestId('apps-on')).toHaveCount(0);
  await sp.goto('/admin/apps');
  await expect(sp.getByTestId('apps-on')).toHaveText('All off');
  await expect(sp.getByTestId('apps-simulator')).toBeVisible();
  await shot(sp, '01-admin-off');
  const pp = await partnerCtx.newPage();
  for (const p of [
    '/affiliate',
    '/affiliate/links',
    '/affiliate/creatives',
    '/affiliate/reports',
    '/affiliate/payouts',
    '/affiliate/settings',
  ]) {
    await pp.goto(p);
    await pp.waitForLoadState('networkidle');
  }
  await expect(pp.getByTestId('apps-notice')).toContainText('Ninguna');
  await expect(pp.getByTestId('help-open')).toHaveCount(0);
  for (const s of seen) expect(s, 'requests to other addresses').toEqual([]);
  await staffCtx.close();
  await partnerCtx.close();
});

test('staff switch on and set each app on its screen', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(TABLET);
  await signInStaff(page.context());
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Apps', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/apps/);
  await expect(page.getByTestId('apps-fixed')).toContainText('never load in the back office');

  // Support chat: Crisp, partners, the dashboard only
  await page.getByLabel('Support chat on').click();
  await page.getByLabel('Crisp website ID').fill(CRISP);
  await page.getByLabel('Partners', { exact: true }).check();
  await page.getByLabel('Dashboard', { exact: true }).check();
  for (const other of ['Links', 'Creatives', 'Reports', 'News'])
    await page.getByLabel(other, { exact: true }).uncheck();
  await page.getByLabel('Tell the chat who the partner is').click();
  await sending(page, 'Save chat', '/api/admin/apps');
  await expect(page.getByTestId('apps-on')).toHaveText('1 on');
  let s = await settings();
  expect(s.chat).toMatchObject({
    enabled: true,
    provider: 'crisp',
    accountId: CRISP,
    identify: true,
    pages: ['/affiliate'],
  });
  await shot(page, '02-chat');

  // Tag manager: on Reports, with another address for its tags
  await page.getByRole('tab', { name: 'Tag manager' }).click();
  await page.getByLabel('Tag manager on').click();
  await page.getByLabel('Container ID').fill('GTM-E2E1234');
  await page.getByLabel('Other addresses the tags use').fill('https://stats.example.com');
  await page.getByLabel('Partners', { exact: true }).check();
  for (const other of ['Dashboard', 'Links', 'Creatives'])
    await page.getByLabel(other, { exact: true }).uncheck();
  await page.getByLabel('Reports', { exact: true }).check();
  await sending(page, 'Save tag manager', '/api/admin/apps');
  s = await settings();
  expect(s.gtm).toMatchObject({
    containerId: 'GTM-E2E1234',
    extraOrigins: ['https://stats.example.com'],
    pages: ['/affiliate/reports'],
  });
  // A wrong ID is refused with the reason
  await page.getByLabel('Container ID').fill('UA-1');
  await sending(page, 'Save tag manager', '/api/admin/apps', 'PUT', 400);
  await expect(page.getByText('A container ID looks like GTM-ABC1234')).toBeVisible();
  await page.getByLabel('Container ID').fill('GTM-E2E1234');

  // CRM: a field off, another property name, only Antarctica, then send
  await page.getByRole('tab', { name: 'CRM sync' }).click();
  await page.getByLabel('CRM sync on').click();
  await page.getByLabel('Phone', { exact: true }).uncheck();
  await page.getByLabel('Referral code', { exact: true }).check();
  await page.getByLabel('HubSpot property for Referral code').fill(`code_${run}`);
  await page.getByLabel('Partner countries').fill('AQ');
  await sending(page, 'Save CRM sync', '/api/admin/apps');
  s = await settings();
  expect(s.crm.countries).toEqual(['AQ']);
  expect(s.crm.fields.find((f: { key: string }) => f.key === 'referralCode')).toEqual({
    key: 'referralCode',
    property: `code_${run}`,
    on: true,
  });
  await sending(page, 'Send changes now', '/api/admin/apps/crm', 'POST');
  await expect(page.getByTestId('crm-runs')).toContainText('by staff');
  const hub = await simCall(SIM, '/_sim/log');
  const contact = hub.contacts.find(
    (c: { properties: Record<string, string> }) => c.properties.email === partner.email.toLowerCase(),
  );
  expect(contact?.properties[`code_${run}`]).toBe(partner.affiliate?.referralCode);
  expect(contact?.properties).not.toHaveProperty('phone');
  await shot(page, '03-crm');

  // Tours: on, and a new Spanish title for the first step
  await page.getByRole('tab', { name: 'Guided tours' }).click();
  await page.getByLabel('Guided tours on').click();
  await page.getByLabel('Title in Spanish').first().fill(`Bienvenido ${run}`);
  await sending(page, 'Save tours', '/api/admin/apps');
  s = await settings();
  expect(s.tours.tours[0].steps[0].title.es).toBe(`Bienvenido ${run}`);
  await shot(page, '04-tours');

  // Help chatbot: on for partners and staff, a new Spanish welcome
  await page.getByRole('tab', { name: 'Help chatbot' }).click();
  await page.getByLabel('Help chatbot on').click();
  await page.getByLabel('Staff (back office)').check();
  await page.getByLabel('Welcome in Spanish').fill(`Pregunta lo que quieras ${run}`);
  await sending(page, 'Save help chatbot', '/api/admin/apps');
  s = await settings();
  expect(s.chatbot).toMatchObject({ enabled: true, audiences: ['partners', 'team', 'staff'] });
  expect(s.chatbot.welcome.es).toBe(`Pregunta lo que quieras ${run}`);
  await expect(page.getByTestId('apps-on')).toHaveText('5 on');
  await shot(page, '05-chatbot');

  // The privacy notice follows the settings
  await page.getByRole('tab', { name: 'Privacy notice' }).click();
  await expect(page.getByTestId('apps-privacy')).toContainText('Referral code');
  await expect(page.getByTestId('apps-privacy')).not.toContainText('Phone');
  await shot(page, '06-privacy');

  // Staff get the help chatbot in the back office, from the staff texts
  // The apps are read when a page is loaded
  await page.reload();
  await page.getByTestId('help-open').click();
  await page.getByTestId('help-question').fill('How do I approve a partner?');
  await page.getByTestId('help-question').press('Enter');
  await expect(page.getByTestId('help-answer').last()).toContainText('Open Partners');
  await page.keyboard.press('Escape');
  // The question is in AI history, with the help texts it was given
  await page.goto('/admin/ai?tab=history');
  await page.getByRole('button', { name: 'Help chatbot', exact: true }).click();
  const asked = page.getByTestId('ai-run').filter({ hasText: 'How do I approve a partner?' }).first();
  await asked.getByRole('button').first().click();
  await expect(asked.getByTestId('ai-help-texts')).toContainText('staff-approve');
});

test('a partner in Spanish: chat on the dashboard only, the tour, the chatbot', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(TABLET);
  const seen = outside(page.context());
  await post(page.context(), '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  await page.goto('/affiliate');

  // The tour starts on the dashboard, in Spanish, pointing at the menu
  const tour = page.getByTestId('tour');
  // The first page after signing in can be slow on a cold server
  await expect(tour).toContainText(`Bienvenido ${run}`, { timeout: 20_000 });
  await expect(tour).toContainText('Paso 1 de 4');
  await shot(page, '07-tour');
  await tour.getByTestId('tour-next').click();
  await expect(tour).toContainText('Tus enlaces');
  await tour.getByTestId('tour-next').click();
  await tour.getByTestId('tour-next').click();
  // The last step is on Reports: the page where the tag manager runs is loaded again
  await expect(page).toHaveURL(/\/affiliate\/reports/);
  await expect(page.getByTestId('tour')).toContainText('Tus resultados');
  await page.getByTestId('tour-next').click();
  await expect(page.getByTestId('tour')).toHaveCount(0);
  await expect
    .poll(async () => (await prisma.appTourView.findMany({ where: { userId: partner.user.id } })).length)
    .toBe(1);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __simGtm?: boolean }).__simGtm ?? false))
    .toBe(true);

  // The chat is on the dashboard, from the simulator, and knows who the partner is
  await page.goto('/affiliate');
  await expect(page).toHaveURL(/\/affiliate$/);
  await expect(page.getByTestId('sim-chat')).toBeVisible();
  const hits = (await simCall(SIM, '/_sim/log')).hits as { app: string; page: string; given: unknown }[];
  const crisp = hits.filter((h) => h.app === 'crisp');
  expect(crisp.at(-1)?.page).toBe('/affiliate');
  expect(JSON.stringify(crisp.at(-1)?.given)).toContain(partner.email);
  await shot(page, '08-chat');

  // Payouts: loaded again without any outside script
  await page.goto('/affiliate');
  await expect(page.getByTestId('sim-chat')).toBeVisible();
  const n = seen.length;
  await page.evaluate(() => {
    (window as unknown as { __marker: boolean }).__marker = true;
  });
  await page.locator('[data-tour="/affiliate/payouts"]').click();
  await expect(page).toHaveURL(/\/affiliate\/payouts/);
  await page.waitForLoadState('networkidle');
  expect(await page.evaluate(() => (window as unknown as { __marker?: boolean }).__marker ?? false)).toBe(
    false,
  );
  await expect(page.getByTestId('sim-chat')).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelectorAll('script[data-app]').length)).toBe(0);
  const policy = (await page.request.get('/affiliate/payouts')).headers()['content-security-policy'] ?? '';
  expect(policy).not.toContain(SIM_ORIGIN);
  expect(
    seen.slice(n).filter((u) => !u.startsWith(SIM)),
    'only the simulator, never anything else',
  ).toEqual([]);
  // Settings: the apps on this portal, in Spanish
  await page.goto('/affiliate/settings');
  await expect(page.getByTestId('apps-notice')).toContainText('Chat de soporte (Crisp)');
  await expect(page.getByTestId('apps-notice')).toContainText('Nuestro CRM (HubSpot)');
  await expect(page.getByTestId('sim-chat')).toHaveCount(0);
  await shot(page, '09-notice');

  // The help chatbot answers in Spanish from the help texts, and says when it does not know
  await page.getByTestId('help-open').click();
  const panel = page.getByTestId('help-panel');
  await expect(panel).toContainText(`Pregunta lo que quieras ${run}`);
  await page.getByTestId('help-question').fill('¿Cuándo me pagan?');
  await page.getByTestId('help-question').press('Enter');
  await expect(page.getByTestId('help-answer').last()).toContainText('Las comisiones se aprueban');
  await expect(page.getByTestId('help-answer').last()).toContainText('De nuestros textos de ayuda');
  await page.getByTestId('help-question').fill('¿Qué tiempo hace en París?');
  await page.getByTestId('help-question').press('Enter');
  await expect(page.getByTestId('help-answer').last()).toContainText('No sé la respuesta');
  await shot(page, '10-help');
  // The tour can be shown again from the help panel
  await panel.getByRole('button', { name: /Ver de nuevo/ }).click();
  await expect(page).toHaveURL(/\/affiliate$/);
  await expect(page.getByTestId('tour')).toContainText('Paso 1 de 4');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tour')).toHaveCount(0);
  expect(
    seen.filter((u) => !u.startsWith(SIM)),
    'nothing but the simulator',
  ).toEqual([]);
});
