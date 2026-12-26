/**
 * Leads in the browser (step 4.12, LEAD-1, LEAD-2, LEAD-4), at 800px and on a phone. Staff write
 * the consent wording and how long leads are kept, then turn on an offer's leads with forwarding
 * to the advertiser (simulator) and its key, a status secret and a sample request. The partner, in
 * Spanish, reads how to send leads and the consent wording, sends one with an API key and sees it
 * masked. Staff see it reach the advertiser, its try, and its details only on request.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { deliverDueLeads } from '@fb/ingest';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const SIM = process.env.SIMULATOR_URL ?? 'http://localhost:4010';
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
let languages: string[] = [];
let partner: Awaited<ReturnType<typeof createTestUser>>;
let settingsBefore: Record<string, unknown> | null = null;
let consentBefore = 0;
let offerId = '';
let advertiserId = '';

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
        ...[...document.querySelectorAll('main, [role=dialog]')].map((m) => m.scrollWidth - m.clientWidth),
      ),
    );
    expect(wide, `${name} at ${k} is too wide`).toBeLessThanOrEqual(0);
    if (process.env.WALK_DIR)
      await page.screenshot({ path: `${process.env.WALK_DIR}/leads-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'leade2e' });
  // Its own visitor address: sign-in limits are per address
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
  return s;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const fb = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
  languages = fb.portalLanguages;
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
  settingsBefore = await prisma.leadSettings.findUnique({ where: { brandId: DEFAULT_BRAND_ID } });
  consentBefore =
    (
      await prisma.leadConsentText.findFirst({
        where: { brandId: DEFAULT_BRAND_ID },
        orderBy: { version: 'desc' },
      })
    )?.version ?? 0;
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'leade2e-p' });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });
  const adv = await prisma.advertiser.create({ data: { name: `Lead adv ${run}`, status: 'active' } });
  advertiserId = adv.id;
  const o = await prisma.offer.create({
    data: {
      advertiserId,
      name: `Funded challenge leads ${run}`,
      status: 'ACTIVE',
      joining: 'OPEN',
      countries: ['ES'],
    },
  });
  offerId = o.id;
  await fetch(`${SIM}/advertiser/_sim/lead${run}/mode`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'ok', apiKey: { header: 'x-api-key', value: `sim-adv-${run}` } }),
  });
});

test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: languages } });
  await prisma.lead.deleteMany({ where: { offerId } });
  await prisma.leadProduct.deleteMany({ where: { offerId } });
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

test('staff set up leads; the partner sends one; it reaches the advertiser once', async ({ browser }) => {
  test.setTimeout(360_000);
  const sc = await browser.newContext({ viewport: TABLET });
  await signInStaff(sc);
  const sp = await sc.newPage();

  // The brand's lead settings, in the Lists tab
  await sp.goto(`${BASE_URL}/admin/network`);
  await sp.getByRole('tab', { name: 'Lists' }).click();
  const settings = sp.getByTestId('lead-settings');
  await expect(settings).toBeVisible();
  await settings
    .getByLabel('Consent wording (English)')
    .fill(`I agree that Funded Beyond’s partner may call me (${run}).`);
  await settings
    .getByLabel('Consent wording (Español)')
    .fill(`Acepto que el socio de Funded Beyond me llame (${run}).`);
  await settings.getByLabel('Keep names, emails and phones for (days)').fill('45');
  await settings.getByTestId('save-lead-settings').click();
  await expect(sp.getByText('Lead settings saved').last()).toBeVisible();
  await expect(settings.getByTestId('consent-version')).toHaveText(`Version ${consentBefore + 1}`);
  await settings.scrollIntoViewIfNeeded();
  await shot(sp, 'settings');

  // The offer takes leads and forwards them to the advertiser with its key
  await sp.goto(`${BASE_URL}/admin/network/offers/${offerId}`);
  const card = sp.getByTestId('offer-leads');
  await expect(card).toBeVisible();
  await card.getByLabel('This offer takes leads').click();
  await card.getByLabel('Per partner a day').fill('20');
  await card.getByLabel('Forward leads to the advertiser').click();
  await card.getByLabel('Address').fill(`${SIM}/advertiser/lead${run}/leads`);
  await card.getByLabel('Signing in').click();
  await sp.getByRole('option', { name: 'An API key in a header' }).click();
  await card.getByLabel('Header', { exact: true }).fill('x-api-key');
  await card.getByLabel('API key').fill(`sim-adv-${run}`);
  await card.getByTestId('save-offer-leads').click();
  await expect(sp.getByText('Lead settings of the offer saved').last()).toBeVisible();
  await expect(card.getByText('Set', { exact: true })).toBeVisible();
  await expect(card.getByLabel('API key')).toHaveValue('');
  await card.getByTestId('new-status-secret').click();
  await expect(card.getByTestId('status-secret')).toContainText('fbls_');
  await card.getByTestId('preview-lead-request').click();
  await expect(card.getByTestId('lead-request-preview')).toContainText('idempotency-key');
  await expect(card.getByTestId('lead-request-preview')).not.toContainText(`sim-adv-${run}`);
  await card.scrollIntoViewIfNeeded();
  await shot(sp, 'offer');

  // The partner, in Spanish: the menu, how to send leads, the consent wording
  const pc = await browser.newContext({ viewport: TABLET });
  // Its own visitor address: sign-in limits are per address
  await pc.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(pc, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  const made = await post(pc, '/api/affiliate/api-keys', {
    name: `leads ${run}`,
    scopes: ['leads:write', 'leads:read'],
  });
  expect(made.status()).toBe(201);
  const key = (await made.json()).key as string;
  const pp = await pc.newPage();
  await pp.goto(`${BASE_URL}/affiliate`);
  await pp.getByRole('button', { name: 'Contactos', exact: true }).click();
  await pp.waitForURL('**/affiliate/leads');
  await expect(pp.getByRole('heading', { name: 'Contactos', exact: true })).toBeVisible();
  await expect(pp.getByTestId('consent-text')).toContainText(
    `Acepto que el socio de Funded Beyond me llame (${run}).`,
  );
  await expect(pp.getByTestId('lead-sample')).toContainText(offerId);
  await expect(pp.getByText('Aún no has enviado ningún contacto.')).toBeVisible();
  await shot(pp, 'partner-howto');

  // A lead sent with the key, as the partner's server would
  const sent = await fetch(`${BASE_URL}/api/v1/partner/leads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      offer_id: offerId,
      partner_lead_id: `form-${run}`,
      fields: {
        first_name: 'Lucía',
        last_name: 'Martín',
        email: `lucia.${run}@example.com`,
        phone: '+34 612 345 678',
        country: 'ES',
      },
      consent: { given: true, at: new Date(Date.now() - 30_000).toISOString(), version: consentBefore + 1 },
      language: 'es',
    }),
  });
  expect(sent.status).toBe(201);
  const leadId = (await sent.json()).id as string;
  // The worker sends it; sending here too does not send it twice
  await deliverDueLeads(prisma, { offerIds: [offerId], allowPrivateNetworks: true });
  await expect
    .poll(async () => (await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).state, {
      timeout: 20_000,
    })
    .toBe('SENT');
  const log = await fetch(`${SIM}/advertiser/_sim/lead${run}/log`).then((r) => r.json());
  expect(log.leads).toHaveLength(1);

  await pp.reload();
  const row = pp.getByTestId('partner-lead-row').first();
  await expect(row).toContainText('lu•••@e•••.com');
  await expect(row).toContainText('Enviado al anunciante');
  await row.scrollIntoViewIfNeeded();
  await shot(pp, 'partner-leads');

  // Staff: the lead reached the advertiser; details only on request
  await sp.goto(`${BASE_URL}/admin/network?tab=leads`);
  const table = sp.getByTestId('leads-table');
  await expect(table).toBeVisible();
  await expect(table).not.toContainText('lucia.');
  await shot(sp, 'list');
  await table
    .getByTestId('lead-row')
    .filter({ hasText: `Funded challenge leads ${run}` })
    .getByRole('button', { name: 'Open' })
    .click();
  const detail = sp.getByTestId('lead-detail');
  await expect(detail.getByTestId('lead-state')).toHaveText('Sent');
  await expect(detail.getByTestId('lead-tries')).toContainText('HTTP 200');
  await detail.getByTestId('show-lead-details').click();
  await expect(detail.getByTestId('lead-details')).toContainText(`lucia.${run}@example.com`);
  await shot(sp, 'detail');
  await sc.close();
  await pc.close();
});
