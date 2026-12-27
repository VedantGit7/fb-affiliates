/**
 * Payouts straight from the system in the browser at 800px (SPEC FIN-8, FIN-9; step 3.5): staff
 * add PayPal on the payout simulator, test it, switch it on and choose it for the PayPal method;
 * then send an approved payment from the To send tab and see PayPal pay it. Staff approve an ID
 * document with the name on it (the verified name); the partner sees that name on their payouts
 * page, an account in another name is flagged and a new one in another name is refused.
 * Set WALK_DIR to keep a screenshot of each screen. Run with the worker stopped.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { matureCommissions } from '@fb/engine';
import { ingestEvent } from '@fb/ingest';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const source = `payoute2e_${run}`;
const SIM = process.env.PAYOUT_SIMULATOR_URL || 'http://127.0.0.1:4010/payouts';
const providerName = `PayPal walk ${run}`;
let paypalBefore: string | null = null;

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (process.env.WALK_DIR) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
  }
}

const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });

async function newPage(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  return context.newPage();
}

/** A matured 90.00 commission for the partner */
async function earn(affiliate: { id: string; referralCode: string }) {
  const at = new Date(Date.now() - 30 * 86_400_000);
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${affiliate.id}` };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${affiliate.id}`,
      occurredAt: at,
      trader,
      attribution: { referralCode: affiliate.referralCode },
      raw: {},
    },
    ctx,
  );
  await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `ord-${affiliate.id}`,
      occurredAt: at,
      trader,
      amountCents: 60_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: new Date(at.getTime() + 3_600_000) },
  );
  await matureCommissions(prisma);
}

test.beforeAll(async () => {
  paypalBefore = (
    await prisma.payoutMethodSetting.findUniqueOrThrow({
      where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'paypal' } },
    })
  ).providerId;
  await fetch(`${SIM}/_sim/reset`, { method: 'POST' });
});

test.afterAll(async () => {
  await prisma.payoutMethodSetting.update({
    where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: 'paypal' } },
    data: { providerId: paypalBefore },
  });
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliate: { user: { email: { contains: 'e2e-payout' } } } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
  const accounts = await prisma.payoutProviderAccount.findMany({ where: { name: providerName } });
  await prisma.payoutTransfer.deleteMany({ where: { providerId: { in: accounts.map((a) => a.id) } } });
  await prisma.payoutProviderAccount.deleteMany({ where: { name: providerName } });
});

test('staff pay through PayPal on the simulator; the payee lock holds the partner to their name', async ({
  browser,
}) => {
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-payouts' });
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-payoutp' });
  const q = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-payoutq' });
  if (!p.affiliate || !q.affiliate) throw new Error('no affiliate');

  // Staff sign in (2FA) and add PayPal on the simulator from the Settings tab
  const page = await newPage(browser);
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
  await page.goto(`${BASE_URL}/admin/payouts`);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.getByText('Payout providers')).toBeVisible();
  await page.getByRole('button', { name: 'Add provider' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Address')).toHaveValue(`${SIM}/paypal`);
  await dialog.getByLabel('Name').fill(providerName);
  await dialog.getByLabel('Client ID').fill('sim-paypal-client');
  await dialog.getByLabel('Secret').fill('sim-paypal-secret');
  await shot(page, 'staff-provider-dialog');
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText('Added. Test it, then switch it on.')).toBeVisible();
  const row = page.getByTestId('provider-accounts').locator('li').filter({ hasText: providerName });
  await row.getByRole('button', { name: 'Test' }).click();
  await expect(page.getByText('Signed in to PayPal')).toBeVisible();
  await expect(row).toContainText('Tested');
  await row.getByRole('switch', { name: `${providerName} on` }).click();
  await expect(page.getByText(`${providerName} is on`)).toBeVisible();
  // PayPal is paid through it
  await page.getByRole('combobox', { name: 'PayPal: paid through' }).click();
  await page.getByRole('option', { name: providerName }).click();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Payment settings saved').last()).toBeVisible();
  await expect(row).toContainText('Pays PayPal');
  await shot(page, 'staff-providers');

  // The partner's PayPal account, a commission and an approved payment
  const pp = await newPage(browser);
  expect((await post(pp, '/api/auth/sign-in/email', { email: p.email, password: p.password })).ok()).toBe(
    true,
  );
  expect(
    (
      await post(pp, '/api/affiliate/payout-accounts', {
        methodKey: 'paypal',
        details: { email: `e2e.${run}@example.test` },
      })
    ).status(),
  ).toBe(201);
  await earn(p.affiliate);
  expect(
    (
      await post(page, '/api/admin/payment-cycles', { kind: 'adhoc', affiliates: [p.affiliate.referralCode] })
    ).status(),
  ).toBe(201);
  const payment = await prisma.payment.findFirstOrThrow({ where: { affiliateId: p.affiliate.id } });
  expect(
    (await (await post(page, `/api/admin/payments/${payment.id}`, { action: 'approve' })).json()).status,
  ).toBe('APPROVED');

  // To send: PayPal takes it, then pays it
  await page.goto(`${BASE_URL}/admin/payouts?tab=send`);
  await expect(page.getByText('Methods paid through PayPal are sent from here')).toBeVisible();
  const line = page.getByRole('row').filter({ hasText: p.affiliate.referralCode });
  // Sending asks first: who, which account, which provider, how much; Cancel sends nothing
  await line.getByRole('button', { name: /Send with PayPal/ }).click();
  const ask = page.getByRole('dialog', { name: 'Send this transfer?' });
  await expect(
    ask.getByText('It goes to a test account of the provider: no real money moves.'),
  ).toBeVisible();
  await expect(ask.getByText(p.affiliate.referralCode)).toBeVisible();
  await shot(page, 'staff-transfer-confirm');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('APPROVED');
  await line.getByRole('button', { name: /Send with PayPal/ }).click();
  await page
    .getByRole('dialog', { name: 'Send this transfer?' })
    .getByRole('button', { name: 'Send it' })
    .click();
  await expect(page.getByText('1 transfer waiting for the provider.')).toBeVisible();
  await expect(line.getByTestId('transfer-state')).toHaveText(
    'Sent through PayPal, waiting for it (PENDING)',
  );
  await expect(line.getByRole('button', { name: 'Mark paid' })).toHaveCount(0);
  await shot(page, 'staff-transfer-waiting');
  await line.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText('1 transfer paid.')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: p.affiliate.referralCode })).toHaveCount(0);
  const paid = await prisma.payment.findUniqueOrThrow({
    where: { id: payment.id },
    include: { parts: true },
  });
  expect(paid.status).toBe('PAID');
  expect(paid.parts[0]?.reference).toMatch(/^PPTX/);
  await shot(page, 'staff-transfer-paid');

  // Payee lock: the second partner's Wise account is in another name than their ID
  const qp = await newPage(browser);
  expect((await post(qp, '/api/auth/sign-in/email', { email: q.email, password: q.password })).ok()).toBe(
    true,
  );
  expect(
    (
      await post(qp, '/api/affiliate/payout-accounts', {
        methodKey: 'wise',
        details: { accountHolder: 'Peter Pan', email: `e2eq.${run}@example.test` },
      })
    ).status(),
  ).toBe(201);
  const doc = await prisma.complianceDocument.create({
    data: {
      affiliateId: q.affiliate.id,
      type: 'ID_DOCUMENT',
      fileName: 'passport.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1000,
      sha256: 'a'.repeat(64),
      storageKey: `e2e/${run}/passport.pdf`,
    },
  });
  await page.goto(`${BASE_URL}/admin/compliance?affiliateId=${q.affiliate.id}`);
  const card = page.locator('li, [data-testid]').filter({ hasText: 'passport.pdf' }).first();
  await card.getByRole('button', { name: 'Approve' }).click();
  const approve = page.getByRole('dialog');
  await expect(approve.getByLabel('Name on the document')).toHaveValue('Test AFFILIATE');
  await approve.getByLabel('Name on the document').fill('Maria Lopez');
  await shot(page, 'staff-approve-id-name');
  await approve.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved. The partner was told.')).toBeVisible();
  expect(await prisma.affiliate.findUniqueOrThrow({ where: { id: q.affiliate.id } })).toMatchObject({
    verifiedName: 'Maria Lopez',
    verifiedNameSource: 'staff',
  });
  expect((await prisma.complianceDocument.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe(
    'APPROVED',
  );

  // The partner's Compliance tab shows the name and the account that does not match
  await page.goto(`${BASE_URL}/admin/partners/${q.affiliate.id}?tab=compliance`);
  const payee = page.getByTestId('payee-card');
  await expect(payee.getByLabel('Name')).toHaveValue('Maria Lopez');
  await expect(payee.getByTestId('payee-accounts')).toContainText('Not in this name');
  await shot(page, 'staff-payee-card');

  // The partner sees their verified name; a new account in another name is refused
  await qp.goto(`${BASE_URL}/affiliate/payouts`);
  await expect(qp.getByText('Your verified name is')).toBeVisible();
  await expect(qp.getByText('Not in your verified name: payments to it are held')).toBeVisible();
  await shot(qp, 'partner-payee-flag');
  await qp.getByRole('button', { name: 'Add method' }).click();
  const add = qp.getByRole('dialog');
  await add.getByRole('combobox').first().click();
  await qp.getByRole('option', { name: /^Wise/ }).click();
  await expect(add.getByLabel('Account holder name')).toHaveValue('Maria Lopez');
  await expect(add.getByText('Must be your verified name: Maria Lopez')).toBeVisible();
  await add.getByLabel('Account holder name').fill('Peter Pan');
  await add.getByLabel('Wise email').fill(`e2eq2.${run}@example.test`);
  await add.getByRole('button', { name: 'Save method' }).click();
  await expect(add.getByText('Use the name on your verified ID: Maria Lopez')).toBeVisible();
  await shot(qp, 'partner-payee-refused');
});
