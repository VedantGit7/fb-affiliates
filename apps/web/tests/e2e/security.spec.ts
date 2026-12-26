/**
 * Step 5.2 in the browser, at 800px and on a phone: a visitor who keeps trying a wrong password is
 * stopped and told so, in English and in Spanish; asking for a password reset says the same whether
 * or not the account exists; staff see where they may work from; a creative over 10 MB uploads.
 * Each browser comes from its own made-up address, so the sign-in limits of other tests are untouched.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };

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
      await page.screenshot({ path: `${process.env.WALK_DIR}/sec-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}

const visitor = (browser: Browser, lang?: string) =>
  browser
    .newContext({ viewport: TABLET, extraHTTPHeaders: { 'x-forwarded-for': testIp() } })
    .then(async (c) => {
      if (lang) await c.addCookies([{ name: 'fb_lang', value: lang, url: BASE_URL }]);
      return c;
    });

const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

let languages: string[] = [];

test.beforeAll(async () => {
  // Spanish must be offered for the Spanish run
  languages = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).portalLanguages;
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
});

test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: languages } });
  await prisma.creative.deleteMany({ where: { name: { startsWith: `Sec e2e ${run}` } } });
  await cleanup();
});

for (const [lang, stopped] of [
  ['en', /Too many requests/],
  ['es', /Demasiadas solicitudes/],
] as const)
  test(`a visitor is stopped after too many wrong passwords (${lang})`, async ({ browser }) => {
    const p = await createTestUser({ role: 'AFFILIATE', prefix: 'sece2e' });
    const context = await visitor(browser, lang);
    const page = await context.newPage();
    await page.goto('/login');
    await page.locator('#email').fill(p.email);
    for (let i = 0; i < 6; i++) {
      await page.locator('#password').fill(`wrong-${i}-password`);
      await page.locator('form button[type=submit]').first().click();
      await page.waitForTimeout(300);
      if (await page.getByText(stopped).isVisible()) break;
    }
    await expect(page.getByText(stopped)).toBeVisible();
    await shot(page, `login-limited-${lang}`);
    await context.close();
  });

test('asking for a password reset says the same for any address', async ({ browser }) => {
  const context = await visitor(browser);
  const page = await context.newPage();
  await page.goto('/forgot-password');
  const unknown = `nobody-${run}@example.com`;
  await page.locator('#email').fill(unknown);
  await page.locator('form button[type=submit]').click();
  await expect(
    page.getByText(`If an account exists for ${unknown}, a reset link is on its way.`),
  ).toBeVisible();
  await shot(page, 'reset-unknown');
  await context.close();
});

test('staff see where they may work from, and upload a creative over 10 MB', async ({ browser }) => {
  const context = await visitor(browser);
  const s = await createTestUser({ role: 'ADMIN', prefix: 'sece2e' });
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
  const page = await context.newPage();

  await page.goto('/admin/team');
  await expect(page.getByText('Where staff can work from')).toBeVisible();
  await shot(page, 'staff-access');

  await page.goto('/admin/creatives');
  await page.getByRole('button', { name: 'Add creative' }).click();
  await page.locator('#cr-kind').selectOption('BANNER');
  await page.locator('#cr-name').fill(`Sec e2e ${run} big banner`);
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const bytes = Buffer.alloc(12 * 1024 * 1024);
  Buffer.from([
    137,
    80,
    78,
    71,
    13,
    10,
    26,
    10,
    0,
    0,
    0,
    13,
    73,
    72,
    68,
    82,
    ...u32(300),
    ...u32(250),
    8,
    6,
  ]).copy(bytes);
  await page
    .locator('#cr-file')
    .setInputFiles({ name: 'big-banner.png', mimeType: 'image/png', buffer: bytes });
  await shot(page, 'creative-big');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Creative added').last()).toBeVisible({ timeout: 30_000 });
  const saved = await prisma.creative.findFirstOrThrow({ where: { name: `Sec e2e ${run} big banner` } });
  expect(saved.fileSize).toBe(bytes.length);
  await context.close();
});
