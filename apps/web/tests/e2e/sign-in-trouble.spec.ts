/**
 * Why someone cannot sign in, in the browser (6.71), at 800px and on a phone: a partner who types a
 * wrong password twice sees a reference and the "choose a new password or use a code" hint, asks
 * for help from the sign-in page; an old link explains itself; staff see the answer on the Access
 * tab and on Troubleshoot, and delete an invited partner from the Invited tab, then invite again.
 */
import { randomBytes } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { BASE_URL, testIp, uniqueEmail } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });
const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
async function fits(page: Page) {
  for (const width of [800, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(200);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}
async function staffPage(page: Page) {
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: `e2e-sit-${run}` });
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const enable = await (await post(page, '/api/auth/two-factor/enable', { password: staff.password })).json();
  expect(
    (
      await post(page, '/api/auth/two-factor/verify-totp', {
        code: totp(secretFromOtpauthUri(enable.totpURI)),
      })
    ).ok(),
  ).toBe(true);
}

test.afterAll(async () => {
  await cleanup();
});

test('a partner who cannot get in sees why, asks for help, and staff see the answer', async ({ browser }) => {
  const p = await createTestUser({ role: 'AFFILIATE', prefix: `e2e-sit-p-${run}` });
  await prisma.user.update({ where: { id: p.user.id }, data: { name: 'Pat Problem' } });
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email address').fill(p.email);
  for (let i = 0; i < 2; i++) {
    await page.getByLabel('Password', { exact: true }).fill(`wrong-${i}`);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Ref' })).toContainText(/Ref [2-9A-HJKMNP-Z]{6}/);
  }
  await expect(page.getByText('Not sure of your password?')).toBeVisible();
  await page.getByRole('button', { name: 'Having trouble signing in?' }).click();
  await page.getByLabel('Anything else (optional)').fill('My password stopped working');
  await fits(page);
  await page.getByRole('button', { name: 'Send to our team' }).click();
  await expect(page.getByText('Our team has your message')).toBeVisible();

  // An unknown password link explains itself and offers a new one
  await page.goto('/reset-password?invite=partner&error=INVALID_TOKEN&why=replaced&ref=K7Q2MX');
  await expect(page.getByText('A newer link was sent')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Get a new link' })).toBeVisible();
  await page.goto('/reset-password?error=INVALID_TOKEN&why=used');
  await expect(page.getByText('You already chose your password')).toBeVisible();
  await fits(page);
  await ctx.close();

  // Staff: the Access tab says what is wrong and offers the fix
  const staff = await browser.newPage();
  await staffPage(staff);
  await staff.goto(`/admin/partners/${p.affiliate!.id}?tab=access`);
  const card = staff.getByTestId('sign-in-check');
  await expect(card.getByText('Wrong password 2 times')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Send a new password link' })).toBeVisible();
  await expect(card.getByText('Help asked for from the sign-in page').first()).toBeVisible();
  await fits(staff);

  // Troubleshoot finds them by name
  await staff.goto('/admin/troubleshoot');
  await staff.getByLabel('Search').fill('Pat Problem');
  await staff.getByRole('button', { name: 'Look up' }).click();
  await expect(staff.getByTestId('troubleshoot-results').getByText('Wrong password 2 times')).toBeVisible();
  await expect(staff.getByText('Known problems')).toBeVisible();
  await fits(staff);
  await staff.close();
});

test('staff cancel an invitation from the Invited tab and invite the same person again', async ({ page }) => {
  await staffPage(page);
  const email = uniqueEmail(`e2e-sit-inv-${run}`);
  const added = await post(page, '/api/admin/affiliates', { name: `Ivy Invite ${run}`, email });
  expect(added.status()).toBe(201);
  const { affiliate } = await added.json();
  trackUser(affiliate.userId);

  await page.goto(`/admin/partners?tab=invited&q=${encodeURIComponent(email)}`);
  await page.getByRole('button', { name: `Cancel the invitation of Ivy Invite ${run}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Removed for good')).toBeVisible();
  await dialog.getByLabel(/to confirm/).fill(affiliate.referralCode);
  await fits(page);
  await dialog.getByRole('button', { name: 'Cancel invitation' }).click();
  await expect(page.getByText(`Invitation cancelled. ${email} can be invited again.`)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await prisma.user.count({ where: { id: affiliate.userId } })).toBe(0);

  await page.getByRole('button', { name: 'Invite again' }).click();
  const add = page.getByRole('dialog');
  await expect(add.getByLabel('Email', { exact: false }).first()).toHaveValue(email);
});
