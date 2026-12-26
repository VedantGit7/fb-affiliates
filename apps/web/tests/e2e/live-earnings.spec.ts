/**
 * Live dashboards, "what you earn", earnings by month, the country map and the settings of step 4.2
 * in the browser, at 800px and on a phone (SPEC BEY-1, BEY-2, BEY-3, ADM-9, SET-1, SET-7).
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, setPartnerStatus } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const source = `livee2e_${run}`;
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
const DAY = 86_400_000;
const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const partners: string[] = [];
const select = { attributionWindowDays: true, lists: true, portalLanguages: true } as const;
let before: { attributionWindowDays: number; lists: unknown; portalLanguages: string[] };

async function shot(page: Page, name: string) {
  for (const [k, size] of [
    ['800', TABLET],
    ['phone', PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await page.waitForTimeout(300);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(wide, `${name} at ${k} is too wide`).toBeLessThanOrEqual(0);
    if (process.env.WALK_DIR)
      await page.screenshot({ path: `${process.env.WALK_DIR}/live-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}

async function sale(code: string, id: string, at: Date, country: string, cents: number) {
  for (const type of ['SIGNUP', 'PURCHASE'])
    await ingestEvent(
      prisma,
      {
        type,
        externalId: `${run}-${type}-${id}`,
        occurredAt: at,
        trader: { externalId: `${run}-${id}`, country },
        attribution: { referralCode: code },
        ...(type === 'PURCHASE' && { amountCents: cents, currency: 'USD' }),
        raw: {},
      } as never,
      ctx,
      { now: new Date(at.getTime() + 1000) },
    );
}

async function partner() {
  const u = await createTestUser({ role: 'AFFILIATE', prefix: 'livee2e' });
  const a = await prisma.affiliate.findFirstOrThrow({ where: { userId: u.user.id } });
  partners.push(a.id);
  return { ...u, code: a.referralCode };
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

test.beforeAll(async () => {
  before = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID }, select });
});
test.beforeEach(async ({ page, context }) => {
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await page.setViewportSize(TABLET);
});
test.afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { ...before, lists: (before.lists ?? {}) as object },
  });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: partners } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.dailyStat.deleteMany({ where: { affiliateId: { in: partners } } });
  await cleanup();
});

test('a partner’s dashboard changes by itself, and falls back when the connection is lost', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const p = await partner();
  await sale(p.code, 'old', new Date(Date.now() - 3 * DAY), 'GB', 20_000);
  await post(context, '/api/auth/sign-in/email', { email: p.email, password: p.password });
  await page.goto('/affiliate');
  await expect(page.getByTestId('live')).toHaveText('Live', { timeout: 15_000 });
  const purchases = page.getByText('Purchases', { exact: true }).locator('..');
  await expect(purchases).toContainText('1', { timeout: 15_000 });
  await sale(p.code, 'new', new Date(), 'FR', 50_000);
  await expect(purchases).toContainText('2', { timeout: 15_000 });
  await expect(page.getByTestId('earnings-teaser')).toBeVisible();
  await shot(page, 'dashboard');

  await context.route('**/api/affiliate/live', (r) => r.abort());
  await page.reload();
  await expect(page.getByTestId('live')).toHaveText('Refreshes every minute', { timeout: 15_000 });
});

test('a partner sees what a sale pays and their earnings by month, in their language', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const p = await partner();
  for (const [i, d] of [75, 40, 3].entries())
    await sale(p.code, `m${i}`, new Date(Date.now() - d * DAY), 'GB', 20_000);
  await post(context, '/api/auth/sign-in/email', { email: p.email, password: p.password });
  await page.goto('/affiliate/earnings');
  const calc = page.getByTestId('calculator');
  await calc.getByLabel(/^Price paid/).fill('200');
  // The default plan pays 15% of the first purchase, and nothing later
  await expect(calc).toContainText('$30.00');
  await calc.getByRole('button', { name: 'Later purchase' }).click();
  await expect(calc).toContainText('$0.00');
  await expect(calc).toContainText('first purchase only');

  const months = page.getByTestId('earnings-months');
  await expect(months.getByTestId('owed-now')).toContainText('$90.00');
  await months
    .getByRole('button', { name: /20\d\d/ })
    .first()
    .click();
  await expect(months.getByText('Still unpaid')).toBeVisible();
  await shot(page, 'earnings');
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    months.getByRole('link', { name: 'PDF' }).click(),
  ]);
  expect(file.suggestedFilename()).toContain(`earnings-${p.code}`.toLowerCase());

  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['es'] } });
  await prisma.user.update({ where: { id: p.user.id }, data: { locale: 'es' } });
  await page.reload();
  await expect(page.getByText('Lo que ganas por una venta')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Ganancias por mes')).toBeVisible();
  await shot(page, 'earnings-es');
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { portalLanguages: before.portalLanguages },
  });
});

test('staff see results on a map, and edit the attribution window and the reasons', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const p = await partner();
  for (const [i, c] of ['GB', 'GB', 'US', 'SG', 'MT'].entries())
    await sale(p.code, `s${i}`, new Date(Date.now() - DAY * (i + 1)), c, 30_000);
  const u = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin' });
  await post(context, '/api/auth/sign-in/email', { email: u.email, password: u.password });
  const enabled = await (await post(context, '/api/auth/two-factor/enable', { password: u.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', {
    code: totp(secretFromOtpauthUri(enabled.totpURI)),
  });
  await page.goto('/admin');
  const map = page.getByTestId('country-map');
  await expect(map.getByRole('cell', { name: 'Malta' })).toBeVisible({ timeout: 20_000 });
  // A large country is a shape, a small one a dot; pointing at either says its numbers
  for (const [code, name] of [
    ['US', 'United States'],
    ['SG', 'Singapore'],
  ] as const) {
    await map.locator(`[data-code="${code}"]`).hover();
    await expect(map.getByRole('status')).toContainText(name);
    await expect(map.getByRole('status')).toContainText('Net sales');
  }
  await map.getByRole('button', { name: 'Net sales' }).click();
  await expect(map).toContainText('Net sales by country');
  await shot(page, 'staff');

  await page.goto('/admin/program-settings');
  await page.getByLabel('A click counts for (days)').fill('61');
  await page.getByRole('button', { name: 'Save changes' }).nth(1).click();
  const brand = () => prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID }, select });
  await expect.poll(async () => (await brand()).attributionWindowDays).toBe(61);
  await page.getByRole('tab', { name: 'Reasons for refusing' }).click();
  await page.getByPlaceholder('New entry').fill(`Reason ${run}`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(async () => JSON.stringify((await brand()).lists)).toContain(`Reason ${run}`);
  await shot(page, 'settings');

  // The reason is offered where staff turn an application down
  const applicant = await partner();
  await setPartnerStatus(applicant.user.id, 'PENDING');
  await page.goto(`/admin/partners/${partners.at(-1)}`);
  await page.getByRole('button', { name: 'Reject' }).first().click();
  await page.getByRole('button', { name: `Reason ${run}` }).click();
  await expect(page.getByRole('textbox', { name: 'Reason' })).toHaveValue(`Reason ${run}`);
});
