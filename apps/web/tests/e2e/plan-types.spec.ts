/**
 * P3 step 1 in the browser at 800px (SPEC COM-13, COM-14, COM-20): staff make a CPC plan with a
 * day cap and a formula plan, switch on plan change approval, send a change for approval (and
 * cannot approve it themselves), and a finance user approves it from the Approvals tab; a partner
 * on a CPL plan sees it in words, and staff preview a CPC day and simulate a sign-up.
 * Set WALK_DIR to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';
import { pickPartner } from '../helpers/ui';

const run = randomBytes(3).toString('hex');
const cpcName = `E2E clicks ${run}`;
const formulaName = `E2E formula ${run}`;
const leadName = `E2E leads ${run}`;
const partnerIds: string[] = [];

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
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
  const staff = await createTestUser({ role: 'ADMIN', staffRole, prefix: `e2e-pt-${staffRole}` });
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

test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { planChangeApproval: false } });
  const ids = (
    await prisma.commissionPlan.findMany({
      where: { name: { in: [cpcName, formulaName, leadName] } },
      select: { id: true },
    })
  ).map((p) => p.id);
  await prisma.click.deleteMany({ where: { affiliateId: { in: partnerIds } } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: partnerIds } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: ids } } });
  await prisma.planChangeRequest.deleteMany({ where: { planId: { in: ids } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: ids } } });
  await cleanup();
});

test('staff make CPC and formula plans, and a plan change is approved by a second person', async ({
  browser,
}) => {
  const page = await staffPage(browser, 'super_admin');

  // A CPC plan: 2 cents a unique click, up to 500 a day
  await page.goto(`${BASE_URL}/admin/plans`);
  await page.getByRole('button', { name: 'New plan' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(cpcName);
  await dialog.getByRole('combobox', { name: 'Plan type' }).click();
  await page.getByRole('option', { name: /^CPC/ }).click();
  await dialog.getByLabel('Amount per unique click').fill('0.02');
  await dialog.getByLabel(/Paid clicks per day/).fill('500');
  // Sales-only parts are not offered
  await expect(dialog.getByTestId('tiers')).toHaveCount(0);
  await shot(page, 'staff-cpc-plan');
  await dialog.getByRole('button', { name: 'Create plan' }).click();
  // The last message: an earlier one may still be showing
  await expect(page.getByText('Plan created').last()).toBeVisible();
  await expect(page.getByText('$0.02 per unique click (up to 500/day)')).toBeVisible();

  // A formula plan, worked out each month
  await page.getByRole('button', { name: 'New plan' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(formulaName);
  await dialog.getByRole('combobox', { name: 'Plan type' }).click();
  await page.getByRole('option', { name: /^Formula/ }).click();
  await dialog.getByLabel('Formula', { exact: true }).fill('10% * earnedCents');
  await dialog.getByRole('button', { name: 'Create plan' }).click();
  await expect(page.getByText(/commission KPIs cannot be used/)).toBeVisible();
  await dialog.getByLabel('Formula', { exact: true }).fill('10% * revenueCents + 100 * firstPurchases');
  await shot(page, 'staff-formula-plan');
  await dialog.getByRole('button', { name: 'Create plan' }).click();
  // The last message: an earlier one may still be showing
  await expect(page.getByText('Plan created').last()).toBeVisible();
  await expect(page.getByText('Monthly formula: 10% * revenueCents + 100 * firstPurchases')).toBeVisible();
  await shot(page, 'staff-plans');

  // Approval on: a change becomes a request
  await page.getByRole('checkbox', { name: 'Plan changes need approval' }).click();
  await expect(page.getByText('Plan changes now need a second person')).toBeVisible();
  await page.getByRole('button', { name: `Edit ${cpcName}` }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount per unique click').fill('0.03');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText(/Sent for approval/)).toBeVisible();
  const plan = await prisma.commissionPlan.findFirstOrThrow({ where: { name: cpcName } });
  expect(plan.cpcCents).toBe(2);

  await page.getByRole('tab', { name: 'Approvals' }).click();
  const mine = page.getByTestId(/^plan-change-/).filter({ hasText: cpcName });
  await expect(mine.getByText('Asked by you')).toBeVisible();
  await expect(mine.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(mine.getByRole('cell', { name: '3' })).toBeVisible();
  await shot(page, 'staff-approvals-mine');

  // Finance approves it
  const finance = await staffPage(browser, 'finance');
  await finance.goto(`${BASE_URL}/admin/plans?tab=approvals`);
  const request = finance.getByTestId(/^plan-change-/).filter({ hasText: cpcName });
  await request.getByRole('button', { name: 'Approve' }).click();
  await expect(finance.getByText('Approved and applied')).toBeVisible();
  await expect(request.getByText('Approved', { exact: true })).toBeVisible();
  await shot(finance, 'finance-approved');
  expect((await prisma.commissionPlan.findUniqueOrThrow({ where: { id: plan.id } })).cpcCents).toBe(3);
  // Nothing overflows the 800px screen
  expect(await finance.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
});

test('a partner sees their CPL plan in words; staff preview a CPC day and simulate a sign-up', async ({
  browser,
}) => {
  const partner = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-ptp' });
  if (!partner.affiliate) throw new Error('no affiliate');
  const affiliateId = partner.affiliate.id;
  partnerIds.push(affiliateId);
  const lead = await prisma.commissionPlan.create({
    data: { name: leadName, type: 'CPL', cplCents: 500, caps: { perDay: 20 } },
  });
  const assignment = await prisma.planAssignment.create({
    data: { planId: lead.id, affiliateId, effectiveFrom: new Date('2026-01-01T00:00:00Z') },
  });

  // The partner's dashboard says what they earn
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const p = await context.newPage();
  expect(
    (await post(p, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })).ok(),
  ).toBe(true);
  await p.goto(`${BASE_URL}/affiliate`);
  await expect(
    p.getByText('Earn $5.00 for each new trader who signs up through your link (up to 20 a day)'),
  ).toBeVisible();
  await shot(p, 'partner-dashboard-cpl');

  // Staff: the simulator pays a sign-up under the CPL plan
  const staff = await staffPage(browser, 'super_admin');
  await staff.goto(`${BASE_URL}/admin/plans?tab=simulator`);
  await pickPartner(staff, 'Partner', partner.affiliate.referralCode, partner.affiliate.referralCode);
  await staff.getByRole('combobox', { name: 'Simulated event' }).click();
  await staff.getByRole('option', { name: 'A sign-up' }).click();
  await staff.getByRole('button', { name: 'Simulate' }).click();
  await expect(staff.getByText('$5.00').first()).toBeVisible();
  await shot(staff, 'staff-simulator-signup');

  // Staff: what yesterday's clicks pay under the CPC plan (made by the first test)
  const cpc = await prisma.commissionPlan.findFirstOrThrow({ where: { name: cpcName } });
  await prisma.planAssignment.update({ where: { id: assignment.id }, data: { planId: cpc.id } });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  await prisma.click.createMany({
    data: Array.from({ length: 4 }, () => ({
      affiliateId,
      country: 'GB',
      createdAt: new Date(`${yesterday}T10:00:00Z`),
    })),
  });
  await staff.getByRole('tab', { name: 'Plans' }).click();
  await staff.getByRole('button', { name: `Edit ${cpcName}` }).click();
  const preview = staff.getByTestId('period-preview');
  await preview.getByLabel('Partner (ID or referral code)').fill(partner.affiliate.referralCode);
  await preview.getByLabel('Day (YYYY-MM-DD)').fill(yesterday);
  await preview.getByRole('button', { name: 'Preview' }).click();
  await expect(preview.getByTestId('preview-result')).toContainText('4 unique clicks · 4 paid');
  await expect(preview.getByTestId('preview-result')).toContainText('$0.12');
  await preview.scrollIntoViewIfNeeded();
  await shot(staff, 'staff-cpc-preview');
  await context.close();
});
