/**
 * The staff menu choices, the menu search (Ctrl+K) at 800px, and a partner's first steps at phone
 * width (6.68).
 */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

let hiddenBefore: string[] = [];

test.beforeAll(async () => {
  hiddenBefore = (
    await prisma.brand.findUniqueOrThrow({
      where: { id: DEFAULT_BRAND_ID },
      select: { hiddenMenuPages: true },
    })
  ).hiddenMenuPages;
});

test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { hiddenMenuPages: hiddenBefore } });
  await cleanup();
});

async function open(browser: Browser, width: number) {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width, height: 900 },
    extraHTTPHeaders: { origin: BASE_URL, 'x-forwarded-for': testIp() },
  });
  return { context, page: await context.newPage() };
}

async function staffSession(page: Page) {
  const { email, password } = await createTestUser({
    role: 'ADMIN',
    staffRole: 'super_admin',
    prefix: 'e2e-menu',
  });
  expect((await page.request.post('/api/auth/sign-in/email', { data: { email, password } })).ok()).toBe(true);
  const enable = await (
    await page.request.post('/api/auth/two-factor/enable', { data: { password } })
  ).json();
  const code = totp(secretFromOtpauthUri(enable.totpURI));
  expect((await page.request.post('/api/auth/two-factor/verify-totp', { data: { code } })).ok()).toBe(true);
}

const noSideways = async (page: Page, name: string) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    `${name} scrolls sideways`,
  ).toBeLessThanOrEqual(0);

test('staff: search the menu with Ctrl+K and hide a page from the menu', async ({ browser }) => {
  const { context, page } = await open(browser, 800);
  await staffSession(page);
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { hiddenMenuPages: [] } });

  await page.goto('/admin');
  await expect(page.getByRole('button', { name: 'Find pages and partners (Ctrl+K)' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog');
  await search.getByPlaceholder('Search pages and partners…').fill('gold');
  await expect(search.getByRole('option', { name: 'Loyalty' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/admin\/loyalty$/);

  // Hide Loyalty from the menu on Program settings
  await page.goto('/admin/program-settings');
  await expect(page.getByRole('checkbox', { name: /^Dashboard/ })).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Loyalty' }).click();
  await page.getByRole('button', { name: 'Save menu' }).click();
  await expect(page.getByText('Staff menu saved')).toBeVisible();
  await noSideways(page, 'program settings');
  const sidebar = page.locator('[data-sidebar="sidebar"]').first();
  await expect(sidebar.getByRole('button', { name: 'Loyalty' })).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Show 1 hidden page' }).click();
  await expect(sidebar.getByRole('button', { name: 'Loyalty' })).toBeVisible();

  // The search still finds it, marked
  await page.keyboard.press('Control+k');
  await search.getByPlaceholder('Search pages and partners…').fill('loyalty');
  await expect(search.getByRole('option', { name: /Loyalty.*Hidden from the menu/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // My menu (6.69): hide Traders for me only; Loyalty is already hidden for everyone
  await sidebar.getByRole('button', { name: 'Hide them again' }).click();
  await sidebar.locator('[aria-haspopup="menu"]').last().click();
  await page.getByRole('menuitem', { name: 'My menu' }).click();
  const mine = page.getByRole('dialog', { name: 'My menu' });
  await expect(mine.getByRole('checkbox', { name: /^Loyalty/ })).toBeDisabled();
  await expect(mine.getByText('(hidden for everyone)')).toBeVisible();
  await mine.getByRole('checkbox', { name: 'Traders' }).click();
  await mine.getByRole('button', { name: 'Save my menu' }).click();
  await expect(page.getByText('Your menu is saved')).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Traders' })).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: 'Show 2 hidden pages' })).toBeVisible();
  // Only mine: the programme's menu still lists one hidden page
  expect((await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).hiddenMenuPages).toEqual(
    ['/admin/loyalty'],
  );
  await context.close();
});

test('partner: first steps on the dashboard at phone width', async ({ browser }) => {
  const { context, page } = await open(browser, 375);
  const p = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-steps' });
  expect(
    (
      await page.request.post('/api/auth/sign-in/email', { data: { email: p.email, password: p.password } })
    ).ok(),
  ).toBe(true);

  await page.goto('/affiliate');
  const steps = page.getByTestId('first-steps');
  await expect(steps.getByText('Your first steps')).toBeVisible();
  // Test partners start with their documents approved
  await expect(steps.getByText('1 of 5 done')).toBeVisible();
  const linkStep = steps.locator('li', { hasText: 'Make your first link' });
  await linkStep.getByRole('button', { name: 'Mark as done' }).click();
  await expect(steps.getByText('2 of 5 done')).toBeVisible();
  await expect(linkStep.getByRole('button', { name: 'Not done' })).toBeVisible();
  await noSideways(page, 'partner dashboard');

  await steps.getByRole('button', { name: 'Hide this list' }).click();
  await expect(page.getByTestId('first-steps')).toHaveCount(0);
  await page.goto('/affiliate/settings');
  await page.getByRole('button', { name: 'Show on my dashboard' }).click();
  await expect(page.getByRole('button', { name: 'Hide from my dashboard' })).toBeVisible();
  await page.goto('/affiliate');
  await expect(page.getByTestId('first-steps')).toBeVisible();
  await context.close();
});
