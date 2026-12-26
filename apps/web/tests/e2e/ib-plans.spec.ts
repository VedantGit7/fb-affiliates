/**
 * P3 step 2 in the browser at 800px (SPEC IB-1..7): staff make an instrument group and an IB
 * plan with two records and master rates, add a version, assign it to a partner, simulate trades
 * per level and preview a settlement; the partner sees what they earn on trading, and staff read
 * the trading report. Set WALK_DIR to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const planName = `E2E IB ${run}`;
const groupName = `E2E Majors ${run}`;
const platform = `e2e_ib_${run}`;
let partner: Awaited<ReturnType<typeof createTestUser>> & { affiliate: { id: string; referralCode: string } };

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  // Nor does a table inside it (a scrolled-off column is easy to miss at 800px)
  const inner = await page.evaluate(() =>
    [...document.querySelectorAll('.overflow-x-auto')].some((e) => e.scrollWidth > e.clientWidth + 1),
  );
  expect(inner, `${name} has a table that scrolls sideways`).toBe(false);
  if (process.env.WALK_DIR) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
  }
}

const post = (page: Page, path: string, data: unknown, method = 'POST') =>
  page.request.fetch(`${BASE_URL}${path}`, { method, data, headers: { origin: BASE_URL } });

async function staffPage(browser: Browser, staffRole: string) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const page = await context.newPage();
  const staff = await createTestUser({ role: 'ADMIN', staffRole, prefix: `e2e-ib-${staffRole}` });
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
  return page;
}

test.beforeAll(async () => {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-ibp' });
  if (!p.affiliate) throw new Error('no affiliate');
  partner = p as typeof partner;
  // Two days of a referred trader's closed trades
  const trader = await prisma.trader.create({
    data: {
      brandId: DEFAULT_BRAND_ID,
      platform,
      externalId: `tr-${run}`,
      country: 'DE',
      affiliateId: p.affiliate.id,
    },
  });
  const account = await prisma.tradingAccount.create({
    data: {
      brandId: DEFAULT_BRAND_ID,
      platform,
      externalId: `acc-${run}`,
      traderId: trader.id,
      stage: 'FUNDED',
    },
  });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const rows = [
    { symbol: 'EURUSD', lots: 150, fee: 525 },
    { symbol: 'EURUSD', lots: 100, fee: 350 },
    { symbol: 'XAUUSD', lots: 50, fee: 175 },
  ];
  await prisma.trade.createMany({
    data: rows.map((r, i) => ({
      brandId: DEFAULT_BRAND_ID,
      platform,
      externalId: `t-${run}-${i}`,
      tradingAccountId: account.id,
      traderId: trader.id,
      symbol: r.symbol,
      side: 'BUY' as const,
      lotsHundredths: r.lots,
      currency: 'USD',
      notionalCents: BigInt(r.lots * 108_000),
      profitCents: BigInt(i === 2 ? -2_000 : 4_000),
      notionalBaseCents: BigInt(r.lots * 108_000),
      profitBaseCents: BigInt(i === 2 ? -2_000 : 4_000),
      feeCents: BigInt(r.fee),
      feeBaseCents: BigInt(r.fee),
      openedAt: new Date(`${yesterday}T09:00:00Z`),
      closedAt: new Date(`${yesterday}T1${i}:00:00Z`),
    })),
  });
});

test.afterAll(async () => {
  const plans = (await prisma.ibPlan.findMany({ where: { name: planName }, select: { id: true } })).map(
    (p) => p.id,
  );
  await prisma.commission.deleteMany({
    where: { OR: [{ ibPlanId: { in: plans } }, { affiliateId: partner?.affiliate.id }] },
  });
  await prisma.ibAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.ibPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.instrumentGroup.deleteMany({ where: { name: groupName } });
  await prisma.trade.deleteMany({ where: { platform } });
  await prisma.tradingAccount.deleteMany({ where: { platform } });
  await prisma.trader.deleteMany({ where: { platform } });
  await cleanup();
});

test('staff make an IB plan, a new version and an assignment, simulate trades and preview a settlement', async ({
  browser,
}) => {
  const page = await staffPage(browser, 'super_admin');

  // An instrument group for the fee record
  await page.goto(`${BASE_URL}/admin/ib-plans?tab=groups`);
  await page.getByLabel('Name').fill(groupName);
  await page.getByLabel('Symbols').fill('EURUSD, gbpusd');
  await page.getByRole('button', { name: 'Add group' }).click();
  await expect(page.getByRole('cell', { name: 'EURUSD, GBPUSD' })).toBeVisible();
  await shot(page, 'staff-ib-groups');

  // The plan: $8 a lot (masters $2, $0.50) + half the trading fees on majors
  await page.getByRole('tab', { name: 'Plans' }).click();
  await page.getByRole('button', { name: 'New IB plan' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(planName);
  // In force from a week ago, so yesterday's trades are paid by version 1
  await dialog
    .getByLabel('In force from')
    .fill(new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10));
  const first = dialog.getByRole('group', { name: 'Record 1' });
  await first.getByLabel("Partner's rate").fill('8');
  await first.getByLabel("Masters' rates, level 1, 2, …").fill('2, 0.50');
  await dialog.getByRole('button', { name: 'Add a record' }).click();
  const second = dialog.getByRole('group', { name: 'Record 2' });
  await second.getByRole('combobox', { name: 'Pays on' }).click();
  await page.getByRole('option', { name: 'Trading fees' }).click();
  await second.getByRole('combobox', { name: 'How' }).click();
  await page.getByRole('option', { name: 'Percentage' }).click();
  await second.getByLabel("Partner's rate").fill('50');
  await second.getByText('Conditions').click();
  await second.getByLabel(groupName).check();
  await shot(page, 'staff-ib-new-plan');
  await dialog.getByRole('button', { name: 'Create plan' }).click();
  await expect(page.getByText('Earn $8.00 per lot + 50% of trading fees')).toBeVisible();
  await shot(page, 'staff-ib-plans');

  // Version 2 from today: $10 a lot
  const card = page.getByRole('region', { name: planName });
  await card.getByRole('button', { name: 'New version' }).click();
  const v2 = page.getByRole('dialog');
  await v2.getByRole('group', { name: 'Record 1' }).getByLabel("Partner's rate").fill('10');
  await v2.getByLabel('Note').fill('Higher lot rate');
  await v2.getByRole('button', { name: 'Save version' }).click();
  await expect(card.getByText('Earn $10.00 per lot')).toBeVisible();
  await card.getByRole('button', { name: /Versions \(2\)/ }).click();
  await expect(card.getByText('Higher lot rate')).toBeVisible();
  await shot(page, 'staff-ib-versions');

  // Assign it to the partner from yesterday
  await page.getByRole('tab', { name: 'Assignments' }).click();
  await page.getByRole('combobox', { name: 'IB plan' }).click();
  await page.getByRole('option', { name: planName }).click();
  await page.getByLabel('Referral code').fill(partner.affiliate.referralCode);
  await page.getByLabel('From').fill(new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10));
  await page.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(page.getByRole('cell', { name: planName })).toBeVisible();
  await shot(page, 'staff-ib-assignments');

  // The simulator: one 2-lot EURUSD trade with a $7 fee
  await page.getByRole('tab', { name: 'Simulator' }).click();
  await page.getByRole('combobox', { name: 'IB plan' }).click();
  await page.getByRole('option', { name: planName }).click();
  await page.getByLabel('Partner (referral code)').fill(partner.affiliate.referralCode);
  const trade = page.getByRole('group', { name: 'Trade 1' });
  await trade.getByLabel('Lots').fill('2');
  await trade.getByLabel('Fee (USD)').fill('7');
  await page.getByRole('button', { name: 'Simulate' }).click();
  // 2 × $10 + 50% of $7
  await expect(page.getByRole('cell', { name: '$23.50' })).toBeVisible();
  await shot(page, 'staff-ib-simulator');

  // Settle: version 2 starts today, so yesterday's trades are paid by version 1
  await page.getByRole('tab', { name: 'Settle & recalculate' }).click();
  await page.getByLabel('IB plan').click();
  await page.getByRole('option', { name: planName }).click();
  await page.getByRole('button', { name: 'Preview' }).click();
  // 3 lots × $8 + 50% of (525 + 350)¢ = 2400 + 437.5 → $28.38
  await expect(page.getByRole('cell', { name: '$28.38' }).first()).toBeVisible();
  await shot(page, 'staff-ib-settle-preview');
  await page.getByRole('button', { name: 'Settle', exact: true }).click();
  await expect(page.getByText(/Changed: 1 commission/)).toBeVisible();
});

test('the partner sees their IB plan, and staff read the trading report', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const p = await context.newPage();
  expect(
    (await post(p, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })).ok(),
  ).toBe(true);
  await p.goto(`${BASE_URL}/affiliate`);
  await expect(p.getByText(/On trading:/)).toBeVisible();
  await expect(p.getByText('Earn $10.00 per lot + 50% of trading fees', { exact: false })).toBeVisible();
  await shot(p, 'partner-dashboard-ib');

  const staff = await staffPage(browser, 'finance');
  await staff.goto(`${BASE_URL}/admin/trading`);
  await staff.getByLabel('Partner (code)').fill(partner.affiliate.referralCode);
  await staff.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(staff.getByRole('cell', { name: 'EURUSD' })).toBeVisible();
  await expect(staff.getByRole('cell', { name: 'XAUUSD' })).toBeVisible();
  await expect(staff.getByRole('columnheader', { name: 'Fees' })).toBeInViewport();
  await shot(staff, 'staff-trading-by-symbol');
  await staff.getByRole('combobox', { name: 'Group by' }).click();
  await staff.getByRole('option', { name: 'Trading account' }).click();
  await expect(staff.getByText(`acc-${run}`)).toBeVisible();
  await shot(staff, 'staff-trading-by-account');
});
