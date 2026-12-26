/**
 * Offers in the partner portal and advertiser accounts in the browser (step 4.11, NET-1 login,
 * NET-3, NET-6), at 800px and on a phone. Staff set how an offer is joined, its Spanish title and
 * a question; the partner, in Spanish, asks (and is told in Spanish what is missing); staff let
 * them in from Partner requests and the partner gets their link. Staff add the advertiser's
 * billing details and a portal login, set what advertisers see and how their invoices are
 * numbered, and issue an invoice (previewed first) and record a payment. The advertiser signs in
 * to its own portal; staff sign in as it, read-only, and come back.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { signEventsRequest } from '@fb/platforms';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { API_URL, BASE_URL, TRACKER_URL, testIp, uniqueEmail } from '../helpers/env';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const PREFIX = `E${run}`.toUpperCase();
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
let languages: string[] = [];
let network: { advertiserSees: unknown; invoiceSettings: unknown } | null = null;
let partner: Awaited<ReturnType<typeof createTestUser>>;
const ids: Record<string, string> = {};
const advEmail = uniqueEmail('adv-e2e');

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
      await page.screenshot({ path: `${process.env.WALK_DIR}/portal-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
const patch = (context: BrowserContext, path: string, data: unknown) =>
  context.request.patch(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'adve2e' });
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
  const n = await prisma.networkSettings.findUnique({ where: { brandId: DEFAULT_BRAND_ID } });
  network = n ? { advertiserSees: n.advertiserSees, invoiceSettings: n.invoiceSettings } : null;
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'adve2e-p' });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });
});

test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: languages } });
  if (network)
    await prisma.networkSettings.update({ where: { brandId: DEFAULT_BRAND_ID }, data: network as never });
  const adv = await prisma.advertiser.findFirst({ where: { name: `Adv ${run}` } });
  if (adv) {
    const connectors = (await prisma.connector.findMany({ where: { advertiserId: adv.id } })).map(
      (c) => c.id,
    );
    const logins = await prisma.advertiserUser.findMany({
      where: { advertiserId: adv.id },
      select: { userId: true },
    });
    await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
    await prisma.advertiserPayment.deleteMany({ where: { advertiserId: adv.id } });
    await prisma.advertiserInvoice.deleteMany({ where: { advertiserId: adv.id } });
    await prisma.commission.deleteMany({ where: { affiliateId: partner.affiliate?.id as string } });
    await prisma.click.deleteMany({ where: { offer: { advertiserId: adv.id } } });
    await prisma.offer.deleteMany({ where: { advertiserId: adv.id } });
    await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
    await prisma.trader.deleteMany({ where: { platform: `adv_${adv.id.toLowerCase()}`.slice(0, 32) } });
    await prisma.advertiser.delete({ where: { id: adv.id } });
    await prisma.user.deleteMany({ where: { id: { in: logins.map((l) => l.userId) } } });
  }
  await cleanup();
});

test('offers in the portal, partner requests, advertiser logins, invoices and signing in as the advertiser', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const sc = await browser.newContext({ viewport: TABLET });
  await signInStaff(sc);
  const sp = await sc.newPage();

  // Set up through the staff API: an advertiser, its connection, an offer with two goals
  const net = await (await sc.request.get(`${BASE_URL}/api/admin/network`)).json();
  const status = net.statuses.find((s: { active: boolean }) => s.active).key;
  const customFields = Object.fromEntries(
    net.fields
      .filter((f: { required: boolean }) => f.required)
      .map((f: { key: string; type: string; options?: string[] }) => [
        f.key,
        f.type === 'select' ? f.options?.[0] : f.type === 'number' ? 1 : 'x',
      ]),
  );
  ids.advertiser = (
    await (
      await post(sc, '/api/admin/network/advertisers', { name: `Adv ${run}`, status, customFields })
    ).json()
  ).advertiser.id;
  const conn = await (
    await post(sc, `/api/admin/network/advertisers/${ids.advertiser}/connector`, {})
  ).json();
  ids.connector = conn.connector.id;
  expect((await patch(sc, `/api/admin/integrations/${ids.connector}`, { status: 'ACTIVE' })).status()).toBe(
    200,
  );
  ids.offer = (
    await (
      await post(sc, '/api/admin/network/offers', {
        name: `Offer ${run}`,
        advertiserId: ids.advertiser,
        status: 'ACTIVE',
        visibility: 'PUBLIC',
      })
    ).json()
  ).offer.id;
  await patch(sc, `/api/admin/network/offers/${ids.offer}`, {
    name: `Offer ${run}`,
    advertiserId: ids.advertiser,
    status: 'ACTIVE',
    visibility: 'PUBLIC',
    countries: [],
    linkPattern: '{landing}?cid={click_id}',
    landingPages: [{ language: 'default', url: 'https://adv.example/start' }],
  });
  for (const g of [
    { key: 'reg', name: 'Registration', eventType: 'SIGNUP', advertiserValue: 5, partnerValue: 3 },
    { key: 'ftd', name: 'First deposit', eventType: 'PURCHASE', advertiserValue: 120, partnerValue: 45 },
  ])
    await post(sc, `/api/admin/network/offers/${ids.offer}/goals`, {
      ...g,
      firstOnly: true,
      advertiserType: 'FIXED',
      partnerType: 'FIXED',
    });

  // The offer's marketplace card: partners ask and staff decide, a Spanish title, a question
  await sp.goto(`${BASE_URL}/admin/network/offers/${ids.offer}`);
  await sp.getByLabel('How partners join').click();
  await sp.getByRole('option', { name: 'Partners ask and staff decide' }).click();
  await sp.getByLabel('Title (English)').fill(`Prop challenge ${run}`);
  await sp.getByLabel('Description (English)').fill('Traders buy an evaluation challenge.');
  await sp.getByRole('button', { name: 'Español' }).click();
  await sp.getByLabel('Title (Español)').fill(`Reto prop ${run}`);
  await sp.getByLabel('Description (Español)').fill('Los traders compran un reto de evaluación.');
  await sp.getByRole('button', { name: 'Add question' }).click();
  await sp.getByLabel('Question 1', { exact: true }).fill('¿Dónde lo promocionarás?');
  await sp.getByRole('button', { name: 'English' }).click();
  await sp.getByLabel('Question 1', { exact: true }).fill('Where will you promote it?');
  await sp.getByLabel('Key').fill('where');
  await sp.getByTestId('save-marketplace').click();
  await expect(sp.getByText('Marketplace saved').last()).toBeVisible();
  // The card shows what was saved
  await expect(sp.getByLabel('How partners join')).toContainText('Partners ask and staff decide');
  await expect(sp.getByLabel('Title (English)')).toHaveValue(`Prop challenge ${run}`);
  await sp.waitForLoadState('networkidle');
  await shot(sp, 'marketplace');

  // The partner, in Spanish: the Offers page, a request with an answer missing, then sent
  const pc = await browser.newContext({ viewport: TABLET });
  // Its own visitor address: sign-in limits are per address
  await pc.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(pc, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  const pp = await pc.newPage();
  await pp.goto(`${BASE_URL}/affiliate`);
  await expect(pp.getByRole('button', { name: 'Ofertas', exact: true })).toBeVisible();
  await pp.goto(`${BASE_URL}/affiliate/offers`);
  const card = pp.locator(`[data-testid=offer-card][data-offer="${ids.offer}"]`);
  await expect(card).toContainText(`Reto prop ${run}`);
  await expect(card.getByTestId('offer-payouts')).toContainText('45');
  await expect(card).not.toContainText('120');
  await shot(pp, 'partner-offers');
  await card.getByTestId('ask-offer').click();
  await pp.getByTestId('send-request').click();
  await expect(pp.getByRole('dialog')).toContainText('Hay que responder esta pregunta');
  await pp.getByLabel('¿Dónde lo promocionarás?').fill('Mi canal de YouTube');
  await shot(pp, 'partner-ask');
  await pp.getByTestId('send-request').click();
  await expect(card.getByTestId('offer-state')).toHaveText('Esperando respuesta');

  // Staff let them in from Partner requests
  await sp.goto(`${BASE_URL}/admin/network`);
  await expect(sp.getByTestId('pending-requests')).toBeVisible();
  await sp.getByRole('tab', { name: /Partner requests/ }).click();
  const row = sp.getByTestId('request-row').filter({ hasText: partner.affiliate?.referralCode as string });
  await expect(row).toContainText('Mi canal de YouTube');
  await shot(sp, 'requests');
  await row.getByTestId('let-in').click();
  await expect(sp.getByText(/may promote/)).toBeVisible();

  // The partner has their link, and it works
  await pp.reload();
  await expect(card.getByTestId('offer-state')).toHaveText('Puedes promocionarla');
  const link = await card.getByTestId('offer-link').inputValue();
  expect(link).toBe(`${TRACKER_URL}/o/${ids.offer}/${partner.affiliate?.referralCode}`);
  await shot(pp, 'partner-link');
  const visit = await fetch(link, {
    redirect: 'manual',
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/141.0 Safari/537.36' },
  });
  expect(visit.status).toBe(302);
  const clickId = new URL(visit.headers.get('location') as string).searchParams.get('cid');
  const send = async (events: Record<string, unknown>[]) => {
    const body = JSON.stringify({ events });
    const r = await fetch(`${API_URL}/v1/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fb-connector': ids.connector,
        'x-fb-signature': signEventsRequest(body, conn.signingSecret),
      },
      body,
    });
    expect(r.status).toBe(200);
  };
  const trader = `tr-${run}`;
  await send([
    {
      type: 'SIGNUP',
      id: `su-${run}`,
      occurred_at: new Date().toISOString(),
      trader: { id: trader },
      click_id: clickId,
    },
  ]);
  await send([
    {
      type: 'PURCHASE',
      id: `p-${run}`,
      occurred_at: new Date().toISOString(),
      trader: { id: trader },
      amount_cents: 50_000,
      currency: 'USD',
      offer: { goal: 'ftd' },
    },
  ]);
  const held = await prisma.fraudReview.findMany({
    where: { status: 'PENDING', event: { connectorId: ids.connector } },
    select: { id: true },
  });
  if (held.length)
    await post(sc, '/api/admin/fraud/reviews', { ids: held.map((h) => h.id), decision: 'APPROVED' });

  // What advertisers see, and how their invoices are numbered (Lists)
  await sp.goto(`${BASE_URL}/admin/network`);
  await sp.getByRole('tab', { name: 'Lists' }).click();
  await sp.getByLabel('Which partner brought it').click();
  await sp.getByRole('option', { name: 'The partner’s name' }).click();
  await sp.getByLabel('Number prefix').fill(PREFIX);
  await sp.getByLabel('Due after (days)').fill('21');
  await sp.getByLabel('Footer (payment details, for example)').fill(`Pay to IBAN ${run}`);
  await expect(sp.getByTestId('invoice-number-example')).toHaveText(
    new RegExp(`^${PREFIX}-${new Date().getUTCFullYear()}-0001$`),
  );
  await sp.getByTestId('save-advertiser-settings').click();
  await expect(sp.getByText('Advertiser settings saved').last()).toBeVisible();
  await sp.getByText('Advertiser accounts and invoices').scrollIntoViewIfNeeded();
  await shot(sp, 'advertiser-settings');

  // The advertiser's billing details and a portal login
  await sp.goto(`${BASE_URL}/admin/network/advertisers/${ids.advertiser}`);
  await sp.getByLabel('Billing address').fill('Calle Mayor 1\n28001 Madrid');
  await sp.getByLabel('Billing email').fill('billing@adv.example');
  await sp.getByLabel('Tax ID / VAT number').fill('ESB12345678');
  await sp.getByTestId('save-advertiser').click();
  await expect(sp.getByText('Advertiser saved').last()).toBeVisible();
  const t0 = new Date();
  await sp.getByTestId('add-login').click();
  await sp.getByRole('dialog').getByLabel('Name').fill('Ada Advertiser');
  await sp.getByRole('dialog').getByLabel('Email').fill(advEmail);
  await sp.getByTestId('save-login').click();
  await expect(sp.getByTestId('login-row')).toContainText('Has not chosen a password yet');
  await sp.getByText('Portal logins').scrollIntoViewIfNeeded();
  await shot(sp, 'advertiser-logins');
  trackUser((await prisma.user.findUniqueOrThrow({ where: { email: advEmail } })).id);

  // The advertiser chooses a password from the invite and signs in to its own portal
  const msg = await waitForEmail(advEmail, t0);
  const invite = new URL(
    (await linkFromEmail(msg, '/reset-password/')).replace(/^https?:\/\/[^/]+/, BASE_URL),
  );
  const ac = await browser.newContext({ viewport: TABLET });
  const ap = await ac.newPage();
  await ap.goto(invite.toString());
  await expect(ap.getByText('see your results and invoices')).toBeVisible();
  const password = `Adv-${randomUUID()}`;
  await ap.getByLabel('New password').fill(password);
  await ap.getByRole('button', { name: 'Set password' }).click();
  await expect(ap.getByText('Password updated').last()).toBeVisible();
  // Its own visitor address: sign-in limits are per address
  await ac.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(ac, '/api/auth/sign-in/email', { email: advEmail, password });
  await ap.goto(`${BASE_URL}/advertiser`);
  await expect(ap.getByTestId('advertiser-name')).toHaveText(`Adv ${run}`);
  await expect(ap.getByTestId('advertiser-totals')).toContainText('125');
  await expect(ap.getByTestId('advertiser-results')).toContainText(partner.user.name);
  await expect(ap.locator('main')).not.toContainText('45.00');
  await shot(ap, 'advertiser-home');
  // Staff and partner pages send it home
  await ap.goto(`${BASE_URL}/admin/network`);
  await expect(ap).toHaveURL(`${BASE_URL}/advertiser`);
  await ap.goto(`${BASE_URL}/affiliate/offers`);
  await expect(ap).toHaveURL(`${BASE_URL}/advertiser`);

  // An invoice: previewed, issued, then a payment recorded
  const day = new Date().toISOString().slice(0, 10);
  await sp.goto(`${BASE_URL}/admin/network`);
  await sp.getByRole('tab', { name: 'Invoices' }).click();
  await sp.getByTestId('new-invoice').click();
  await sp.getByLabel('Invoice advertiser').click();
  await sp.getByRole('option', { name: `Adv ${run}` }).click();
  await sp.getByLabel('First day').fill(day);
  await sp.getByLabel('Last day').fill(day);
  await sp.getByTestId('preview-invoice').click();
  await expect(sp.getByTestId('invoice-preview')).toContainText('125');
  await shot(sp, 'invoice-preview');
  await sp.getByTestId('issue-invoice').click();
  const number = `${PREFIX}-${new Date().getUTCFullYear()}-0001`;
  await expect(sp.getByText(`Invoice ${number} issued`)).toBeVisible();
  const invRow = sp.getByTestId('invoice-row').filter({ hasText: number });
  await invRow.getByTestId('record-payment').click();
  await sp.getByLabel(/^Amount/).fill('100');
  await sp.getByLabel('Reference (optional)').fill(`wire ${run}`);
  await sp.getByTestId('save-payment').click();
  await expect(sp.getByText('Payment recorded')).toBeVisible();
  await expect(invRow).toContainText('25.00');
  await shot(sp, 'invoices');
  const pdf = await sc.request.get(
    `${BASE_URL}/api/admin/network/invoices/${(await prisma.advertiserInvoice.findFirstOrThrow({ where: { number } })).id}/pdf`,
  );
  expect(pdf.headers()['content-type']).toBe('application/pdf');

  // The advertiser sees its invoice and what is open
  await ap.goto(`${BASE_URL}/advertiser/invoices`);
  await expect(ap.getByTestId('advertiser-invoices')).toContainText(number);
  await expect(ap.getByTestId('advertiser-open')).toContainText('25');
  await shot(ap, 'advertiser-invoices');

  // Results: filters and the invoice column
  await sp.getByRole('tab', { name: 'Results and margin' }).click();
  await sp.getByLabel('Partner code').fill(partner.affiliate?.referralCode as string);
  await expect(sp.getByTestId('network-results')).toContainText(number);
  await shot(sp, 'results');

  // Staff sign in as the advertiser, read-only, and come back
  await sp.goto(`${BASE_URL}/admin/network/advertisers/${ids.advertiser}`);
  await sp.getByTestId('sign-in-as-advertiser').click();
  await sp.waitForURL(`${BASE_URL}/advertiser`);
  await expect(sp.getByRole('status')).toContainText('read-only');
  await expect(sp.getByTestId('advertiser-name')).toHaveText(`Adv ${run}`);
  await shot(sp, 'signed-in-as');
  await sp.getByRole('button', { name: 'Back to the back office' }).click();
  await sp.waitForURL(`${BASE_URL}/admin/network/advertisers/${ids.advertiser}`);
  expect(
    await prisma.auditLog.count({
      where: {
        objectId: ids.advertiser,
        action: { in: ['advertiser.login_as_started', 'advertiser.login_as_ended'] },
      },
    }),
  ).toBe(2);
});
