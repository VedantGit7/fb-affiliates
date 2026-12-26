/**
 * Lead distribution and lead reports in the browser (step 4.13, LEAD-3, LEAD-5), at 800px and on a
 * phone. Staff make a distribution with two rules (a first advertiser that turns leads down, and a
 * second), with the partners' text in Spanish, run the simulator, and choose it on the offer
 * partners send to. The partner, in Spanish, sends two leads: one goes to the first advertiser, is
 * turned down and moves on to the second; one comes from a country no rule takes and is kept. Staff
 * see where each went and why, and the report; the partner sees theirs. Advertisers are the local
 * simulator.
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
let consentId = '';
let consentVersion = 0;
const advertisers: string[] = [];
const offers: Record<'entry' | 'first' | 'second', string> = { entry: '', first: '', second: '' };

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
      await page.screenshot({ path: `${process.env.WALK_DIR}/dist-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'diste2e' });
  // Its own visitor address: sign-in limits are per address
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
  return s;
}
async function offer(name: string, forwardTo: string | null) {
  const adv = await prisma.advertiser.create({ data: { name: `${name} ${run}`, status: 'active' } });
  advertisers.push(adv.id);
  const o = await prisma.offer.create({
    data: { advertiserId: adv.id, name: `${name} offer ${run}`, status: 'ACTIVE', joining: 'OPEN' },
  });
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

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const fb = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
  languages = fb.portalLanguages;
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
  const last = await prisma.leadConsentText.findFirst({
    where: { brandId: DEFAULT_BRAND_ID },
    orderBy: { version: 'desc' },
  });
  consentVersion = (last?.version ?? 0) + 1;
  consentId = (
    await prisma.leadConsentText.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        version: consentVersion,
        texts: { en: `I agree to be called (${run}).`, es: `Acepto que me llamen (${run}).` },
      },
    })
  ).id;
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'diste2e-p' });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });
  offers.entry = await offer('Funded leads', null);
  offers.first = await offer('Broker one', `first${run}`);
  offers.second = await offer('Broker two', `second${run}`);
  for (const [name, mode] of [
    [`first${run}`, 'reject'],
    [`second${run}`, 'ok'],
  ])
    await fetch(`${SIM}/advertiser/_sim/${name}/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
});

test.afterAll(async () => {
  const ids = Object.values(offers);
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: languages } });
  await prisma.lead.deleteMany({ where: { offerId: { in: ids } } });
  const dists = await prisma.leadDistribution.findMany({
    where: { routes: { some: { targetOfferId: { in: ids } } } },
    select: { id: true },
  });
  await prisma.leadProduct.updateMany({ where: { offerId: { in: ids } }, data: { distributionId: null } });
  await prisma.leadDistribution.deleteMany({ where: { id: { in: dists.map((d) => d.id) } } });
  await prisma.leadProduct.deleteMany({ where: { offerId: { in: ids } } });
  await prisma.offer.deleteMany({ where: { id: { in: ids } } });
  await prisma.advertiser.deleteMany({ where: { id: { in: advertisers } } });
  await prisma.leadConsentText.deleteMany({ where: { id: consentId } });
  await cleanup();
});

test('staff route leads by rules; a turned-down lead moves on; reports agree', async ({ browser }) => {
  test.setTimeout(360_000);
  const sc = await browser.newContext({ viewport: TABLET });
  await signInStaff(sc);
  const sp = await sc.newPage();

  // A distribution: broker one first for Spain, then broker two for Spain
  await sp.goto(`${BASE_URL}/admin/network?tab=leads`);
  const card = sp.getByTestId('lead-distributions');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'New distribution' }).click();
  const ed = card.getByTestId('distribution-editor');
  await ed.getByLabel('Name').fill(`Spain brokers ${run}`);
  await ed.getByLabel('When nobody takes a lead').click();
  await sp.getByRole('option', { name: 'Keep it for staff at once' }).click();
  for (const [i, name, priority] of [
    [1, 'Broker one', '1'],
    [2, 'Broker two', '2'],
  ] as const) {
    await ed.getByRole('button', { name: 'Add a rule' }).click();
    await ed.getByLabel(`Rule ${i} offer`).click();
    await sp.getByRole('option', { name: new RegExp(`^${name} offer ${run}`) }).click();
    await ed.getByLabel(`Rule ${i} priority`).fill(priority);
    await ed.getByLabel(`Rule ${i} countries`).fill('ES');
  }
  await ed.getByLabel('Rule 1 cap a day').fill('50');
  await ed.getByLabel('No advertiser took a lead, in Spanish').fill(`Ningún bróker lo quiso (${run})`);
  await ed.scrollIntoViewIfNeeded();
  await shot(sp, 'editor');
  await ed.getByTestId('save-distribution').click();
  await expect(sp.getByText('Distribution saved').last()).toBeVisible();
  const dist = card.getByTestId('distribution').filter({ hasText: `Spain brokers ${run}` });
  await expect(dist.getByTestId('distribution-rules')).toContainText(`Broker one offer ${run}`);
  await expect(dist.getByTestId('distribution-rules')).toContainText('Today 0 of 50');

  // The simulator: broker one first; if it turns the lead down, broker two
  await dist.getByRole('button', { name: 'Simulate' }).click();
  await dist.getByTestId('run-simulation').click();
  const steps = dist.getByTestId('simulation-step');
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).toContainText(`goes to Broker one offer ${run}`);
  await expect(steps.nth(1)).toContainText(`goes to Broker two offer ${run}`);
  await expect(steps.nth(2)).toContainText('no advertiser takes it');
  await dist.getByLabel('Lead’s country').fill('FR');
  await dist.getByTestId('run-simulation').click();
  await expect(steps).toHaveCount(1);
  await expect(steps.nth(0)).toContainText('no advertiser takes it');
  await expect(dist.getByTestId('simulation')).toContainText('Does not take this country');
  await dist.scrollIntoViewIfNeeded();
  await shot(sp, 'simulator');

  // The offer partners send to uses it
  await sp.goto(`${BASE_URL}/admin/network/offers/${offers.entry}`);
  const oc = sp.getByTestId('offer-leads');
  await oc.getByLabel('Who gets this offer’s leads').click();
  await sp.getByRole('option', { name: new RegExp(`Spain brokers ${run}`) }).click();
  await oc.getByTestId('save-offer-leads').click();
  await expect(sp.getByText('Lead settings of the offer saved').last()).toBeVisible();
  await oc.getByTestId('offer-lead-distribution').scrollIntoViewIfNeeded();
  await shot(sp, 'offer');

  // The partner sends a lead from Spain and one from France
  const pc = await browser.newContext({ viewport: TABLET });
  // Its own visitor address: sign-in limits are per address
  await pc.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(pc, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  const made = await post(pc, '/api/affiliate/api-keys', {
    name: `dist ${run}`,
    scopes: ['leads:write', 'leads:read'],
  });
  const key = (await made.json()).key as string;
  const send = (n: number, country: string, phone: string) =>
    fetch(`${BASE_URL}/api/v1/partner/leads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        offer_id: offers.entry,
        partner_lead_id: `dist-${run}-${n}`,
        fields: {
          first_name: 'Lucía',
          last_name: 'Martín',
          email: `d${n}.${run}@example.com`,
          phone,
          country,
        },
        consent: { given: true, at: new Date(Date.now() - 30_000).toISOString(), version: consentVersion },
        language: 'es',
      }),
    }).then(async (r) => ({ status: r.status, id: (await r.json()).id as string }));
  const es = await send(1, 'ES', '+34 612 345 678');
  const fr = await send(2, 'FR', '+33 6 12 34 56 78');
  expect([es.status, fr.status]).toEqual([201, 201]);
  // The worker sends them; sending here too sends nothing twice
  for (let i = 0; i < 4; i++)
    await deliverDueLeads(prisma, { offerIds: [offers.entry], allowPrivateNetworks: true });
  await expect
    .poll(async () => (await prisma.lead.findUniqueOrThrow({ where: { id: es.id } })).state, {
      timeout: 30_000,
    })
    .toBe('SENT');
  await expect
    .poll(async () => (await prisma.lead.findUniqueOrThrow({ where: { id: fr.id } })).state, {
      timeout: 30_000,
    })
    .toBe('UNPLACED');
  const sent = await prisma.lead.findUniqueOrThrow({ where: { id: es.id } });
  expect(sent.targetOfferId).toBe(offers.second);
  const one = await fetch(`${SIM}/advertiser/_sim/first${run}/log`).then((r) => r.json());
  const two = await fetch(`${SIM}/advertiser/_sim/second${run}/log`).then((r) => r.json());
  expect(one.calls).toHaveLength(1);
  expect(two.leads).toHaveLength(1);

  // Staff: where each lead went, and why
  await sp.goto(`${BASE_URL}/admin/network?tab=leads`);
  const table = sp.getByTestId('leads-table');
  await expect(table.getByTestId('lead-target').first()).toBeVisible();
  await table
    .getByTestId('lead-row')
    .filter({ hasText: `→ Broker two offer ${run}` })
    .getByRole('button', { name: 'Open' })
    .click();
  const detail = sp.getByTestId('lead-detail');
  await expect(detail.getByTestId('lead-sent-to')).toContainText(`Broker two offer ${run}`);
  const routings = detail.getByTestId('lead-routings');
  await expect(routings.getByTestId('lead-routing').nth(0)).toContainText(`Sent to Broker one offer ${run}`);
  await expect(routings.getByTestId('lead-routing').nth(1)).toContainText('Turned down by');
  await expect(routings.getByTestId('lead-routing').nth(1)).toContainText('Already in our CRM');
  await expect(routings.getByTestId('lead-routing').nth(2)).toContainText(`Sent to Broker two offer ${run}`);
  await expect(routings.getByTestId('lead-routing').nth(2)).toContainText('Already tried for this lead');
  await shot(sp, 'detail');
  await sp.keyboard.press('Escape');

  // The report, per advertiser: broker one let one lead go, broker two got it
  const report = sp.getByTestId('lead-report');
  await report.getByLabel('Lead report per').click();
  await sp.getByRole('option', { name: 'Advertiser' }).click();
  const brokerOne = report.getByTestId('lead-report-row').filter({ hasText: `Broker one ${run}` });
  await expect(brokerOne).toContainText('1'); // moved on
  await report.getByLabel('Lead report per').click();
  await sp.getByRole('option', { name: 'Partner' }).click();
  await expect(report.getByTestId('lead-report-row').first()).toBeVisible();
  await report.scrollIntoViewIfNeeded();
  await shot(sp, 'report');

  // The partner, in Spanish: the kept lead with the brand's text, and their report
  const pp = await pc.newPage();
  await pp.goto(`${BASE_URL}/affiliate/leads`);
  const rows = pp.getByTestId('partner-lead-row');
  await expect(rows.filter({ hasText: 'Ningún anunciante lo aceptó' })).toContainText(
    `Ningún bróker lo quiso (${run})`,
  );
  await expect(rows.filter({ hasText: 'Enviado al anunciante' })).toHaveCount(1);
  const mine = pp.getByTestId('partner-lead-report-row').filter({ hasText: `Funded leads offer ${run}` });
  await expect(mine).toContainText('Enviados a nosotros');
  await expect(mine).toContainText('1 que ningún anunciante aceptó');
  await mine.scrollIntoViewIfNeeded();
  await shot(pp, 'partner');
  await sc.close();
  await pc.close();
});
