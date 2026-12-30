/**
 * P3 step 3 in the browser at 800px (SPEC MT-4, BEY-12, IB-6): staff set a sub's split with their
 * master, place partners in the binary tree, make a plan with a binary bonus and choose where new
 * subs go; the master opens the IB dashboard from their dashboard, switches days and measures, and
 * sees their clients, sub-IBs, network map and binary legs; the sub sees their split. Set WALK_DIR
 * to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';
import { pickPartner } from '../helpers/ui';

const run = randomBytes(3).toString('hex');
const planName = `E2E Binary ${run}`;
const platform = `e2e_net_${run}`;
type Partner = Awaited<ReturnType<typeof createTestUser>> & {
  affiliate: { id: string; referralCode: string };
};
let master: Partner;
let sub: Partner;
let other: Partner;
let wasPlacement = 'OFF';

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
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

async function newPage(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  return context.newPage();
}

async function staffPage(browser: Browser, staffRole: string) {
  const page = await newPage(browser);
  const staff = await createTestUser({ role: 'ADMIN', staffRole, prefix: `e2e-net-${staffRole}` });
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

async function partnerPage(browser: Browser, p: Partner) {
  const page = await newPage(browser);
  expect((await post(page, '/api/auth/sign-in/email', { email: p.email, password: p.password })).ok()).toBe(
    true,
  );
  return page;
}

async function makePartner(prefix: string) {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix });
  if (!p.affiliate) throw new Error('no affiliate');
  return p as Partner;
}

test.beforeAll(async () => {
  [master, sub, other] = await Promise.all([
    makePartner('e2e-net-m'),
    makePartner('e2e-net-s'),
    makePartner('e2e-net-o'),
  ]);
  wasPlacement = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).binaryPlacement;
  // The master's trader traded yesterday; the sub's trader too
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  for (const [i, who] of [master, sub].entries()) {
    const trader = await prisma.trader.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        platform,
        externalId: `tr-${run}-${i}`,
        country: 'DE',
        affiliateId: who.affiliate.id,
      },
    });
    const account = await prisma.tradingAccount.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        platform,
        externalId: `acc-${run}-${i}`,
        traderId: trader.id,
        stage: 'FUNDED',
      },
    });
    await prisma.trade.createMany({
      data: [150, 75].map((lots, j) => ({
        brandId: DEFAULT_BRAND_ID,
        platform,
        externalId: `t-${run}-${i}-${j}`,
        tradingAccountId: account.id,
        traderId: trader.id,
        symbol: 'EURUSD',
        side: 'BUY' as const,
        lotsHundredths: lots,
        currency: 'USD',
        notionalCents: BigInt(lots * 108_000),
        profitCents: BigInt(j ? -1_500 : 4_000),
        notionalBaseCents: BigInt(lots * 108_000),
        profitBaseCents: BigInt(j ? -1_500 : 4_000),
        openedAt: new Date(`${yesterday}T09:00:00Z`),
        closedAt: new Date(`${yesterday}T1${j}:00:00Z`),
      })),
    });
  }
});

test.afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { binaryPlacement: wasPlacement as never },
  });
  const plans = (
    await prisma.commissionPlan.findMany({ where: { name: planName }, select: { id: true } })
  ).map((p) => p.id);
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.trade.deleteMany({ where: { platform } });
  await prisma.tradingAccount.deleteMany({ where: { platform } });
  await prisma.trader.deleteMany({ where: { platform } });
  await cleanup();
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
});

test('staff set a split, place partners in the binary tree and make a binary plan', async ({ browser }) => {
  const page = await staffPage(browser, 'super_admin');
  // The sub joins the master's team
  const moved = await post(
    page,
    `/api/admin/affiliates/${sub.affiliate.id}/master`,
    { masterCode: master.affiliate.referralCode, reason: 'E2E team' },
    'PUT',
  );
  expect(moved.ok()).toBe(true);

  await page.goto(`${BASE_URL}/admin/partners/${sub.affiliate.id}`);
  await page.getByRole('tab', { name: 'Sub-affiliates' }).click();
  await expect(page.getByTestId('split-current')).toContainText('keeps all their commission');
  await page.getByLabel(/Share to .* \(%\)/).fill('20');
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Team deal');
  await page.getByRole('button', { name: 'Save split' }).click();
  await expect(page.getByTestId('split-current')).toContainText(`20% to`);
  await expect(page.getByRole('list', { name: 'Splits' })).toContainText('Team deal');

  // Binary: the sub on the master's left
  await expect(page.getByTestId('binary-placed')).toContainText('Not in the binary tree');
  await pickPartner(page, 'Under', master.affiliate.referralCode, master.affiliate.referralCode);
  await page.getByRole('button', { name: 'Place', exact: true }).click();
  await expect(page.getByTestId('binary-placed')).toContainText(`Left of ${master.affiliate.referralCode}`);
  await shot(page, 'staff-split-binary');

  // Another partner on the master's right, from their own profile
  await page.goto(`${BASE_URL}/admin/partners/${other.affiliate.id}`);
  await page.getByRole('tab', { name: 'Sub-affiliates' }).click();
  await pickPartner(page, 'Under', master.affiliate.referralCode, master.affiliate.referralCode);
  await page.getByRole('combobox', { name: 'Side' }).click();
  await page.getByRole('option', { name: 'Right' }).click();
  await page.getByRole('button', { name: 'Place', exact: true }).click();
  await expect(page.getByTestId('binary-placed')).toContainText(`Right of ${master.affiliate.referralCode}`);

  // The master's profile: both legs and the map
  await page.goto(`${BASE_URL}/admin/partners/${master.affiliate.id}`);
  await page.getByRole('tab', { name: 'Sub-affiliates' }).click();
  await expect(page.getByText('Left leg 1 · right leg 1')).toBeVisible();
  const map = page.getByTestId('binary-map');
  await expect(map).toContainText(sub.affiliate.referralCode);
  await expect(map).toContainText(other.affiliate.referralCode);
  await shot(page, 'staff-binary-master');

  // A plan with a binary bonus, assigned to the master
  await page.goto(`${BASE_URL}/admin/plans`);
  await page.getByRole('button', { name: 'New plan' }).click();
  await page.getByLabel('Name', { exact: true }).fill(planName);
  await page.getByLabel('RevShare %').fill('20');
  await page.getByLabel('Pay a binary bonus').check();
  await page.getByLabel('% of the weaker leg').fill('8');
  await page.getByLabel(/Most a period pays/).fill('500');
  await page.getByLabel(/Most a leg carries/).fill('10000');
  await shot(page, 'staff-plan-binary');
  await page.getByRole('button', { name: 'Create plan' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  const plan = await prisma.commissionPlan.findFirstOrThrow({ where: { name: planName } });
  expect(plan.binary).toMatchObject({
    basis: 'NET_REVENUE',
    percent: '8',
    period: 'MONTH',
    capCents: 50_000,
    carry: true,
    carryCapCents: 1_000_000,
  });
  await expect(page.getByRole('row', { name: new RegExp(planName) })).toContainText('binary 8%');
  await prisma.planAssignment.create({
    data: { planId: plan.id, affiliateId: master.affiliate.id, effectiveFrom: new Date('2026-01-01') },
  });

  // Where new subs go
  await page.goto(`${BASE_URL}/admin/partners?tab=queue`);
  await page.getByLabel('Binary tree for new subs').click();
  await page.getByRole('option', { name: 'Bottom of the smaller leg' }).click();
  await expect(page.getByText('Binary placement saved').last()).toBeVisible();
  await shot(page, 'staff-partner-settings-binary');
  expect((await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).binaryPlacement).toBe(
    'WEAKER',
  );
});

test('the master opens the IB dashboard; the sub sees their split', async ({ browser }) => {
  const p = await partnerPage(browser, master);
  await p.goto(`${BASE_URL}/affiliate`);
  const nav = p.getByRole('navigation', { name: 'Dashboards' });
  await expect(nav).toBeVisible();
  await nav.getByRole('link', { name: 'IB dashboard' }).click();
  await expect(p.getByRole('heading', { name: 'IB dashboard' })).toBeVisible();
  await expect(p.getByRole('region', { name: 'Totals' })).toContainText('Lots');
  await expect(p.getByRole('region', { name: 'Totals' })).toContainText('2.25');
  await expect(p.getByRole('table', { name: 'Clients' })).toContainText(`tr-${run}-0`);
  const subs = p.getByRole('table', { name: 'Sub-IBs' });
  await expect(subs).toContainText(sub.affiliate.referralCode);
  await expect(subs).toContainText('splits 20% with you');
  // The sub's own trader's trading
  await expect(subs.getByRole('row', { name: new RegExp(sub.affiliate.referralCode) })).toContainText('2.25');
  await expect(p.getByTestId('network-map')).toContainText(sub.affiliate.referralCode);
  await expect(p.getByTestId('binary-legs')).toContainText('1 partner');
  await expect(p.getByText(/8% of your weaker binary leg/)).toBeVisible();
  await shot(p, 'partner-ib-dashboard');

  await p.getByRole('button', { name: '7 days' }).click();
  await expect(p.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');
  await p.getByRole('button', { name: 'Lots', exact: true }).click();
  await expect(p.getByText('Lots by day')).toBeVisible();
  await shot(p, 'partner-ib-dashboard-7d-lots');
  await p
    .getByRole('navigation', { name: 'Dashboards' })
    .getByRole('link', { name: 'Dashboard', exact: true })
    .click();
  await expect(p.getByRole('heading', { name: /Welcome/ })).toBeVisible();

  const s = await partnerPage(browser, sub);
  await s.goto(`${BASE_URL}/affiliate/subs`);
  await expect(s.getByText('You share 20% of your commission with them.', { exact: false })).toBeVisible();
  await shot(s, 'sub-portal-split');
});
