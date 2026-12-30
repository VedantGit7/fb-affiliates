/**
 * Payouts end to end (SPEC FIN-2..5, FIN-4b): a partner saves a USDT wallet in the portal; staff run
 * an ad hoc cycle, approve the payment and mark it paid; the partner sees it paid.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { matureCommissions } from '@fb/engine';
import { ingestEvent } from '@fb/ingest';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const source = `e2epay_${run}`;
let affiliateId = '';

test.afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
});

const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

test('a partner adds a wallet, staff approve and pay, the partner sees it paid', async ({
  page,
  browser,
}) => {
  // The partner, with a commission out of its hold period (15% of 400.00)
  const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-pay' });
  if (!partner.affiliate) throw new Error('no affiliate');
  affiliateId = partner.affiliate.id;
  const at = new Date(Date.now() - 30 * 86_400_000);
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${run}` };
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
      amountCents: 40_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: new Date(at.getTime() + 3_600_000) },
  );
  await matureCommissions(prisma);

  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })).ok(),
  ).toBe(true);
  await page.goto(`${BASE_URL}/affiliate/payouts`);
  await expect(page.getByRole('heading', { name: 'Payouts' })).toBeVisible();
  await page.getByRole('button', { name: 'Add method' }).click();
  const add = page.getByRole('dialog');
  await add.getByRole('combobox', { name: 'Payout method' }).click();
  await page.getByRole('option', { name: 'USDT (TRC-20)' }).click();
  await add.getByLabel('Wallet address').fill('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
  await add.getByRole('button', { name: 'Save method' }).click();
  await expect(add).toBeHidden();
  await expect(page.getByText('USDT (TRC-20) · TR…Lj6t')).toBeVisible();
  await expect(page.getByText('Default', { exact: true })).toBeVisible();

  // Staff, in their own browser session
  const staffContext = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const staffPage = await staffContext.newPage();
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'finance', prefix: 'e2e-pay' });
  expect(
    (await post(staffPage, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const enable = await (
    await post(staffPage, '/api/auth/two-factor/enable', { password: staff.password })
  ).json();
  expect(
    (
      await post(staffPage, '/api/auth/two-factor/verify-totp', {
        code: totp(secretFromOtpauthUri(enable.totpURI)),
      })
    ).ok(),
  ).toBe(true);

  await staffPage.goto(`${BASE_URL}/admin/payouts`);
  await expect(staffPage.getByRole('heading', { name: 'Payouts' })).toBeVisible();
  await staffPage.getByRole('button', { name: 'Ad hoc cycle' }).click();
  const cycle = staffPage.getByRole('dialog');
  await cycle.getByLabel('Referral codes').fill(partner.affiliate.referralCode);
  await cycle.getByRole('button', { name: 'Run cycle' }).click();
  await expect(cycle).toBeHidden();

  const row = staffPage.getByRole('row').filter({ hasText: partner.affiliate.referralCode });
  await expect(row).toContainText('$60.00');
  await expect(row).toContainText('In approval');
  await row.getByRole('button', { name: 'Approve' }).click();
  await staffPage.getByRole('dialog').getByTestId('confirm-approve').click();
  await expect(row).toContainText('Approved');

  await staffPage.getByRole('tab', { name: /To send/ }).click();
  const sendRow = staffPage.getByRole('row').filter({ hasText: partner.affiliate.referralCode });
  await sendRow.getByRole('button', { name: 'Mark paid' }).click();
  const paid = staffPage.getByRole('dialog');
  await paid.getByLabel('Reference (optional)').fill(`HASH-${run}`);
  await paid.getByRole('button', { name: 'Mark paid' }).click();
  await expect(paid).toBeHidden();
  await expect(sendRow).toHaveCount(0);
  await staffContext.close();

  // The partner sees the payment
  await page.reload();
  // The payments table (the statement below also shows the reference)
  const payment = page
    .getByRole('row')
    .filter({ hasText: `HASH-${run}` })
    .filter({ hasText: 'USDT' });
  await expect(payment).toContainText('Paid');
  // Sent in the wallet's currency (P2 step 2.7); the statement keeps dollars
  await expect(payment).toContainText('60.00 USDT');
  await expect(
    page.getByRole('row').filter({ hasText: 'Payment' }).filter({ hasText: '-$60.00' }),
  ).toBeVisible();
});
