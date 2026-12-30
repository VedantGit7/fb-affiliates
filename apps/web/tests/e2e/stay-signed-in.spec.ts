/**
 * Staying signed in across a browser restart (lib/signed-in-home): the 7-day sign-in cookie is
 * kept, and opening the site's address or the sign-in page takes someone still signed in to
 * their home instead of showing the form again. Staff sign in through the page with a two-step
 * code. A partner whose account is no longer active still gets the form (no loop).
 */
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });

/** A browser restart: only cookies with an expiry survive. */
async function restart(page: Page, browser: Browser) {
  const state = await page.context().storageState();
  const kept = state.cookies.filter((c) => c.expires !== -1);
  expect(kept.some((c) => c.name.endsWith('better-auth.session_token'))).toBe(true);
  const ctx = await browser.newContext({ storageState: { ...state, cookies: kept } });
  await ctx.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  return ctx.newPage();
}

async function signInOnPage(page: Page, email: string, password: string) {
  await page.goto(`${BASE_URL}/login`);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('form button[type="submit"]').last().click();
}

test.afterAll(async () => {
  await cleanup();
});

test('a partner reopening the site after a restart lands in the portal, not on the sign-in form', async ({
  page,
  browser,
}) => {
  const partner = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-stay-p' });
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await signInOnPage(page, partner.email, partner.password);
  await page.waitForURL(/\/affiliate/);

  const p2 = await restart(page, browser);
  await p2.goto(`${BASE_URL}/`);
  await expect(p2).toHaveURL(/\/affiliate/);
  await p2.goto(`${BASE_URL}/login`);
  await expect(p2).toHaveURL(/\/affiliate/);
  await p2.goto(`${BASE_URL}/login?next=/affiliate/subs`);
  await expect(p2).toHaveURL(/\/affiliate\/subs/);
  // Another area would refuse them and send them back here: they go home instead
  await p2.goto(`${BASE_URL}/login?next=/admin`);
  await expect(p2).toHaveURL(`${BASE_URL}/affiliate`);

  // No longer active: the proxy sends them to sign-in, and the form shows (no loop)
  await prisma.user.update({ where: { id: partner.user.id }, data: { status: 'SUSPENDED' } });
  await p2.goto(`${BASE_URL}/affiliate`);
  await expect(p2).toHaveURL(/\/login/);
  await expect(p2.locator('#email')).toBeVisible();
  await p2.context().close();
});

test('staff signed in with a two-step code reopen the site after a restart and land in the back office', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-stay-a' });
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const enable = await (await post(page, '/api/auth/two-factor/enable', { password: staff.password })).json();
  const secret = secretFromOtpauthUri(enable.totpURI);
  expect((await post(page, '/api/auth/two-factor/verify-totp', { code: totp(secret) })).ok()).toBe(true);
  await page.context().clearCookies();

  await signInOnPage(page, staff.email, staff.password);
  await expect(page.getByText('Two-factor authentication')).toBeVisible();
  // A code not used yet (the one above was spent)
  await new Promise((r) => setTimeout(r, 31_000));
  await page.keyboard.type(totp(secret));
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL(/\/admin/);

  const p2 = await restart(page, browser);
  await p2.goto(`${BASE_URL}/`);
  await expect(p2).toHaveURL(/\/admin/);
  await p2.goto(`${BASE_URL}/login?next=/admin/partners`);
  await expect(p2).toHaveURL(/\/admin\/partners/);
  await p2.context().close();
});
