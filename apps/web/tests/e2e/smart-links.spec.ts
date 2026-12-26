/**
 * Smart links, banner views and favourites in the browser at 800px (TRK-11, TRK-12, MKT-5;
 * step 3.7): staff make a smart link for the programme and upload a banner; a partner uses the
 * smart link, makes their own and places the banner; a phone and a computer follow the same link
 * to different pages; both sides see the results. Needs the tracker.
 * Set WALK_DIR to keep a screenshot of each screen. Run with the worker stopped.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { refreshDailyStats } from '@fb/stats';
import { type Browser, devices, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, TRACKER_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';
import { pickCountry } from '../helpers/ui';

const run = randomBytes(3).toString('hex');
const LANDING = `${TRACKER_URL}/_dev/landing`;
// Headless browsers say so in their user agent, and the tracker counts those as bots
const DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const PHONE = devices['iPhone 14'].userAgent;
let brandBefore: { landingUrl: string | null; allowedRedirectHosts: string[] };

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (process.env.WALK_DIR) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
  }
}
const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });

async function newPage(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    locale: 'en-GB',
    userAgent: DESKTOP,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL });
  return context.newPage();
}
/** Where a visitor with this browser ends up. */
async function visit(browser: Browser, url: string, userAgent: string) {
  const context = await browser.newContext({ userAgent, locale: 'en-GB' });
  const page = await context.newPage();
  await page.goto(url);
  const at = new URL(page.url());
  await context.close();
  return at;
}

test.beforeAll(async () => {
  brandBefore = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { landingUrl: true, allowedRedirectHosts: true },
  });
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { landingUrl: LANDING, allowedRedirectHosts: [] },
  });
});
test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: brandBefore });
  await prisma.smartLink.deleteMany({ where: { name: { contains: run } } });
  await prisma.creative.deleteMany({ where: { name: { contains: run } } });
  await prisma.landingPage.deleteMany({ where: { name: { contains: run } } });
  await cleanup();
});

test('from a smart link and a banner to their results', async ({ browser }) => {
  test.setTimeout(240_000);
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-smart' });
  const s = await newPage(browser);
  await post(s, '/api/auth/sign-in/email', { email: staff.email, password: staff.password });
  const enable = await (await post(s, '/api/auth/two-factor/enable', { password: staff.password })).json();
  await post(s, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(enable.totpURI)) });

  // ── Staff: a page for phones, and a smart link that sends phones there and splits the rest
  await post(s, '/api/admin/links/landing-pages', { name: `Phones ${run}`, url: `${LANDING}?p=phone` });
  await s.goto(`${BASE_URL}/admin/links`);
  await s.getByRole('button', { name: 'Add smart link' }).click();
  let dialog = s.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Programme ${run}`);
  await dialog.getByLabel('Description (optional)').fill('Phones first, the rest split');
  await dialog.getByRole('button', { name: 'Rule 1, add a page to split with' }).click();
  await dialog.getByLabel('Rule 1, share of page 1').fill('70');
  await dialog.getByLabel('Rule 1, share of page 2').fill('30');
  await expect(dialog.getByText('70%')).toBeVisible();
  // Twice the same page is refused, with the reason
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('same page twice');
  await dialog.getByLabel('Rule 1, page 2').selectOption('custom');
  await dialog.getByLabel('Rule 1, address of page 2').fill(`${LANDING}?p=b`);
  // A new rule goes above the one for everyone
  await dialog.getByRole('button', { name: 'Add a rule' }).click();
  await dialog.locator('label', { hasText: 'Phone' }).first().click();
  await dialog.getByLabel('Rule 1, page 1').selectOption({ label: `Phones ${run}` });
  await expect(dialog.getByText('Phone', { exact: true }).first()).toBeVisible();
  await shot(s, '01-staff-smart-link-editor');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(s.getByText('Smart link added').last()).toBeVisible();
  const card = s.getByRole('region', { name: `Programme ${run}` });
  await expect(card.getByText(`Phones ${run}`)).toBeVisible();
  await expect(card.getByText('70%')).toBeVisible();
  await expect(s.getByText('In 1 smart link rule')).toBeVisible();
  await shot(s, '02-staff-links');

  // ── Staff: a banner
  const png = await s.evaluate(() => {
    const c = document.createElement('canvas');
    [c.width, c.height] = [728, 90];
    const x = c.getContext('2d') as CanvasRenderingContext2D;
    x.fillStyle = '#123';
    x.fillRect(0, 0, 728, 90);
    return c.toDataURL('image/png').split(',')[1] as string;
  });
  const up = await s.request.fetch(`${BASE_URL}/api/admin/creatives`, {
    method: 'POST',
    headers: { origin: BASE_URL },
    multipart: {
      kind: 'BANNER',
      name: `Banner ${run}`,
      file: { name: 'b.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    },
  });
  expect(up.status()).toBe(201);
  const creativeId = (await up.json()).id as string;

  // ── Partner: uses the ready-made smart link and makes their own
  const made = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-smart' });
  const p = await newPage(browser);
  await post(p, '/api/auth/sign-in/email', { email: made.email, password: made.password });
  await p.goto(`${BASE_URL}/affiliate/links`);
  const ready = p.getByRole('region', { name: `Programme ${run}` });
  await expect(ready.getByText('Ready-made')).toBeVisible();
  await expect(ready.getByRole('button', { name: /^Edit/ })).toHaveCount(0);
  await ready.getByRole('button', { name: `Copy the link Programme ${run}` }).click();
  const link = await p.evaluate(() => navigator.clipboard.readText());
  expect(new URL(link).searchParams.get('sl')).toBeTruthy();

  await p.getByRole('button', { name: 'Add smart link' }).click();
  dialog = p.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Mine ${run}`);
  await pickCountry(p, 'Countries', 'germany', 'Germany').catch(async () => p.keyboard.press('Escape'));
  await expect(dialog.getByRole('button', { name: /Remove Germany/ })).toBeVisible();
  await dialog.getByLabel('Browser languages').selectOption('de');
  await dialog.getByLabel('Rule 1, page 1').selectOption('custom');
  await dialog.getByLabel('Rule 1, address of page 1').fill('https://evil.example.org/');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('must be on');
  await shot(p, '03-partner-smart-link-refused');
  await dialog.getByLabel('Rule 1, address of page 1').fill(`${LANDING}?p=de`);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(p.getByText('Smart link added').last()).toBeVisible();
  await expect(p.getByRole('region', { name: `Mine ${run}` }).getByText('Yours')).toBeVisible();

  // The builder: a smart link has no direct link, and fits in a short link
  await p.getByLabel('Choose a landing page').selectOption({ label: `Programme ${run}` });
  await expect(p.getByRole('button', { name: 'Copy built tracking link' })).toBeVisible();
  await expect(p.getByRole('button', { name: 'Copy built direct link' })).toHaveCount(0);
  await p.getByLabel('Short link name (optional)').fill(`Bio ${run}`);
  await p.getByRole('button', { name: 'Make a short link' }).click();
  await expect(p.getByText(`Smart link: Programme ${run}`)).toBeVisible();

  // ── Visitors: the same link, two pages
  const phone = await visit(browser, link, PHONE);
  expect(phone.searchParams.get('p')).toBe('phone');
  const desktop = await visit(browser, link, DESKTOP);
  expect(desktop.searchParams.get('p')).not.toBe('phone');
  const short = await prisma.shortLink.findFirstOrThrow({ where: { name: `Bio ${run}` } });
  const bio = await visit(browser, `${TRACKER_URL}/s/${short.code}`, PHONE);
  expect(bio.searchParams.get('p')).toBe('phone');

  await p.reload();
  const phones = ready.getByRole('row', { name: new RegExp(`Phones ${run}`) });
  await expect(phones).toContainText('100%');
  await expect(phones.getByRole('cell').nth(1)).toHaveText('2');
  await shot(p, '04-partner-links');
  await ready.getByRole('button', { name: /analytics/i }).click();
  await expect(p.getByRole('dialog')).toContainText(`Programme ${run}`);
  await shot(p, '05-partner-smart-link-analytics');
  await p.keyboard.press('Escape');

  // ── Partner: the banner is new, becomes a favourite, and goes on a page
  await p.goto(`${BASE_URL}/affiliate/creatives`);
  const star = p.getByRole('button', { name: `Favourite Banner ${run}` });
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await p.reload();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await p.getByLabel(/^Favourites \(1\)/).check();
  await p.getByLabel(/^New \(/).check();
  await expect(p.getByRole('button', { name: /^Favourite / })).toHaveCount(1);
  await expect(p.getByText('New', { exact: true })).toBeVisible();
  await p.getByRole('button', { name: 'Embed code' }).click();
  const embed = await p.evaluate(() => navigator.clipboard.readText());

  const site = await (await browser.newContext({ userAgent: DESKTOP, locale: 'en-GB' })).newPage();
  for (let i = 0; i < 4; i++) {
    const seen = site.waitForResponse((r) => r.url().includes('/i/'));
    await site.goto(LANDING);
    await site.setContent(`<h1>A partner’s site</h1>${embed}`);
    expect((await seen).status()).toBe(200);
  }
  await site.locator('a').first().click();
  await site.waitForTimeout(500);
  await expect
    .poll(
      async () =>
        (await prisma.impressionDay.aggregate({ where: { creativeId }, _sum: { impressions: true } }))._sum
          .impressions,
      { timeout: 15_000 },
    )
    .toBe(4);

  await p.reload();
  await p.getByLabel(/^Favourites \(1\)/).check();
  await expect(p.getByText(/4 views · CTR 25\.0%/)).toBeVisible();
  await shot(p, '06-partner-creatives');

  // ── Both see the results
  await s.goto(`${BASE_URL}/admin/creatives`);
  const row = s.getByRole('row', { name: new RegExp(`Banner ${run}`) });
  await expect(row).toContainText('CTR 25.0%');
  await expect(row).toContainText('favourite of 1');
  await shot(s, '07-staff-creatives');
  await s.goto(`${BASE_URL}/admin/links`);
  await expect(card.getByRole('row', { name: new RegExp(`Phones ${run}`) })).toContainText('2');
  await shot(s, '08-staff-links-results');
  await s.goto(`${BASE_URL}/admin/partners/${made.affiliate?.id}?tab=links`);
  await expect(s.getByRole('region', { name: `Mine ${run}` }).getByText('Partner’s own')).toBeVisible();
  await expect(card.getByRole('row', { name: new RegExp(`Phones ${run}`) })).toContainText('2');
  await shot(s, '10-staff-partner-links');
  await s.getByRole('button', { name: 'Analytics, all links' }).click();
  await expect(s.getByRole('dialog').getByText('Latest clicks')).toBeVisible();
  await shot(s, '11-staff-partner-analytics');
  await s.goto(`${BASE_URL}/admin/links`);
  await refreshDailyStats(prisma);
  await p.goto(
    `${BASE_URL}/affiliate/reports?report=custom&groupBy=day&measures=impressions,bannerClicks,clickRate,clicks&period=7d`,
  );
  await expect(p.getByText('25.0%').first()).toBeVisible();
  await shot(p, '09-partner-report');

  // ── Turned off, the link goes to its usual page
  await card.getByRole('switch', { name: `Programme ${run} on` }).click();
  await expect(s.getByText('Smart link off: its links go to their usual page')).toBeVisible();
  expect((await visit(browser, link, PHONE)).searchParams.get('p')).toBeNull();
});
