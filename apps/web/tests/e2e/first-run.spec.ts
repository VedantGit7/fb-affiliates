/**
 * The first run on an empty database (P5 step 5.1): the first super admin, made with the command
 * the web image ships (node apps/web/cli/create-admin.mjs), opens the invitation, chooses a
 * password, must turn on two-step sign-in, and reaches the back office.
 *
 * Runs only when FIRST_ADMIN_EMAIL names the admin the command just made (scripts/test-images.sh
 * does both, before any other test adds staff); skipped otherwise.
 */
import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { BASE_URL, testIp } from '../helpers/env';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';
import { totp } from '../helpers/totp';

const EMAIL = process.env.FIRST_ADMIN_EMAIL ?? '';
const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const [w, h, tag] of [
    [800, 900, '800'],
    [390, 844, 'phone'],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.screenshot({ path: `${SHOTS}/first-run-${name}-${tag}.png`, fullPage: true });
  }
}

test.skip(!EMAIL, 'needs FIRST_ADMIN_EMAIL (scripts/test-images.sh)');

test('the first admin accepts the invitation, sets up two-step sign-in and reaches the back office', async ({
  page,
}) => {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  // The command sent the invitation a moment ago
  const msg = await waitForEmail(EMAIL, new Date(Date.now() - 10 * 60_000), 30_000);
  const link = (await linkFromEmail(msg, '/reset-password/')).replace(/^https?:\/\/[^/]+/, BASE_URL);
  await page.goto(link);
  await shot(page, 'invitation');
  const password = `First-${randomUUID()}`;
  await page.getByLabel('New password').fill(password);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByText('Password updated').last()).toBeVisible();

  await page.goto('/login');
  await page.getByLabel('Email address').fill(EMAIL);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Staff must turn on two-step sign-in first
  await page.waitForURL('**/account/security?required=1');
  await page.getByLabel('Confirm your password to start').fill(password);
  await page.getByRole('button', { name: 'Set up two-factor' }).click();
  const secret = (await page.getByTestId('totp-secret').textContent())?.trim() ?? '';
  expect(secret.length).toBeGreaterThan(10);
  const input = page.locator('input[data-input-otp]').first();
  await input.click();
  await input.fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByTestId('2fa-status')).toHaveText('On');
  await page.getByRole('button', { name: 'Continue to dashboard' }).click();
  await page.waitForURL('**/admin');
  // One main landmark per page (the sidebar box once was a second <main>)
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('Loading', { timeout: 15_000 });
  await shot(page, 'dashboard');

  // A super admin sees every area; System health lists the services that run from the images
  await page.goto('/admin/system');
  await expect(page.getByRole('main')).toContainText(/tracker/i);
  await shot(page, 'system');
});
