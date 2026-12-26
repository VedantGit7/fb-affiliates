/**
 * Reports depth in the browser at 800px (step 2.13, SPEC REP-1..5): staff open cohorts,
 * sub-affiliates, the statement and the transactions list, use the export menu, schedule a
 * report and send it now, and see the column settings; a master partner sees their
 * sub-affiliates and cohorts and opens the rows behind their own numbers.
 * Set WALK_DIR to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const source = `e2e_repd_${run}`;
const PERIOD = 'period=custom&from=2026-03-01&to=2026-04-30';
const MARCH = 'period=custom&from=2026-03-01&to=2026-03-31';
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
let staffIds: string[] = [];
let master: { affiliateId: string; code: string; email: string; password: string };
let sub: { affiliateId: string; code: string; email: string; password: string };

test.beforeAll(async () => {
  const make = async () => {
    const u = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-repd' });
    if (!u.affiliate) throw new Error('no affiliate');
    return {
      affiliateId: u.affiliate.id,
      code: u.affiliate.referralCode,
      email: u.email,
      password: u.password,
    };
  };
  [master, sub] = [await make(), await make()];
  // The sub joined under the master
  await prisma.affiliate.update({
    where: { id: sub.affiliateId },
    data: { masterId: master.affiliateId, masterSince: at('2026-03-01', 0) },
  });
  await prisma.affiliateTree.create({
    data: { ancestorId: master.affiliateId, descendantId: sub.affiliateId, depth: 1 },
  });
  const first = await prisma.click.create({
    data: { affiliateId: sub.affiliateId, s1: 'e2e-cohort', createdAt: at('2026-03-04', 9) },
  });
  await prisma.click.create({ data: { affiliateId: sub.affiliateId, createdAt: at('2026-03-04', 10) } });
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${run}`, country: 'GB' };
  const event = (type: 'SIGNUP' | 'PURCHASE', id: string, day: string, extra = {}) =>
    ingestEvent(
      prisma,
      { type, externalId: `${id}-${run}`, occurredAt: at(day), trader, raw: {}, ...extra },
      ctx,
      { now: at(day, 13) },
    );
  await event('SIGNUP', 'su', '2026-03-05', { attribution: { clickId: first.id } });
  await event('PURCHASE', 'o1', '2026-03-06', { orderId: `o1-${run}`, amountCents: 10_000, currency: 'USD' });
  await event('PURCHASE', 'o2', '2026-04-10', { orderId: `o2-${run}`, amountCents: 5_000, currency: 'USD' });
  await refreshDailyStats(prisma, { range: { from: '2026-03-01', to: '2026-05-01' } });
});

test.afterAll(async () => {
  await prisma.reportFile.deleteMany({ where: { userId: { in: staffIds } } });
  await prisma.reportSchedule.deleteMany({ where: { userId: { in: staffIds } } });
  await prisma.emailMessage.deleteMany({ where: { kind: 'scheduled_report', userId: { in: staffIds } } });
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
});

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (process.env.WALK_DIR) {
    // Let side panels finish sliding in
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
  }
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
  const { email, password, user } = await createTestUser({ role: 'ADMIN', staffRole, prefix: 'e2e-repd' });
  staffIds = [...staffIds, user.id];
  expect((await page.request.post('/api/auth/sign-in/email', { data: { email, password } })).ok()).toBe(true);
  const enable = await (
    await page.request.post('/api/auth/two-factor/enable', { data: { password } })
  ).json();
  const code = totp(secretFromOtpauthUri(enable.totpURI));
  expect((await page.request.post('/api/auth/two-factor/verify-totp', { data: { code } })).ok()).toBe(true);
}

test('staff: cohorts, sub-affiliates, the statement, lists, exports, schedules and columns', async ({
  browser,
}) => {
  const { context, page } = await narrow(browser);
  await staffSession(page, 'super_admin');
  const reports = page.locator('fieldset').first();

  // Cohorts: March's trader, with net sales in month 0 and month 1
  await page.goto(`/admin/reports?report=cohorts&${MARCH}&affiliate=${sub.affiliateId}`);
  await expect(reports.getByRole('button', { name: 'Cohorts' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('cell', { name: 'Mar 2026' })).toBeVisible();
  await expect(page.locator('tbody').getByRole('cell', { name: '$100.00' })).toBeVisible();
  await expect(page.locator('tbody').getByRole('cell', { name: '$50.00' })).toBeVisible();
  // Buyers are not added up across months (a trader can buy in several)
  await page.getByLabel('Show', { exact: true }).selectOption('buyers');
  await expect(page).toHaveURL(/metric=buyers/);
  await expect(page.getByText('Running total')).toHaveCount(0);
  await page.getByLabel('Show', { exact: true }).selectOption('firstPurchases');
  await page.getByText('Running total').click();
  await expect(page).toHaveURL(/cumulative=1/);
  await shot(page, 'staff-cohorts');

  // The export menu: CSV, Excel and PDF of what is on screen
  await page.getByRole('button', { name: 'Export' }).click();
  const xlsx = page.getByRole('menuitem', { name: /Excel/ });
  await expect(xlsx).toHaveAttribute('href', /\/api\/admin\/reports\/cohort\?.*format=xlsx/);
  await expect(page.getByRole('menuitem', { name: /PDF/ })).toBeVisible();
  await shot(page, 'staff-export-menu');
  const download = page.waitForEvent('download');
  await xlsx.click();
  expect((await download).suggestedFilename()).toMatch(/^cohorts-\d{4}-\d{2}-\d{2}\.xlsx$/);

  // Sub-affiliates: every master, then one master's subs
  await page.goto(`/admin/reports?report=subs&${PERIOD}`);
  await expect(page.getByText('Every partner with sub-affiliates.')).toBeVisible();
  await expect(page.getByRole('cell', { name: new RegExp(master.code) })).toBeVisible();
  await page.goto(`/admin/reports?report=subs&${PERIOD}&affiliate=${master.affiliateId}`);
  await expect(page.getByRole('cell', { name: new RegExp(sub.code) })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Their commission' })).toBeVisible();
  await shot(page, 'staff-subs');

  // The statement needs one partner
  await page.goto(`/admin/reports?report=statement&${PERIOD}`);
  await expect(
    page.getByText('Choose one partner with the Partner filter to see their statement.'),
  ).toBeVisible();
  await page.goto(`/admin/reports?report=statement&${PERIOD}&affiliate=${sub.affiliateId}`);
  await expect(page.getByText('Closing balance')).toBeVisible();
  await shot(page, 'staff-statement');

  // Transactions list
  await page.goto(`/admin/reports?report=transactions&${PERIOD}&affiliate=${sub.affiliateId}`);
  await expect(page.getByRole('cell', { name: `o1-${run}` })).toBeVisible();
  await expect(page.getByRole('cell', { name: `o2-${run}` })).toBeVisible();
  await shot(page, 'staff-transactions');

  // Schedule the Partner performance report, then send it now
  await page.goto(`/admin/reports?report=affiliates&${PERIOD}&affiliate=${sub.affiliateId}`);
  await page.getByRole('button', { name: 'Schedule', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Monday ${run}`);
  await dialog.getByLabel('How often').selectOption('WEEKLY');
  await dialog.getByLabel('File').selectOption('PDF');
  await shot(page, 'staff-schedule-dialog');
  await dialog.getByRole('button', { name: 'Schedule' }).click();
  await expect(page.getByText('Scheduled: Every Monday at 06:00 UTC')).toBeVisible();
  await page.getByRole('button', { name: 'Scheduled', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText(`Monday ${run}`)).toBeVisible();
  await sheet.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByText(/Sent to your email/)).toBeVisible();
  await expect(sheet.getByRole('link', { name: 'Last file' })).toBeVisible();
  await shot(page, 'staff-scheduled');
  await sheet.getByRole('button', { name: 'Close' }).click();

  // Column settings: partners never see the staff-only measures
  await page.getByRole('button', { name: 'Columns' }).click();
  const cols = page.getByRole('dialog');
  await expect(cols.getByText('Who sees which columns')).toBeVisible();
  await expect(cols.getByText('never shown to partners').first()).toBeVisible();
  await cols.getByLabel('For', { exact: true }).selectOption('analyst');
  await shot(page, 'staff-columns');
  await context.close();
});

test('a master partner: sub-affiliates, cohorts, statement and the rows behind a number', async ({
  browser,
}) => {
  const { context, page } = await narrow(browser);
  expect(
    (
      await page.request.post('/api/auth/sign-in/email', {
        data: { email: master.email, password: master.password },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(`/affiliate/reports?report=subs&${PERIOD}`);
  await expect(page.getByText(/^Sub-affiliates of /)).toBeVisible();
  await expect(page.getByRole('cell', { name: new RegExp(sub.code) })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Their commission' })).toHaveCount(0);
  await shot(page, 'partner-subs');
  await page.goto(`/affiliate/reports?report=statement&${PERIOD}`);
  await expect(page.getByText('Opening balance')).toBeVisible();
  await shot(page, 'partner-statement');
  await context.close();

  // The sub opens the clicks behind their own number, and their cohort
  const s = await narrow(browser);
  expect(
    (
      await s.page.request.post('/api/auth/sign-in/email', {
        data: { email: sub.email, password: sub.password },
      })
    ).ok(),
  ).toBe(true);
  await s.page.goto(`/affiliate/reports?report=daily&${MARCH}`);
  await s.page.getByRole('button', { name: /Show the rows behind the total Clicks/ }).click();
  const rows = s.page.getByRole('dialog');
  await expect(rows.getByRole('cell', { name: 'e2e-cohort' })).toBeVisible();
  await expect(rows.getByRole('columnheader', { name: 'Partner' })).toHaveCount(0);
  await shot(s.page, 'partner-drill');
  await rows.getByRole('button', { name: 'Close' }).click();
  await s.page.goto(`/affiliate/reports?report=cohorts&${MARCH}`);
  await expect(s.page.getByRole('cell', { name: 'Mar 2026' })).toBeVisible();
  await shot(s.page, 'partner-cohorts');
  await s.context.close();
});
