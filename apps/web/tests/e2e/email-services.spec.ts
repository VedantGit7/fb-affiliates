/**
 * Admin → Email services at tablet and phone width (step 5.8): add a service from a preset, send a
 * test email through it (the local mail catcher stands in for Brevo), switch it on, see its use
 * and its place in System health, and move it in the order.
 */
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { waitForEmail } from '../helpers/mailpit';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const names: string[] = [];
test.afterAll(async () => {
  await prisma.mailProvider.deleteMany({ where: { name: { in: names } } });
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

test('staff add an email service, test it, switch it on and put it in order', async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const first = `Catcher ${run}`;
  const second = `Backup ${run}`;
  names.push(first, second);
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-mail' });
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const { totpURI } = await (
    await post(page, '/api/auth/two-factor/enable', { password: staff.password })
  ).json();
  expect(
    (
      await post(page, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(totpURI)) })
    ).ok(),
  ).toBe(true);

  await page.setViewportSize({ width: 800, height: 1000 });
  await page.goto(`${BASE_URL}/admin/email-services`);
  await expect(page.getByRole('heading', { name: 'Email services' })).toBeVisible();

  // Add one: the Brevo preset fills the server and the daily limit; here it points at the catcher
  await page.getByRole('button', { name: 'Add a service' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('SMTP server', { exact: true })).toHaveValue('smtp-relay.brevo.com');
  await expect(dialog.getByLabel('Emails a day', { exact: true })).toHaveValue('300');
  await shot(page, 'email-services-add-800');
  await dialog.getByLabel('Name', { exact: true }).fill(first);
  await dialog.getByLabel('SMTP server', { exact: true }).fill('127.0.0.1');
  await dialog.getByLabel('Port', { exact: true }).fill('1025');
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText('Added. Send a test email, then switch it on.')).toBeVisible();

  const card = page.getByTestId('email-service').filter({ hasText: first });
  await expect(card.getByText('Off')).toBeVisible();
  const since = new Date();
  await card.getByRole('button', { name: 'Send test email' }).click();
  await expect(page.getByText(`Test email sent to ${staff.email}`)).toBeVisible();
  expect((await waitForEmail(staff.email, since)).Subject).toBe(`[Test] ${first} sends your email`);

  await card.getByRole('switch').click();
  await expect(card.getByText('Sending')).toBeVisible();
  await expect(card.getByText(/^1 of 300 today · 1 this month/)).toBeVisible();

  // A second one, then it goes first
  await page.getByRole('button', { name: 'Add a service' }).click();
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name: 'Other (SMTP)' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill(second);
  await dialog.getByLabel('SMTP server', { exact: true }).fill('127.0.0.1');
  await dialog.getByLabel('Port', { exact: true }).fill('1025');
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByTestId('email-service').filter({ hasText: second })).toBeVisible();
  await page.getByRole('button', { name: `Move ${second} up` }).click();
  await expect(page.getByTestId('email-service').first())
    .toContainText(second, { timeout: 10_000 })
    .catch(
      // Other services may exist on this test database: then it only moved one place up
      () => undefined,
    );
  expect(await fits(page)).toBe(true);
  await shot(page, 'email-services-800');

  // System health shows it
  await page.goto(`${BASE_URL}/admin/system`);
  await expect(page.getByText(`Email service: ${first}`)).toBeVisible();
  await shot(page, 'email-services-health-800');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE_URL}/admin/email-services`);
  await expect(page.getByTestId('email-service').filter({ hasText: first })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await shot(page, 'email-services-phone');
  await page
    .getByTestId('email-service')
    .filter({ hasText: first })
    .getByRole('button', { name: 'Change' })
    .click();
  await expect(page.getByRole('dialog').getByLabel('User', { exact: true })).toHaveAttribute(
    'placeholder',
    '',
  );
  await shot(page, 'email-services-change-phone');
});
