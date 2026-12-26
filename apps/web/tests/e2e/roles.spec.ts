import { expect, test } from '@playwright/test';
import { cleanup, createTestUser } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

test.afterAll(cleanup);

test('a marketing user only sees and opens the pages their role allows', async ({ page }) => {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const { email, password } = await createTestUser({
    role: 'ADMIN',
    staffRole: 'marketing',
    prefix: 'e2e-mkt',
  });

  // Sign in and turn on 2FA through the API; page.request shares the browser's cookies
  expect(
    (
      await page.request.post('/api/auth/sign-in/email', {
        data: { email, password },
        headers: { origin: BASE_URL },
      })
    ).ok(),
  ).toBe(true);
  const enable = await (
    await page.request.post('/api/auth/two-factor/enable', {
      data: { password },
      headers: { origin: BASE_URL },
    })
  ).json();
  const code = totp(secretFromOtpauthUri(enable.totpURI));
  expect(
    (
      await page.request.post('/api/auth/two-factor/verify-totp', {
        data: { code },
        headers: { origin: BASE_URL },
      })
    ).ok(),
  ).toBe(true);

  await page.goto('/admin');
  const sidebar = page.locator('[data-sidebar="sidebar"]');
  await expect(sidebar.getByText('Marketing', { exact: true }).first()).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Coupons' })).toBeVisible();
  // Payouts is open to Marketing for its sign-off stage (P2 step 2.7); invoices and staff are not
  await expect(sidebar.getByRole('button', { name: 'Payouts' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Staff & roles' })).toHaveCount(0);

  // Typing the address of a page the role cannot open goes back to the dashboard
  await page.goto('/admin/invoices');
  await page.waitForURL((url) => url.pathname === '/admin');
  await expect(page.getByText('Your role does not have access to that page.')).toBeVisible();
});
