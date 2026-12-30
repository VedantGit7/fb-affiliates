/**
 * Finance depth end to end (P2 step 2.7), in the browser: a partner adds a euro bank account,
 * confirms it from the email link, splits payments 60/40 and requests a payment; Risk signs it
 * off; finance enters the euro rate, approves, and marks each transfer paid; both sides see the
 * self-billing invoice. The brand's settings and any rate replaced are put back afterwards.
 */
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
let affiliateId = '';
let brandBefore: Prisma.BrandGetPayload<{
  select: { approvalSettings: true; paymentRequests: true; splitPayments: true };
}>;
let eurBefore: { usdPerUnit: Prisma.Decimal; source: string } | null = null;

test.beforeAll(async () => {
  brandBefore = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { approvalSettings: true, paymentRequests: true, splitPayments: true },
  });
  eurBefore = await prisma.fxRate.findUnique({
    where: { currency_rateDate: { currency: 'EUR', rateDate: today } },
    select: { usdPerUnit: true, source: true },
  });
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: {
      paymentRequests: true,
      splitPayments: true,
      approvalSettings: {
        risk: { enabled: true, riskLevels: [] },
        marketing: { enabled: false, riskLevels: [] },
        separateStaff: true,
      },
    },
  });
});

test.afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: {
      approvalSettings: brandBefore.approvalSettings ?? {},
      paymentRequests: brandBefore.paymentRequests,
      splitPayments: brandBefore.splitPayments,
    },
  });
  if (eurBefore)
    await prisma.fxRate.update({
      where: { currency_rateDate: { currency: 'EUR', rateDate: today } },
      data: { usdPerUnit: eurBefore.usdPerUnit, source: eurBefore.source, createdById: null },
    });
  else await prisma.fxRate.deleteMany({ where: { currency: 'EUR', rateDate: today } });
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId } }),
  ]);
  await cleanup();
});

const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

/** A staff member of `role`, signed in with 2FA in a browser session of their own. */
async function staffPage(browser: Browser, role: string) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const page = await context.newPage();
  const staff = await createTestUser({ role: 'ADMIN', staffRole: role, prefix: `e2e-fin-${role}` });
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
  return { page, context };
}

test('a split, requested payment goes through Risk and finance in two currencies and is invoiced', async ({
  page,
  browser,
}) => {
  const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-fin' });
  if (!partner.affiliate) throw new Error('no affiliate');
  affiliateId = partner.affiliate.id;
  const code = partner.affiliate.referralCode;

  // ── The partner: a USDT wallet, then a euro bank account confirmed from the email
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })).ok(),
  ).toBe(true);
  await page.goto(`${BASE_URL}/affiliate/payouts`);
  await page.getByRole('button', { name: 'Add method' }).click();
  let add = page.getByRole('dialog');
  await add.getByRole('combobox', { name: 'Payout method' }).click();
  await page.getByRole('option', { name: 'USDT (TRC-20)' }).click();
  await expect(add.getByText('Paid in Tether (USDT).')).toBeVisible();
  await add.getByLabel('Wallet address').fill('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
  await add.getByRole('button', { name: 'Save method' }).click();
  await expect(add).toBeHidden();

  const since = new Date(Date.now() - 1000);
  await page.getByRole('button', { name: 'Add method' }).click();
  add = page.getByRole('dialog');
  await add.getByRole('combobox', { name: 'Payout method' }).click();
  await page.getByRole('option', { name: 'Bank transfer (SEPA)' }).click();
  await expect(add.getByText('Paid in Euro (EUR).')).toBeVisible();
  await add.getByLabel('Account holder name').fill('E2E Partner');
  await add.getByLabel('IBAN').fill('DE89370400440532013000');
  await add.getByRole('button', { name: 'Save method' }).click();
  await expect(add).toBeHidden();
  await expect(page.getByText('Confirm from your email')).toBeVisible();

  const link = await linkFromEmail(await waitForEmail(partner.email, since), '/affiliate/payouts?confirm=');
  await page.goto(link);
  await expect(page.getByText(/is confirmed/)).toBeVisible();
  await expect(page.getByText('Confirm from your email')).toHaveCount(0);
  await expect(page).not.toHaveURL(/confirm=/);
  // Held for its first days, as before; cleared so the split can be paid now
  await prisma.affiliatePayoutAccount.updateMany({ where: { affiliateId }, data: { holdUntil: null } });

  await page.getByRole('button', { name: 'Split payments' }).click();
  const split = page.getByRole('dialog');
  const percents = split.getByRole('spinbutton');
  await percents.nth(0).fill('60');
  await percents.nth(1).fill('30');
  await expect(split.getByText('Total 90% (must be 100%)')).toBeVisible();
  await expect(split.getByRole('button', { name: 'Save split' })).toBeDisabled();
  await percents.nth(1).fill('40');
  await split.getByRole('button', { name: 'Save split' }).click();
  await expect(split).toBeHidden();
  await expect(page.getByText('60% of each payment')).toBeVisible();
  await expect(page.getByText('40% of each payment')).toBeVisible();

  // $500 ready: the partner asks to be paid
  await prisma.commission.create({
    data: {
      brandId: DEFAULT_BRAND_ID,
      affiliateId,
      amountCents: 50_000,
      rate: 0,
      status: 'READY',
      maturesAt: new Date(Date.now() - 86_400_000),
    },
  });
  await page.reload();
  await expect(page.getByText('$500.00 is ready to be paid.')).toBeVisible();
  await page.getByRole('button', { name: 'Request payment' }).click();
  await expect(page.getByText(/You have a payment in progress/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Request payment' })).toBeDisabled();

  // ── Risk signs it off
  const risk = await staffPage(browser, 'risk');
  await risk.page.goto(`${BASE_URL}/admin/payouts`);
  await risk.page
    .getByRole('row')
    .filter({ hasText: `req-${code}` })
    .first() // the cycle, above its payments
    .click();
  let row = risk.page.getByRole('row').filter({ hasText: 'Requested by partner' }).filter({ hasText: code });
  await expect(row).toContainText('Waits for Risk');
  // Unless the ECB's euro rate is in (where the worker fetches it), approval would wait for one
  const eurKnown = await prisma.fxRate.count({
    where: { currency: 'EUR', rateDate: { gte: new Date(today.getTime() - 7 * 86_400_000) } },
  });
  if (!eurKnown) await expect(row).toContainText('No exchange rate for EUR');
  await expect(row.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await row.getByRole('button', { name: 'Sign off (Risk)' }).click();
  await expect(row).toContainText('Signed off, ready for Finance');
  await risk.context.close();

  // ── Finance enters the euro rate, approves and sends both transfers
  const fin = await staffPage(browser, 'finance');
  await fin.page.goto(`${BASE_URL}/admin/payouts`);
  await fin.page.getByRole('tab', { name: 'Exchange rates' }).click();
  await fin.page.getByRole('combobox', { name: /Currency/ }).click();
  await fin.page.getByPlaceholder('Search currencies').fill('euro');
  await fin.page.getByRole('option', { name: /^Euro EUR/ }).click();
  await fin.page.getByLabel('1 USD buys').fill('0.8');
  await fin.page.getByRole('button', { name: 'Save rate' }).click();
  await expect(fin.page.getByText('Rate saved for EUR')).toBeVisible();
  await expect(fin.page.getByRole('row').filter({ hasText: 'EUR' }).first()).toContainText(
    'Entered by finance',
  );

  await fin.page.getByRole('tab', { name: 'Approval' }).click();
  await fin.page
    .getByRole('row')
    .filter({ hasText: `req-${code}` })
    .first() // the cycle, above its payments
    .click();
  row = fin.page.getByRole('row').filter({ hasText: 'Requested by partner' }).filter({ hasText: code });
  await expect(row).toContainText('€160.00');
  await row.getByRole('button', { name: 'Approve' }).click();
  // Approving asks first (6.69), with the partner and the whole amount in the base currency
  // (300 USDT and €160 at 0.8)
  const ask = fin.page.getByRole('dialog');
  await expect(ask).toContainText('Approve this payment?');
  await expect(ask).toContainText(`(${code}): $500.00`);
  await ask.getByTestId('confirm-approve').click();
  await expect(row).toContainText('Approved');

  await fin.page.getByRole('tab', { name: /To send/ }).click();
  const send = fin.page.getByRole('row').filter({ hasText: code });
  await expect(send).toContainText('300.00 USDT');
  await expect(send).toContainText('€160.00');
  for (const ref of ['0xe2e', 'SEPA-E2E']) {
    await send.getByRole('button', { name: 'Paid', exact: true }).first().click();
    const dialog = fin.page.getByRole('dialog');
    await dialog.getByLabel('Reference (optional)').fill(ref);
    await dialog.getByRole('button', { name: 'Mark paid' }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(send).toHaveCount(0);

  await fin.page.goto(`${BASE_URL}/admin/invoices`);
  const invoice = fin.page.getByRole('row').filter({ hasText: code });
  await expect(invoice).toContainText('$500.00');
  await expect(invoice).toContainText('Issued');
  const href = await invoice.getByRole('link', { name: /Download SB-/ }).getAttribute('href');
  const pdf = await fin.page.request.get(`${BASE_URL}${href}`);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
  await fin.context.close();

  // ── The partner sees both transfers and the invoice
  await page.reload();
  const payment = page.getByRole('row').filter({ hasText: 'Requested payment' });
  await expect(payment).toContainText('300.00 USDT');
  await expect(payment).toContainText('€160.00');
  await expect(payment).toContainText('SEPA-E2E');
  await expect(payment.getByRole('link', { name: /Invoice SB-/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'PDF' })).toBeVisible();
});
