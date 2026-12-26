/** Admin → System health at tablet and phone width: the parts, the jobs, and "Check now". */
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

let staffId = '';
test.afterAll(async () => {
  await prisma.integrityCheck.deleteMany({ where: { triggeredBy: staffId } });
  await cleanup();
});

const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const shot = async (page: Page, name: string) => {
  if (process.env.WALK_DIR)
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
};

test('staff see every part and can check that the money adds up', async ({ page }) => {
  // LOAD_WALK=1: on a load-sized test database (step 5.4's restore), where the money check takes minutes
  const big = !!process.env.LOAD_WALK;
  test.setTimeout(big ? 900_000 : 120_000);
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-sys' });
  staffId = staff.user.id;
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const enable = await post(page, '/api/auth/two-factor/enable', { password: staff.password });
  const { totpURI } = await enable.json();
  expect(
    (
      await post(page, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(totpURI)) })
    ).ok(),
  ).toBe(true);

  await page.setViewportSize({ width: 800, height: 1000 });
  await page.goto(`${BASE_URL}/admin/system`);
  await expect(page.getByRole('heading', { name: 'System health', level: 1 })).toBeVisible();
  const web = page.getByRole('listitem').filter({ hasText: 'Web app' }).first();
  await expect(web).toContainText('Works');
  await expect(page.getByText('What we send and process')).toBeVisible();
  // Backups (step 5.4): the change log and the nightly copy, whether set up here or not
  await expect(page.getByText('Backups', { exact: true })).toBeVisible();
  await expect(page.getByText('Backups: the database’s change log')).toBeVisible();
  await expect(page.getByText('Backups: the nightly full copy')).toBeVisible();

  await page.getByRole('button', { name: 'Show all jobs' }).click();
  await expect(page.getByText('Release commissions after their hold period')).toBeVisible();

  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText(`by ${staff.user.name}`)).toBeVisible({ timeout: big ? 600_000 : 60_000 });
  await expect(page.getByText('Every payment sent or cancelled equals')).toBeVisible();
  await expect(page.getByRole('row', { name: /Cost, less what is owed and paid/ })).toContainText('0.00');
  expect(await fits(page)).toBe(true);
  await shot(page, 'system-800');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Check now' })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await shot(page, 'system-phone');
});
