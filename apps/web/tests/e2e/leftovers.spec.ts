/**
 * P2 step 2.1 end to end: the partner's Traders page (replacing hand-submitted Referrals), Program
 * Settings without Refferq's money fields, no Programs screen, and adding a partner by invitation.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { BASE_URL, testIp, uniqueEmail } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const source = `e2eleft_${run}`;
let affiliateId = '';

test.afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { affiliateId } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
});

const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

test('a partner sees their traders; the old Referrals address leads there', async ({ page }) => {
  const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-left' });
  if (!partner.affiliate) throw new Error('no affiliate');
  affiliateId = partner.affiliate.id;
  const at = new Date(Date.now() - 2 * 86_400_000);
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `MT-${run}`, country: 'DE' };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${run}`,
      occurredAt: at,
      trader,
      attribution: { referralCode: partner.affiliate.referralCode },
      raw: {},
    },
    ctx,
  );
  await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `ord-${run}`,
      occurredAt: at,
      trader,
      amountCents: 25_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: new Date(at.getTime() + 3_600_000) },
  );

  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })).ok(),
  ).toBe(true);

  await page.goto(`${BASE_URL}/affiliate/referrals`);
  await expect(page).toHaveURL(/\/affiliate\/traders$/);
  await expect(page.getByRole('heading', { name: 'Traders', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Referrals' })).toHaveCount(0);

  const row = page.getByRole('row').filter({ hasText: `MT-${run}` });
  await expect(row).toContainText('$250.00');
  await expect(row).toContainText('DE');
  await expect(row.getByRole('cell').nth(2)).toHaveText('1');

  await page.getByRole('button', { name: 'Buyers only' }).click();
  await expect(row).toBeVisible();
  await page.getByLabel('Trader ID').fill('no-such-trader');
  await expect(page.getByText('No traders match.')).toBeVisible();
});

test('staff edit Program Settings and add a partner by invitation', async ({ page }) => {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-left' });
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

  // No Programs screen any more
  await page.goto(`${BASE_URL}/admin/program-settings`);
  await expect(page.getByRole('heading', { name: 'Program Settings' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Programs', exact: true })).toHaveCount(0);
  await expect(page.getByText(/minimum payout/i)).toHaveCount(0);

  const company = page.getByLabel('Company name');
  const before = await company.inputValue();
  await company.fill(`Funded Beyond Ltd ${run}`);
  await page.getByRole('button', { name: 'Save changes' }).first().click();
  await expect(page.getByText('Settings saved').last()).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Company name')).toHaveValue(`Funded Beyond Ltd ${run}`);
  await page.getByLabel('Company name').fill(before);
  await page.getByRole('button', { name: 'Save changes' }).first().click();
  await expect(page.getByText('Settings saved').last()).toBeVisible();

  // Adding a partner sends an invitation; no password is shown
  await page.goto(`${BASE_URL}/admin/partners`);
  await page
    .getByRole('button', { name: /Add partner/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  const email = uniqueEmail('e2e-invited');
  await dialog.getByLabel('Name').fill('Invited Partner');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByRole('button', { name: 'Add partner' }).click();
  await expect(dialog.getByRole('status')).toContainText(
    `An invitation to choose a password was sent to ${email}`,
  );
  await expect(dialog).not.toContainText(/temporary password/i);
  const made = await prisma.user.findUniqueOrThrow({ where: { email } });
  trackUser(made.id);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
});
