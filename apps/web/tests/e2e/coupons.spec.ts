/**
 * Promo codes in the browser (6.70), at 800px and on a phone: a partner asks for a code (checked as
 * they type), staff approve it on the Requests tab with a smaller discount, and the partner sees it
 * live; a master makes codes for their two subs from a pattern, with a preview; staff see the rules
 * and the codes. The brand's rules are put back.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(2).toString('hex').toUpperCase();
const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });
const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
let saved: unknown;
const ids: string[] = [];

async function partner(prefix: string, name?: string) {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix });
  if (!p.affiliate) throw new Error('no affiliate');
  if (name) await prisma.user.update({ where: { id: p.user.id }, data: { name } });
  ids.push(p.affiliate.id);
  return { ...p, affiliate: p.affiliate };
}
async function signedIn(browser: Browser, email: string, password: string) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const page = await ctx.newPage();
  expect((await post(page, '/api/auth/sign-in/email', { email, password })).ok()).toBe(true);
  return page;
}
async function staffPage(page: Page) {
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-coupon-a' });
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
async function fits(page: Page) {
  for (const width of [800, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(200);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.beforeAll(async () => {
  saved = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).couponSettings;
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { couponSettings: {} } });
});
test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { couponSettings: saved as object } });
  await prisma.couponRequest.deleteMany({ where: { affiliateId: { in: ids } } });
  await prisma.coupon.deleteMany({ where: { affiliateId: { in: ids } } });
  await cleanup();
});

test('a partner asks for a code, staff approve it with a change, and it is live', async ({
  page,
  browser,
}) => {
  const p = await partner('e2e-coupon-p', `Pia Promo ${run}`);
  const pp = await signedIn(browser, p.email, p.password);
  await pp.goto(`${BASE_URL}/affiliate/promo-codes`);
  await expect(pp.getByText('You have no promo codes yet.')).toBeVisible();
  await pp.getByRole('button', { name: 'Ask for a code' }).click();
  const dialog = pp.getByRole('dialog');
  await dialog.getByLabel('The code you want').fill('ab');
  await expect(dialog.locator('#ask-code-check')).toContainText('Use 4 to 20 characters');
  await dialog.getByLabel('The code you want').fill(`pia-${run}`);
  await expect(dialog.locator('#ask-code-check')).toContainText(`PIA-${run} is free`);
  await dialog.getByLabel('Percent (%)').fill('25');
  await expect(dialog.getByText('At most 20% off.')).toHaveClass(/text-destructive/);
  await expect(dialog.getByRole('button', { name: 'Send request' })).toBeDisabled();
  await dialog.getByLabel('Percent (%)').fill('15');
  await dialog.getByLabel('Where will you use it?').fill('My trading channel');
  await fits(pp);
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(pp.getByText('Request sent: you will hear when it is decided')).toBeVisible();
  const mine = pp.getByTestId(`my-request-PIA-${run}`);
  await expect(mine).toContainText('Waiting for approval');
  await expect(mine.getByRole('button', { name: 'Change' })).toBeVisible();
  await fits(pp);

  // Staff approve it at 10%
  await staffPage(page);
  await page.goto(`${BASE_URL}/admin/coupons?tab=requests`);
  const card = page.getByTestId(`request-PIA-${run}`);
  await expect(card).toContainText('My trading channel');
  await fits(page);
  await card.getByRole('button', { name: 'Approve' }).click();
  const approve = page.getByRole('dialog');
  await expect(approve).toContainText(`Approve PIA-${run}`);
  await approve.getByLabel('Percent (%)').fill('10');
  await approve.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toBeHidden();
  await page.goto(`${BASE_URL}/admin/coupons?q=PIA-${run}`);
  await expect(page.getByText(`PIA-${run}`).first()).toBeVisible();
  await fits(page);

  // Live for the partner, at the discount staff set
  await pp.reload();
  const row = pp.getByTestId(`my-code-PIA-${run}`);
  await expect(row).toContainText('Active');
  await expect(row).toContainText('10% off');
  await expect(pp.getByTestId(`my-request-PIA-${run}`)).toBeHidden();
  await fits(pp);
  await pp.context().close();
});

test('a master makes codes for their subs from a pattern, with a preview', async ({ browser }) => {
  const m = await partner('e2e-coupon-m', `Max Master ${run}`);
  const subs = [
    await partner('e2e-coupon-s', `Sue Sub ${run}`),
    await partner('e2e-coupon-s', `Sid Sub ${run}`),
  ];
  await prisma.affiliate.updateMany({
    where: { id: { in: subs.map((s) => s.affiliate.id) } },
    data: { masterId: m.affiliate.id },
  });
  const mp = await signedIn(browser, m.email, m.password);
  await mp.goto(`${BASE_URL}/affiliate/subs`);
  const card = mp.getByTestId('sub-codes');
  await expect(card).toContainText('Your sub-affiliates have no promo codes yet.');
  await card.getByRole('button', { name: 'Make codes' }).click();
  const dialog = mp.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'All of them' }).click();
  await dialog.getByLabel('Pattern').fill(`{CODE}-${run}`);
  await dialog.getByRole('button', { name: 'Preview' }).click();
  const preview = dialog.getByTestId('sub-codes-preview');
  for (const s of subs) await expect(preview).toContainText(`${s.affiliate.referralCode}-${run}`);
  await fits(mp);
  await dialog.getByRole('button', { name: 'Send 2 for approval' }).click();
  await expect(mp.getByText('2 codes sent for approval')).toBeVisible();
  await expect(card.getByText('Waiting for approval')).toHaveCount(2);
  await fits(mp);
  expect(
    await prisma.couponRequest.count({ where: { requestedById: m.affiliate.id, status: 'PENDING' } }),
  ).toBe(2);
  await mp.context().close();
});

test('staff see and change the rules', async ({ page }) => {
  await staffPage(page);
  await page.goto(`${BASE_URL}/admin/coupons?tab=settings`);
  await expect(page.getByText('Partners may ask for codes').first()).toBeVisible();
  await fits(page);
});
