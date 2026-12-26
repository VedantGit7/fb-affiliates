/**
 * The public API in the browser at 800px (API-1, BEY-17, API-5; step 3.9): staff make a key with
 * limits, call the API with it, see the calls, read the reference and revoke the key; a partner does
 * the same in the portal, a team member cannot; staff switch website analytics on and the pages
 * report themselves. Needs the simulator. Set WALK_DIR to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, SIM_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
let analyticsBefore: unknown;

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
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
    permissions: ['clipboard-read', 'clipboard-write'],
    // Playwright's own user agent says "HeadlessChrome", which website analytics does not count
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36',
  });
  return context.newPage();
}
async function staffPage(browser: Browser) {
  const s = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-api' });
  const page = await newPage(browser);
  expect((await post(page, '/api/auth/sign-in/email', { email: s.email, password: s.password })).ok()).toBe(
    true,
  );
  const on = await post(page, '/api/auth/two-factor/enable', { password: s.password });
  const { totpURI } = (await on.json()) as { totpURI: string };
  const code = totp(secretFromOtpauthUri(totpURI));
  expect((await post(page, '/api/auth/two-factor/verify-totp', { code })).ok()).toBe(true);
  return page;
}
const call = (path: string, key: string) =>
  fetch(`${BASE_URL}/api/v1${path}`, { headers: { authorization: `Bearer ${key}` } });

test.beforeAll(async () => {
  analyticsBefore = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).analyticsTag;
});
test.afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { analyticsTag: analyticsBefore as object },
  });
  await cleanup();
});

test('staff make a key, use it, see the calls and revoke it', async ({ browser }) => {
  const page = await staffPage(browser);
  await page.goto('/admin/api-keys');
  await page.getByRole('button', { name: 'Make a key' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Make the key' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Name' }).fill(`Sheet ${run}`);
  await dialog.getByRole('checkbox', { name: /^Reports/ }).click();
  await dialog
    .getByRole('checkbox', { name: /^Partners/ })
    .first()
    .click();
  await dialog.getByLabel(/Only from these addresses/).fill('not-an-ip');
  await dialog.getByRole('button', { name: 'Make the key' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Not an IP');
  await dialog.getByLabel(/Only from these addresses/).fill('');
  await shot(page, '01-staff-make-key');
  await dialog.getByRole('button', { name: 'Make the key' }).click();

  const key = ((await page.getByTestId('new-key').textContent()) ?? '').trim();
  expect(key).toMatch(/^fbk_/);
  await page.getByRole('button', { name: 'Copy' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key);
  await page.getByRole('button', { name: 'Done' }).click();
  const row = page.getByRole('listitem').filter({ hasText: `Sheet ${run}` });
  await expect(row).toContainText('never used');
  expect(await page.content()).not.toContain(key);

  expect((await call('/admin/reports?period=7d&measures=clicks', key)).status).toBe(200);
  expect((await call('/admin/payments', key)).status).toBe(403);
  await page.reload();
  await expect(row).toContainText('2 calls in 30 days');
  await shot(page, '02-staff-keys');

  await page.getByRole('tab', { name: 'Usage' }).click();
  await expect(page.getByText('/v1/admin/payments').first()).toBeVisible();
  await expect(page.getByText('403 Not allowed').first()).toBeVisible();
  await shot(page, '03-staff-usage');
  await page.getByRole('tab', { name: 'Reference' }).click();
  await page.getByLabel('Find a call').fill('partners, newest');
  await page.getByText('/api/v1/admin/partners', { exact: true }).click();
  await expect(page.getByText('Name, email, company or referral code')).toBeVisible();
  await expect(page.getByText('referral_code').first()).toBeVisible();
  await shot(page, '04-staff-reference');

  await page.getByRole('tab', { name: 'Keys' }).click();
  await row.getByRole('button', { name: 'Pause' }).click();
  await expect(row).toContainText('Paused');
  expect((await call('/me', key)).status).toBe(401);
  await row.getByRole('button', { name: 'Resume' }).click();
  await expect(row.getByRole('button', { name: 'Pause' })).toBeVisible();
  expect((await call('/me', key)).status).toBe(200);
  await row.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toBeHidden();
  expect((await call('/me', key)).status).toBe(401);
  await page.context().close();
});

test('a partner makes a key in the portal; staff see it; a team member cannot', async ({ browser }) => {
  const p = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-api' });
  const page = await newPage(browser);
  expect((await post(page, '/api/auth/sign-in/email', { email: p.email, password: p.password })).ok()).toBe(
    true,
  );
  await page.goto('/affiliate');
  await page.getByRole('button', { name: 'API', exact: true }).click();
  await expect(page).toHaveURL(/\/affiliate\/api-keys$/);
  await page.getByRole('button', { name: 'Make a key' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Name' }).fill(`Bot ${run}`);
  await dialog.getByRole('checkbox', { name: /^Reports/ }).click();
  await dialog.getByRole('button', { name: 'Make the key' }).click();
  const key = ((await page.getByTestId('new-key').textContent()) ?? '').trim();
  await shot(page, '05-partner-new-key');
  await page.getByRole('button', { name: 'Done' }).click();
  const me = (await (await call('/me', key)).json()) as { partner: { id: string } };
  expect(me.partner.id).toBe(p.affiliate?.id);
  expect((await call('/partner/balance', key)).status).toBe(403);
  await shot(page, '06-partner-keys');
  await page.getByRole('tab', { name: 'Usage' }).click();
  await expect(page.getByText('/v1/partner/balance').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Reference' }).click();
  await expect(page.getByText('/api/v1/partner/balance', { exact: true })).toBeVisible();
  await expect(page.getByText('/api/v1/admin/partners', { exact: true })).toBeHidden();
  await page.setViewportSize({ width: 375, height: 812 });
  await shot(page, '07-partner-reference-phone');
  await page.getByRole('tab', { name: 'Keys' }).click();
  await shot(page, '08-partner-keys-phone');

  // A team member has no API page
  const member = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-api-member' });
  await prisma.affiliate.deleteMany({ where: { userId: member.user.id } });
  await prisma.affiliateMember.create({
    data: {
      affiliateId: p.affiliate?.id ?? '',
      userId: member.user.id,
      permissions: ['portal.dashboard.view', 'portal.links.manage'],
    },
  });
  const team = await newPage(browser);
  expect(
    (await post(team, '/api/auth/sign-in/email', { email: member.email, password: member.password })).ok(),
  ).toBe(true);
  await team.goto('/affiliate');
  await expect(team.getByRole('button', { name: 'Links', exact: true })).toBeVisible();
  await expect(team.getByRole('button', { name: 'API', exact: true })).toBeHidden();
  expect((await team.request.get(`${BASE_URL}/api/affiliate/api-keys`)).status()).toBe(403);

  const staff = await staffPage(browser);
  await staff.goto('/admin/api-keys');
  const row = staff.getByRole('listitem').filter({ hasText: `Bot ${run}` });
  await expect(row).toContainText('Partner');
  await expect(row.getByRole('button', { name: 'Pause' })).toBeHidden();
  await staff.goto(`/admin/partners/${p.affiliate?.id}?tab=api`);
  await expect(staff.getByText(`Bot ${run}`)).toBeVisible();
  await shot(staff, '09-staff-partner-api-tab');
  for (const x of [page, team, staff]) await x.context().close();
});

test('website analytics: staff switch it on, pages report themselves through our server', async ({
  browser,
}) => {
  const staff = await staffPage(browser);
  await fetch(`${SIM_URL}/analytics/_sim/reset`, { method: 'POST' });
  await staff.goto('/admin/integrations');
  await staff.getByRole('tab', { name: 'Website analytics' }).click();
  await staff.getByLabel('Service').click();
  await staff.getByRole('option', { name: 'Plausible' }).click();
  await staff.getByLabel('Domain').fill('partners.test');
  await staff.getByLabel('Server address').fill(`${SIM_URL}/analytics`);
  await staff.getByLabel('Send page views').click();
  await staff.getByRole('button', { name: 'Save' }).click();
  await expect(staff.getByText('Page views are being sent').last()).toBeVisible();
  await staff.getByRole('button', { name: 'Send a test' }).click();
  await expect(staff.getByText(/Plausible took the page view/)).toBeVisible();
  await shot(staff, '10-website-analytics');

  const hits = async () =>
    ((await (await fetch(`${SIM_URL}/analytics/_sim/log`)).json()) as { hits: { url: string }[] }).hits.map(
      (h) => h.url,
    );
  const visitor = await newPage(browser);
  const outside: string[] = [];
  visitor.on('request', (r) => {
    if (!r.url().startsWith(BASE_URL) && /^https?:/.test(r.url())) outside.push(r.url());
  });
  await visitor.goto('/register?utm_source=e2e&ref=SECRET');
  await expect.poll(hits).toContain(`${BASE_URL}/register?utm_source=e2e`);
  expect(outside).toEqual([]);
  // The back office itself is not reported
  await staff.goto('/admin/partners');
  await staff.waitForTimeout(500);
  expect((await hits()).some((u) => u.includes('/admin'))).toBe(false);

  await staff.goto('/admin/integrations');
  await staff.getByRole('tab', { name: 'Website analytics' }).click();
  await staff.getByLabel('Send page views').click();
  await staff.getByRole('button', { name: 'Save' }).click();
  await expect(staff.getByText('Saved', { exact: true })).toBeVisible();
  await visitor.context().close();
  await staff.context().close();
});
