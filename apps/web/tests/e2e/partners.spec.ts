/**
 * Partner management end to end (SPEC PRT-4, ADM-2, ADM-3, ADM-7): a partner builds a short link
 * in the portal; an affiliate manager suspends the partner from the profile with a reason; the
 * old Customers screen sends staff to Traders.
 */
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

test.afterAll(async () => {
  await cleanup();
});

const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

test('a partner makes a short link, then a manager suspends the partner with a reason', async ({
  browser,
}) => {
  const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-prt' });
  if (!partner.affiliate) throw new Error('no affiliate');
  const affiliateId = partner.affiliate.id;

  // The partner builds a short link with a campaign and a sub-ID. Each session gets its own
  // client IP on the context, so its API requests count against their own sign-in limit.
  const partnerContext = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const page = await partnerContext.newPage();
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })).ok(),
  ).toBe(true);
  await page.goto(`${BASE_URL}/affiliate/links`);
  await page.getByLabel('Campaign', { exact: true }).fill('e2e-spring');
  await page.getByLabel('Sub-ID s1').fill('banner-1');
  await page.getByLabel('Landing page (optional)').fill('https://elsewhere.invalid/');
  await expect(page.getByText(/Links can land on/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make a short link' })).toBeDisabled();
  await page.getByLabel('Landing page (optional)').fill('');
  await page.getByRole('button', { name: 'Make a short link' }).click();
  await expect(page.locator('code', { hasText: '/s/' }).first()).toBeVisible();
  const short = await prisma.shortLink.findFirstOrThrow({ where: { affiliateId } });
  expect(short.params).toMatchObject({ s1: 'banner-1' });

  // An affiliate manager, in their own browser session
  const staffContext = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const s = await staffContext.newPage();
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'affiliate_manager', prefix: 'e2e-prt' });
  expect(
    (await post(s, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const enable = await (await post(s, '/api/auth/two-factor/enable', { password: staff.password })).json();
  expect(
    (
      await post(s, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(enable.totpURI)) })
    ).ok(),
  ).toBe(true);

  await s.goto(`${BASE_URL}/admin/partners/${affiliateId}`);
  await s.getByRole('button', { name: 'Suspend', exact: true }).click();
  const dialog = s.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Suspend', exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Reason').fill('Incentivised traffic');
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(s.getByText('Incentivised traffic').first()).toBeVisible();
  const change = await prisma.affiliateStatusChange.findFirstOrThrow({ where: { affiliateId } });
  expect(change).toMatchObject({ fromStatus: 'ACTIVE', toStatus: 'SUSPENDED', changedById: staff.user.id });

  // The profile tabs keep their place in the address
  await s.getByRole('tab', { name: 'Links' }).click();
  await expect(s).toHaveURL(/tab=links/);
  await expect(s.getByText(short.code)).toBeVisible();

  // The retired Customers screen sends staff to Traders
  await s.goto(`${BASE_URL}/admin/customers`);
  await expect(s).toHaveURL(/\/admin\/traders$/);
  await expect(s.getByRole('heading', { name: 'Traders' })).toBeVisible();
  await staffContext.close();
  await partnerContext.close();
});
