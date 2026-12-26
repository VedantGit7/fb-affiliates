/**
 * Network mode in the browser (step 4.10, NET-1, NET-2, NET-4, NET-5), at 800px and on a phone.
 * Staff add an offer category, an advertiser with a contact and its results connection, and an
 * offer with a landing page and a goal (the payout previewed with its margin, then confirmed). A
 * visitor comes by the partner's offer link, the advertiser reports a first deposit, and the
 * results tab shows the margin. The partner, in Spanish, sees their own payout and never what
 * the advertiser pays.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { signEventsRequest } from '@fb/platforms';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { API_URL, BASE_URL, TRACKER_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
let languages: string[] = [];
let partner: Awaited<ReturnType<typeof createTestUser>>;
const ids: Record<string, string> = {};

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
      await page.screenshot({ path: `${process.env.WALK_DIR}/network-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'nete2e' });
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
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'nete2e-p' });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });
});

test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: languages } });
  const adv = await prisma.advertiser.findFirst({ where: { name: `Adv ${run}` } });
  if (adv) {
    const connectors = (await prisma.connector.findMany({ where: { advertiserId: adv.id } })).map(
      (c) => c.id,
    );
    await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
    await prisma.commission.deleteMany({ where: { affiliateId: partner.affiliate?.id as string } });
    await prisma.click.deleteMany({ where: { offer: { advertiserId: adv.id } } });
    await prisma.offer.deleteMany({ where: { advertiserId: adv.id } });
    await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
    await prisma.trader.deleteMany({ where: { platform: `adv_${adv.id.toLowerCase()}`.slice(0, 32) } });
    await prisma.advertiser.delete({ where: { id: adv.id } });
  }
  await prisma.offerCategory.deleteMany({ where: { name: `Prop ${run}` } });
  await cleanup();
});

test('staff set up an advertiser and an offer; results show the margin; the partner sees their payout only', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const sc = await browser.newContext({ viewport: TABLET });
  await signInStaff(sc);
  const sp = await sc.newPage();

  // The menu has the network; the lists are the brand's own
  await sp.goto(`${BASE_URL}/admin/network`);
  await expect(sp.getByRole('button', { name: 'Network', exact: true })).toBeAttached();
  await sp.getByRole('tab', { name: 'Lists' }).click();
  await sp.getByLabel('New category').fill(`Prop ${run}`);
  await sp.getByRole('button', { name: 'Add category' }).click();
  await expect(sp.getByLabel(`Category Prop ${run}`)).toBeVisible();
  await shot(sp, 'lists');

  // An advertiser, its contact and its results connection
  await sp.getByRole('tab', { name: 'Advertisers' }).click();
  await sp.getByTestId('add-advertiser').click();
  await sp.getByRole('dialog').getByLabel('Name').fill(`Adv ${run}`);
  await shot(sp, 'add-advertiser');
  await sp.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(sp.getByTestId('advertiser-name')).toHaveText(`Adv ${run}`);
  await sp.getByRole('button', { name: 'Add contact' }).click();
  await sp.getByRole('dialog').getByLabel('Name').fill('Ana Ruiz');
  await sp.getByRole('dialog').getByLabel('Email').fill('ana@adv.example');
  await sp.getByRole('button', { name: 'Save contact' }).click();
  await expect(sp.getByTestId('contact-row')).toContainText('Ana Ruiz');
  await sp.getByLabel('Results a month').fill('500');
  await sp.getByTestId('save-advertiser').click();
  await expect(sp.getByText('Advertiser saved').last()).toBeVisible();
  await sp.getByTestId('add-connection').click();
  const secret = (await sp.getByTestId('signing-secret').textContent())?.trim() as string;
  expect(secret).toMatch(/^fbsk_/);
  await shot(sp, 'connection-secret');
  await sp.keyboard.press('Escape');
  await shot(sp, 'advertiser');
  const adv = await prisma.advertiser.findFirstOrThrow({
    where: { name: `Adv ${run}` },
    include: { connectors: true },
  });
  ids.connector = adv.connectors[0]?.id as string;
  // Turned on in Integrations, as staff would
  expect(
    (
      await sc.request.patch(`${BASE_URL}/api/admin/integrations/${ids.connector}`, {
        data: { status: 'ACTIVE' },
        headers: { origin: BASE_URL },
      })
    ).status(),
  ).toBe(200);

  // An offer with a landing page and a goal
  await sp.goto(`${BASE_URL}/admin/network`);
  await sp.getByRole('tab', { name: 'Offers' }).click();
  await sp.getByTestId('add-offer').click();
  await sp.getByRole('dialog').getByLabel('Name').fill(`Offer ${run}`);
  await sp.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(sp.getByTestId('offer-name')).toHaveText(`Offer ${run}`);
  ids.offer = sp.url().split('/').pop() as string;
  await sp.getByRole('button', { name: 'Add landing page' }).click();
  await sp.getByLabel('Landing page 1 address').fill('https://adv.example/start');
  await sp.getByLabel('Link pattern').fill('{landing}?cid={click_id}&aff={partner_id}');
  await sp.getByLabel('Offer status').click();
  await sp.getByRole('option', { name: 'Active' }).click();
  await sp.getByTestId('save-offer').click();
  await expect(sp.getByText('Offer saved').last()).toBeVisible();

  await sp.getByTestId('add-goal').click();
  await sp.getByRole('dialog').getByLabel('Name').fill('First deposit');
  await sp.getByRole('dialog').getByLabel('Key (what the advertiser sends)').fill('ftd');
  await sp.getByRole('dialog').getByLabel('Advertiser pays').fill('913.37');
  await sp.getByRole('dialog').getByLabel('Partner gets').fill('400');
  await expect(sp.getByTestId('goal-preview')).toContainText('Margin before master overrides');
  await expect(sp.getByTestId('goal-preview')).toContainText('513.37');
  await sp.getByTestId('save-goal').click();
  await expect(sp.getByTestId('goal-confirm')).toBeVisible();
  await shot(sp, 'goal-confirm');
  await sp.getByTestId('confirm-goal').click();
  await expect(sp.getByTestId('goals')).toContainText('First deposit');
  await shot(sp, 'offer');
  // Open to every partner, so the partner's link works without asking (step 4.11)
  await sp.getByLabel('How partners join').click();
  await sp.getByRole('option', { name: 'Every partner may promote it, no request' }).click();
  await sp.getByTestId('save-marketplace').click();
  await expect(sp.getByText('Marketplace saved').last()).toBeVisible();

  // A visitor comes by the partner's offer link; the advertiser reports a first deposit
  const visit = await fetch(`${TRACKER_URL}/o/${ids.offer}/${partner.affiliate?.referralCode}`, {
    redirect: 'manual',
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/141.0 Safari/537.36' },
  });
  expect(visit.status).toBe(302);
  const to = new URL(visit.headers.get('location') as string);
  expect(to.searchParams.get('aff')).toBe(partner.affiliate?.referralCode);
  const body = JSON.stringify({
    events: [
      {
        type: 'PURCHASE',
        id: `p-${run}`,
        occurred_at: new Date().toISOString(),
        trader: { id: `tr-${run}` },
        amount_cents: 150_000,
        currency: 'USD',
        click_id: to.searchParams.get('cid'),
      },
    ],
  });
  const sent = await fetch(`${API_URL}/v1/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-fb-connector': ids.connector,
      'x-fb-signature': signEventsRequest(body, secret),
    },
    body,
  });
  expect(sent.status).toBe(200);
  // Fast test traffic from one address is held for review: staff approve it, as on the review screen
  const ev = await prisma.platformEvent.findFirstOrThrow({
    where: { connectorId: ids.connector, externalId: `p-${run}` },
  });
  const review = await prisma.fraudReview.findUnique({ where: { eventId: ev.id } });
  if (review?.status === 'PENDING') {
    const ok = await sc.request.post(`${BASE_URL}/api/admin/fraud/reviews`, {
      data: { ids: [review.id], decision: 'APPROVED' },
      headers: { origin: BASE_URL },
    });
    expect(ok.status()).toBe(200);
  }

  await sp.goto(`${BASE_URL}/admin/network`);
  await sp.getByRole('tab', { name: 'Results and margin' }).click();
  await expect(sp.getByTestId('network-results')).toContainText(`Offer ${run}`);
  await expect(sp.getByTestId('network-totals')).toContainText('513.37');
  await shot(sp, 'results');

  // The partner, in Spanish: their own payout, never the advertiser's amount
  const pc = await browser.newContext({ viewport: TABLET });
  // Its own visitor address: sign-in limits are per address
  await pc.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(pc, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  const pp = await pc.newPage();
  for (const path of ['/affiliate', '/affiliate/earnings', '/affiliate/traders']) {
    await pp.goto(`${BASE_URL}${path}`);
    await pp.waitForLoadState('networkidle');
    const text = (await pp.locator('body').textContent()) ?? '';
    expect(text, path).not.toMatch(/913[.,]37|513[.,]37/);
  }
  await pp.goto(`${BASE_URL}/affiliate/earnings`);
  await expect(pp.locator('body')).toContainText(/400[.,]00/);
  await shot(pp, 'partner-earnings');
  await pc.close();
  await sc.close();
});
