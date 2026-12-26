/**
 * Reports end to end (SPEC REP-1, REP-3, REP-7, PRT-6): an analyst opens Partner performance for
 * one partner, sees when the data is as of, and opens the clicks behind a number; the partner
 * opens their own reports, without the staff-only ones but with their own lists.
 */
import { refreshDailyStats } from '@fb/stats';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

test.afterAll(async () => {
  await cleanup();
});

const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
const APRIL = 'period=custom&from=2026-04-01&to=2026-04-30';

test('an analyst drills into a partner’s clicks, and the partner sees their own reports', async ({
  browser,
}) => {
  const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-rep' });
  if (!partner.affiliate) throw new Error('no affiliate');
  const affiliateId = partner.affiliate.id;
  await prisma.click.createMany({
    data: [
      { affiliateId, s1: 'e2e-banner', createdAt: new Date('2026-04-10T09:00:00Z') },
      { affiliateId, s1: 'e2e-banner', createdAt: new Date('2026-04-12T09:00:00Z') },
    ],
  });
  await refreshDailyStats(prisma, { range: { from: '2026-04-01', to: '2026-05-01' } });

  // The analyst, in their own browser session with two-step sign-in
  const staffContext = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const s = await staffContext.newPage();
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'analyst', prefix: 'e2e-rep' });
  expect(
    (await post(s, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const enable = await (await post(s, '/api/auth/two-factor/enable', { password: staff.password })).json();
  expect(
    (
      await post(s, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(enable.totpURI)) })
    ).ok(),
  ).toBe(true);

  await s.goto(`${BASE_URL}/admin/reports?report=affiliates&${APRIL}&affiliate=${affiliateId}`);
  await expect(s.getByText(/Data as of/)).toBeVisible();
  await expect(s.getByRole('cell', { name: new RegExp(partner.affiliate.referralCode) })).toBeVisible();
  await s.getByRole('button', { name: 'Show the rows behind Clicks 2' }).click();
  const sheet = s.getByRole('dialog');
  await expect(sheet.getByText(/^Clicks: /)).toBeVisible();
  await expect(sheet.getByRole('cell', { name: 'e2e-banner' })).toHaveCount(2);
  await sheet.getByRole('button', { name: 'Close' }).click();

  // Group by day instead: one row per day with clicks
  await s.goto(`${BASE_URL}/admin/reports?groupBy=day&${APRIL}&affiliate=${affiliateId}`);
  await expect(s.getByRole('cell', { name: '2026-04-10' })).toBeVisible();
  await expect(s.getByRole('cell', { name: '2026-04-12' })).toBeVisible();

  // The partner
  const partnerContext = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const p = await partnerContext.newPage();
  expect(
    (await post(p, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })).ok(),
  ).toBe(true);
  await p.goto(`${BASE_URL}/affiliate/reports?report=subids&${APRIL}`);
  await expect(p.getByText(/Data as of/)).toBeVisible();
  await expect(p.getByRole('cell', { name: 'e2e-banner' })).toBeVisible();
  const reports = p.locator('fieldset').first();
  await expect(reports.getByRole('button', { name: 'Sub-IDs' })).toHaveAttribute('aria-pressed', 'true');
  await expect(reports.getByRole('button', { name: 'Partner performance' })).toHaveCount(0);
  // Since step 2.13 partners also have their own lists (clicks, traders and the rest)
  await expect(reports.getByRole('button', { name: 'Clicks' })).toHaveCount(1);

  await staffContext.close();
  await partnerContext.close();
});
