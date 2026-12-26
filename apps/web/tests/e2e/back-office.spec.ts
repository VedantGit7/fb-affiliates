/**
 * Back-office depth in the browser at 800px (step 2.11): notes and tasks on a partner's page,
 * Admin → Tasks, the API tab, Configure → Countries with a region and blocked traders, a plan for
 * a region on Commission plans, and bulk changes from the partners grid and the CSV importer.
 * Set WALK_DIR to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const regions: string[] = [];
const plans: string[] = [];
const COUNTRY = 'WF'; // Wallis and Futuna: rarely used, put back afterwards

test.afterAll(async () => {
  await prisma.countrySetting.deleteMany({ where: { brandId: DEFAULT_BRAND_ID, country: COUNTRY } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.region.deleteMany({ where: { id: { in: regions } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await cleanup();
});

async function shot(page: Page, name: string) {
  // Nothing may scroll sideways at 800px
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (process.env.WALK_DIR)
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
}

async function narrow(browser: Browser) {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 800, height: 1000 },
    extraHTTPHeaders: { origin: BASE_URL, 'x-forwarded-for': testIp() },
  });
  return { context, page: await context.newPage() };
}

async function staffSession(page: Page, staffRole: string) {
  const { email, password, user } = await createTestUser({ role: 'ADMIN', staffRole, prefix: 'e2e-bo' });
  expect((await page.request.post('/api/auth/sign-in/email', { data: { email, password } })).ok()).toBe(true);
  const enable = await (
    await page.request.post('/api/auth/two-factor/enable', { data: { password } })
  ).json();
  const code = totp(secretFromOtpauthUri(enable.totpURI));
  expect((await page.request.post('/api/auth/two-factor/verify-totp', { data: { code } })).ok()).toBe(true);
  return { email, user };
}

test('staff: notes and tasks on a partner, the Tasks page and the API tab', async ({ browser }) => {
  const { context, page } = await narrow(browser);
  const me = await staffSession(page, 'super_admin');
  await prisma.user.update({ where: { id: me.user.id }, data: { name: `Walker ${run}` } });
  const p = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-bo-p' });
  const id = p.affiliate?.id as string;

  await page.goto(`/admin/partners/${id}?tab=notes`);
  await expect(page.getByText('Nothing open')).toBeVisible();

  // A pinned note and a plain one
  await page.getByLabel('New note').fill('Runs a trading Discord with 4k members');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('Note added').last()).toBeVisible();
  await page.getByLabel('New note').fill('Wants a higher CPA for 100k accounts');
  await page.getByLabel('Pin to the top').check();
  await page.getByRole('button', { name: 'Add note' }).click();
  const notes = page.getByTestId('note-list').locator('li');
  await expect(notes).toHaveCount(2);
  await expect(notes.first()).toContainText('Pinned');
  await expect(notes.first()).toContainText('Wants a higher CPA');

  // Edit the other note
  await notes.nth(1).getByRole('button', { name: 'Note actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await page.getByLabel('Edit note').fill('Runs a trading Discord with 5k members');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(notes.nth(1)).toContainText('5k members');
  await expect(notes.nth(1)).toContainText('(edited)');

  // A task for me, due tomorrow, with a reminder
  await page.getByRole('button', { name: 'Add task' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Task').fill(`Send the CPA offer ${run}`);
  const tomorrow = new Date(Date.now() + 86_400_000);
  const local = (d: Date) =>
    new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  await dialog.getByLabel('Due').fill(local(tomorrow));
  await dialog.getByLabel('Remind by email at').fill(local(new Date(tomorrow.getTime() - 3_600_000)));
  await expect(dialog.getByLabel('Given to')).toHaveValue(me.user.id);
  await shot(page, '01-task-dialog');
  await dialog.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByText('Task added').last()).toBeVisible();
  const tasks = page.getByTestId('task-list').first();
  await expect(tasks).toContainText(`Send the CPA offer ${run}`);
  await expect(tasks).toContainText('For you');
  await expect(page.getByText('1 open')).toBeVisible();
  await shot(page, '02-notes-tab');

  // On Admin → Tasks, and done from there
  await page.goto('/admin/tasks');
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeVisible();
  const row = page.getByTestId('task-list').locator('li', { hasText: `Send the CPA offer ${run}` });
  await expect(row).toContainText(p.affiliate?.referralCode as string);
  await shot(page, '03-tasks');
  await row.getByRole('checkbox').click();
  await expect(page.getByText('Task done').last()).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.getByLabel('Status').selectOption('DONE');
  await expect(
    page.getByTestId('task-list').locator('li', { hasText: `Send the CPA offer ${run}` }),
  ).toContainText(`by Walker ${run}`);

  // The API tab
  await page.goto(`/admin/partners/${id}?tab=api`);
  await expect(page.getByText('The partner has no postbacks.')).toBeVisible();
  await expect(page.getByText('No API keys on this account.')).toBeVisible();
  await shot(page, '04-api-tab');
  await context.close();
});

test('staff: countries, a region with its own plan, and bulk changes', async ({ browser }) => {
  const { context, page } = await narrow(browser);
  await staffSession(page, 'super_admin');
  const plan = await prisma.commissionPlan.create({
    data: {
      brandId: DEFAULT_BRAND_ID,
      name: `Region walk ${run}`,
      type: 'CPA',
      cpaCents: 3_000,
      holdDays: 0,
    },
  });
  plans.push(plan.id);
  const [a, b] = await Promise.all([
    createTestUser({ role: 'AFFILIATE', prefix: `e2e-bo-${run}` }),
    createTestUser({ role: 'AFFILIATE', prefix: `e2e-bo-${run}` }),
  ]);

  await page.goto('/admin/countries');
  await expect(page.getByRole('heading', { name: 'Countries', exact: true })).toBeVisible();

  // A region, with the country put in it from the table
  await page.getByLabel('New region').fill(`Walk ${run}`);
  await page.getByRole('button', { name: 'Add region' }).click();
  await expect(page.getByTestId('region-list')).toContainText(`Walk ${run}`);
  regions.push((await prisma.region.findFirstOrThrow({ where: { name: `Walk ${run}` } })).id);
  await page.getByLabel('Search').fill('Wallis');
  const row = page.getByTestId(`country-${COUNTRY}`);
  await row.getByLabel('Choose Wallis and Futuna').check();
  await page.getByLabel('Put the chosen countries in a region').selectOption({ label: `Walk ${run}` });
  await expect(row).toContainText(`Walk ${run}`);

  // Block its traders
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Block traders' }).click();
  await expect(row.getByText('Traders blocked')).toBeVisible();
  await shot(page, '05-countries');
  expect(
    await prisma.countrySetting.findUniqueOrThrow({
      where: { brandId_country: { brandId: DEFAULT_BRAND_ID, country: COUNTRY } },
    }),
  ).toMatchObject({ tradersBlocked: true });

  // The region's default plan
  await page.getByTestId('region-list').getByRole('button', { name: 'Default plan' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Plan').selectOption(plan.id);
  await shot(page, '06-region-plan');
  await dlg.getByRole('button', { name: 'Set plan' }).click();
  await expect(page.getByText(`default plan: Region walk ${run}`)).toBeVisible();

  // Commission plans lists it, and offers the region as a target
  await page.goto('/admin/plans');
  await page.getByRole('tab', { name: 'Assignments' }).click();
  await expect(page.getByText(`Walk ${run}`).first()).toBeVisible();

  // Bulk: assign a plan to two partners from the grid
  await page.goto(`/admin/partners?q=e2e-bo-${run}`);
  await expect(page.getByRole('row')).toHaveCount(3);
  await page.getByLabel('Select all on this page').check();
  await page.getByRole('button', { name: 'Assign plan' }).click();
  await page.getByRole('dialog').getByLabel('Plan').selectOption(plan.id);
  await shot(page, '07-bulk-plan');
  await page.getByRole('dialog').getByRole('button', { name: 'Assign' }).click();
  await expect(page.getByText('Plan assigned to 2').last()).toBeVisible();
  expect(
    await prisma.planAssignment.count({
      where: { planId: plan.id, affiliateId: { in: [a.affiliate?.id as string, b.affiliate?.id as string] } },
    }),
  ).toBe(2);

  // The CSV importer opens on partner changes
  await page.getByRole('link', { name: 'Bulk changes (CSV)' }).click();
  await expect(page.getByText('add_tags')).toBeVisible();
  await shot(page, '08-import-changes');
  await context.close();
});
