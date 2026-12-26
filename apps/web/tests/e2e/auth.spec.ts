import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, setPartnerStatus, trackUser } from '../helpers/db';
import { testIp, uniqueEmail } from '../helpers/env';
import { codeFromSubject, waitForEmail } from '../helpers/mailpit';
import { totp } from '../helpers/totp';
import { pickCountry } from '../helpers/ui';

test.afterAll(cleanup);

// Each test acts as its own client for the per-IP sign-in rate limits (as in tests/api).
test.beforeEach(async ({ page }) => {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
});

async function typeCode(page: Page, code: string) {
  const input = page.locator('input[data-input-otp]').first();
  await input.click();
  await input.fill(code);
}

test('an affiliate applies, is approved, signs in and sees the real commission rate', async ({ page }) => {
  const email = uniqueEmail('e2e-applicant');
  const password = 'e2e-applicant-pass-1';

  await page.goto('/register');
  await page.getByLabel('Full name').fill('Erin Example');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password').fill(password);
  // Country and the agreement (ONB-2, ONB-6): it can be read before ticking
  // The picker knows local names: "deutsch" finds Germany
  await pickCountry(page, 'Country of residence', 'deutsch', 'Germany');
  await expect(page.getByLabel('Country of residence', { exact: true })).toHaveText(/Germany \(DE\)/);
  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /accept the Partner Agreement/ })).toBeVisible();
  await page.getByRole('button', { name: 'Partner Agreement' }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Partner Agreement' })).toBeVisible();
  await expect(page.getByRole('dialog').getByTestId('agreement-text')).toContainText('How you are paid');
  await page.keyboard.press('Escape');
  await page.getByRole('checkbox', { name: /accept the Partner Agreement/ }).check();
  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByText('Application received')).toBeVisible();

  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  trackUser(user.id);

  // Not approved yet
  await page.goto('/login');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /awaiting approval/i })).toBeVisible();

  // Approved by staff
  await setPartnerStatus(user.id, 'ACTIVE');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/affiliate');
  // The banner describes the engine plan the partner earns under (the brand default here)
  const plan = await prisma.commissionPlan.findFirstOrThrow({
    where: {
      assignments: { some: { affiliateId: null, partnerGroupId: null, campaignId: null, country: null } },
    },
  });
  await expect(page.getByText(new RegExp(`^Earn ${Number(plan.revSharePercent ?? 0)}% of `))).toBeVisible();
});

test('staff must set up 2FA, then sign in with an authenticator code', async ({ page, browser }) => {
  const { email, password } = await createTestUser({ role: 'ADMIN', prefix: 'e2e-staff' });

  await page.goto('/login');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/account/security?required=1');
  await expect(page.getByText('Staff accounts must turn on two-factor authentication')).toBeVisible();

  await page.getByLabel('Confirm your password to start').fill(password);
  await page.getByRole('button', { name: 'Set up two-factor' }).click();
  const secret = (await page.getByTestId('totp-secret').textContent())?.trim() ?? '';
  expect(secret.length).toBeGreaterThan(10);
  await expect(page.getByTestId('backup-codes').locator('span')).toHaveCount(10);
  await typeCode(page, totp(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByTestId('2fa-status')).toHaveText('On');
  await page.getByRole('button', { name: 'Continue to dashboard' }).click();
  await page.waitForURL('**/admin');

  // New browser session: password + TOTP
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const p2 = await ctx.newPage();
  await p2.goto('/login');
  await p2.getByLabel('Email address').fill(email);
  await p2.getByLabel('Password').fill(password);
  await p2.getByRole('button', { name: 'Sign in' }).click();
  await expect(p2.getByText('Two-factor authentication')).toBeVisible();
  await typeCode(p2, totp(secret));
  await p2.getByRole('button', { name: 'Verify' }).click();
  await p2.waitForURL('**/admin');
  await ctx.close();
});

test('an affiliate signs in with an email code', async ({ page }) => {
  const { email } = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-code' });
  const since = new Date(Date.now() - 5_000);

  await page.goto('/login');
  await page.getByRole('tab', { name: 'Email code' }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByText('Check your email')).toBeVisible();

  const msg = await waitForEmail(email, since);
  await typeCode(page, codeFromSubject(msg.Subject));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/affiliate');
});

test('private pages send anonymous visitors to sign-in', async ({ page }) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin/);
});
