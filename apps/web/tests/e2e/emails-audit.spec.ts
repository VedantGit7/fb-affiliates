/**
 * Step 1.10 end to end (SPEC COMM-1, SEC-4, SEC-5): a super admin previews a system email, finds
 * the partner's approval email in the email log, and sees the approval in the audit log. No page
 * may break the Content Security Policy.
 */
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

test.afterAll(cleanup);

const post = (page: Page, path: string, data: unknown, method = 'POST') =>
  page.request.fetch(`${BASE_URL}${path}`, { method, data, headers: { origin: BASE_URL } });

test('a super admin checks system emails and the audit log', async ({ browser }) => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const s = await ctx.newPage();
  const cspErrors: string[] = [];
  s.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|Content-Security-Policy/i.test(m.text()))
      cspErrors.push(m.text());
  });

  const staff = await createTestUser({ role: 'ADMIN', prefix: 'e2e-sec' });
  expect(
    (await post(s, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const enable = await (await post(s, '/api/auth/two-factor/enable', { password: staff.password })).json();
  expect(
    (
      await post(s, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(enable.totpURI)) })
    ).ok(),
  ).toBe(true);

  // A partner is approved: the approval email and the audit entry follow
  const partner = await createTestUser({ role: 'AFFILIATE', status: 'PENDING', prefix: 'e2e-sec' });
  const id = partner.affiliate?.id as string;
  expect((await post(s, `/api/admin/affiliates/${id}`, { status: 'ACTIVE' }, 'PATCH')).ok()).toBe(true);

  await s.goto(`${BASE_URL}/admin/emails`);
  await expect(s.getByRole('heading', { name: 'Emails', level: 1 })).toBeVisible();
  await s.getByLabel('Search by recipient').fill(partner.email);
  // The search narrows the list to this partner a moment after typing
  const approval = s.getByRole('row', { name: /Application approved/ }).filter({ hasText: partner.email });
  await expect(approval).toHaveCount(1);
  await expect(approval).toBeVisible();
  await expect(s.getByText('Sent', { exact: true }).first()).toBeVisible();

  await s.getByRole('tab', { name: /System emails/ }).click();
  const row = s.getByRole('listitem').filter({ hasText: 'Payment on hold' });
  await row.getByRole('button', { name: 'Preview' }).click();
  const frame = s.frameLocator('iframe[title="Preview: Payment on hold"]');
  await expect(frame.getByRole('heading', { name: /on hold/i })).toBeVisible();
  await s.keyboard.press('Escape');

  await s.goto(`${BASE_URL}/admin/audit?objectId=${id}`);
  await expect(s.getByRole('heading', { name: 'Audit log' })).toBeVisible();
  await expect(s.getByText('PARTNER_STATUS_CHANGED').first()).toBeVisible();

  expect(cspErrors).toEqual([]);
  await ctx.close();
});
