/**
 * The public partner marketplace in the browser (step 4.14, MKP-1), at 800px and on a phone.
 * Staff write the page's texts in English and Spanish, add a category, publish it, and list a
 * public offer and a private one (which stays hidden, saying why). A visitor, without signing in,
 * sees only the public offer, filters by category, reads its page in English and in Spanish, and
 * is asked to sign up. A signed-in partner applies with one click.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
let languages: string[] = [];
let settings: unknown = null;
let advertiserId = '';
const offers: Record<'pub' | 'priv', string> = { pub: '', priv: '' };
let partner: Awaited<ReturnType<typeof createTestUser>>;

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
      await page.screenshot({ path: `${process.env.WALK_DIR}/mkp-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'mkpe2e' });
  // Its own visitor address: sign-in limits are per address
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const fb = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
  languages = fb.portalLanguages;
  settings = await prisma.marketplaceSettings.findUnique({ where: { brandId: DEFAULT_BRAND_ID } });
  await prisma.marketplaceSettings.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
  advertiserId = (await prisma.advertiser.create({ data: { name: `Mkp e2e ${run}`, status: 'active' } })).id;
  const offer = async (name: string, visibility: 'PUBLIC' | 'PRIVATE') =>
    (
      await prisma.offer.create({
        data: {
          advertiserId,
          name: `${name} ${run}`,
          status: 'ACTIVE',
          visibility,
          joining: 'REVIEW',
          countries: ['ES', 'MX', 'AR'],
        },
      })
    ).id;
  offers.pub = await offer('Funded 50K', 'PUBLIC');
  offers.priv = await offer('Insiders', 'PRIVATE');
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'mkpe2e-p' });
});

test.afterAll(async () => {
  await prisma.marketplaceListing.deleteMany({ where: { slug: { endsWith: run } } });
  await prisma.marketplaceSettings.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
  if (settings)
    await prisma.marketplaceSettings.create({
      data: settings as Parameters<typeof prisma.marketplaceSettings.create>[0]['data'],
    });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: languages } });
  const ids = Object.values(offers);
  await prisma.offerApplication.deleteMany({ where: { offerId: { in: ids } } });
  await prisma.offer.deleteMany({ where: { id: { in: ids } } });
  await prisma.advertiser.deleteMany({ where: { id: advertiserId } });
  await cleanup();
});

test('staff publish the marketplace; visitors see only what is published; partners apply in one click', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const sc = await browser.newContext({ viewport: TABLET });
  await signInStaff(sc);
  const sp = await sc.newPage();

  // Nothing is public yet
  const visitor = await browser.newContext({ viewport: TABLET });
  const vp = await visitor.newPage();
  expect((await vp.goto(`${BASE_URL}/partners`))?.status()).toBe(404);

  // The page's texts, in English and Spanish, a category, and publish
  await sp.goto(`${BASE_URL}/admin/marketplace`);
  await expect(sp.getByRole('heading', { name: 'Partner marketplace' })).toBeVisible();
  await sp.getByLabel('Heading').fill(`Grow with Funded Beyond ${run}`);
  await sp.getByLabel('Introduction').fill('Earn on every challenge your traders buy.\n\nPaid every month.');
  await sp.getByLabel('Title for search engines').fill(`Funded Beyond partners ${run}`);
  await sp
    .getByLabel('Description for search engines')
    .fill('The affiliate and IB programme of a prop firm.');
  await sp.getByRole('tab', { name: 'Español' }).first().click();
  await sp.getByLabel('Heading').fill(`Crece con Funded Beyond ${run}`);
  await sp.getByRole('button', { name: 'Add category' }).click();
  const cat = sp.getByTestId('mkp-category').last();
  await cat.getByLabel('Key').fill('prop');
  await cat.getByLabel('Name (English)').fill('Prop firms');
  await cat.getByLabel('Name (Español)').fill('Firmas de fondeo');
  await sp.getByLabel('Published: anyone can see it').click();
  await shot(sp, 'settings');
  await sp.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sp.getByText('Marketplace saved').last()).toBeVisible();

  // Two listings: the public offer, and a private one that stays hidden
  const list = async (target: string, title: string, es: string, photo: boolean) => {
    await sp.getByRole('button', { name: 'Add listing' }).click();
    const d = sp.getByRole('dialog');
    await d.getByLabel('Target').click();
    await sp.getByRole('option', { name: new RegExp(`^${target} ${run}`) }).click();
    await d.getByLabel('Title', { exact: true }).fill(title);
    await d.getByLabel('Summary (on the card)').fill('Up to 30% on every challenge sold.');
    await d.getByLabel('Page text').fill('Your traders buy a challenge.\n\nYou are paid on it, every month.');
    await d.getByRole('button', { name: 'From title' }).click();
    await d.getByRole('tab', { name: 'Español' }).click();
    await d.getByLabel('Title', { exact: true }).fill(es);
    await d.getByLabel('Prop firms').click();
    await d.getByLabel('Published', { exact: true }).click();
    if (photo) await shot(sp, 'editor');
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    // The last message: an earlier one may still be showing
    await expect(sp.getByText('Listing saved').last()).toBeVisible();
  };
  await list('Funded 50K', `Funded 50K challenge ${run}`, `Desafío Funded 50K ${run}`, true);
  await list('Insiders', `Insiders ${run}`, `Insiders ${run}`, false);
  const rows = sp.getByTestId('mkp-listing');
  const pubSlug = `funded-50k-challenge-${run}`;
  await expect(
    rows.filter({ hasText: `Funded 50K challenge ${run}` }).getByTestId('mkp-shown'),
  ).toBeVisible();
  await expect(rows.filter({ hasText: `Insiders ${run}` }).getByTestId('mkp-hidden')).toContainText(
    'The offer is private',
  );
  await rows.last().scrollIntoViewIfNeeded();
  await shot(sp, 'listings');

  // A visitor: only the public offer, with staff's texts
  await vp.goto(`${BASE_URL}/partners`);
  await expect(vp.getByRole('heading', { name: `Grow with Funded Beyond ${run}` })).toBeVisible();
  await expect(vp).toHaveTitle(`Funded Beyond partners ${run}`);
  const cards = vp.getByTestId('listing-card');
  await expect(cards.filter({ hasText: `Funded 50K challenge ${run}` })).toBeVisible();
  await expect(vp.getByText(`Insiders ${run}`)).toHaveCount(0);
  await shot(vp, 'directory');
  await vp.getByLabel('Category').selectOption('prop');
  await vp.getByRole('button', { name: 'Find' }).click();
  await expect(vp).toHaveURL(/category=prop/);
  await expect(cards.filter({ hasText: `Funded 50K challenge ${run}` })).toBeVisible();
  await cards.filter({ hasText: `Funded 50K challenge ${run}` }).click();
  await expect(vp).toHaveURL(new RegExp(`/partners/${pubSlug}$`));
  await expect(vp.getByRole('heading', { name: `Funded 50K challenge ${run}` })).toBeVisible();
  await expect(vp.getByText('ES, MX, AR')).toBeVisible();
  await expect(vp.getByTestId('apply-box').getByRole('link', { name: 'Become a partner' })).toBeVisible();
  await shot(vp, 'listing');
  // The private one is not there, even by its address
  expect((await vp.goto(`${BASE_URL}/partners/insiders-${run}`))?.status()).toBe(404);

  // In Spanish
  await visitor.addCookies([{ name: 'fb_lang', value: 'es', url: BASE_URL }]);
  await vp.goto(`${BASE_URL}/partners/${pubSlug}`);
  await expect(vp.getByRole('heading', { name: `Desafío Funded 50K ${run}` })).toBeVisible();
  await expect(vp.getByText('Promocionar esta oferta')).toBeVisible();
  await expect(vp.getByText('¿Ya eres socio? Inicia sesión')).toBeVisible();
  await shot(vp, 'listing-es');
  await vp.goto(`${BASE_URL}/partners`);
  await expect(vp.getByRole('heading', { name: `Crece con Funded Beyond ${run}` })).toBeVisible();
  await shot(vp, 'directory-es');

  // A signed-in partner: one click, no second sign-up
  const pc = await browser.newContext({ viewport: TABLET });
  // Its own visitor address: sign-in limits are per address
  await pc.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(pc, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  const pp = await pc.newPage();
  await pp.goto(`${BASE_URL}/partners/${pubSlug}`);
  await expect(pp.getByRole('link', { name: 'Go to your portal' }).first()).toBeVisible();
  await pp.getByTestId('one-click').click();
  await expect(pp.getByText('Request sent. We will let you know the answer.')).toBeVisible();
  await shot(pp, 'applied');
  const app = await prisma.offerApplication.findFirstOrThrow({
    where: { offerId: offers.pub, affiliateId: partner.affiliate!.id },
  });
  expect(app.status).toBe('PENDING');
  // Staff see the request where they always do
  await sp.goto(`${BASE_URL}/admin/network?tab=requests`);
  await expect(sp.getByText(`Funded 50K ${run}`).first()).toBeVisible();
});
