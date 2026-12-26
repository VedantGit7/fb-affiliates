/**
 * Brands and business units in the browser (step 4.9, ROL-4), at 800px and on a phone. With one
 * brand nothing changes: no brand switch anywhere. Staff then make a second brand on the brands
 * screen, name its unit levels, open it to partners of other brands, switch to it in the header
 * and build a unit. A partner in Spanish sees the switch in the portal, applies to the second
 * brand, waits, is approved there, and works in it under its name. Back in the first brand
 * everything is as it was.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const B2 = `e2e-${run}`;
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
let languages: string[] = [];
let partner: Awaited<ReturnType<typeof createTestUser>>;

async function shot(page: Page, name: string) {
  for (const [k, size] of [
    ['800', TABLET],
    ['phone', PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    const wide = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - innerWidth,
        ...[...document.querySelectorAll('main, [role=dialog]')].map((m) => m.scrollWidth - m.clientWidth),
      ),
    );
    expect(wide, `${name} at ${k} is too wide`).toBeLessThanOrEqual(0);
    if (process.env.WALK_DIR)
      await page.screenshot({ path: `${process.env.WALK_DIR}/brands-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
const patch = (context: BrowserContext, path: string, data: unknown) =>
  context.request.patch(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'brandse2e' });
  // Its own visitor address: sign-in limits are per address
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
  return s;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  // Any brand left by an earlier run of this file would make this installation not "one brand"
  expect(await prisma.brand.count({ where: { id: { not: DEFAULT_BRAND_ID } } }), 'only the first brand').toBe(
    0,
  );
  const fb = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
  languages = fb.portalLanguages;
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'brandse2e-p' });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });
});

test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: languages } });
  const where = { brandId: B2 };
  await prisma.notification.deleteMany({ where });
  await prisma.emailMessage.deleteMany({ where });
  await cleanup();
  await prisma.affiliate.deleteMany({ where });
  await prisma.commissionPlan.deleteMany({ where });
  await prisma.businessUnit.deleteMany({ where: { brandId: B2, parentId: { not: null } } });
  await prisma.businessUnit.deleteMany({ where });
  // The worker's integrity check may have looked at the brand while the test ran
  await prisma.integrityCheck.deleteMany({ where });
  await prisma.brand.deleteMany({ where: { id: B2 } });
});

test('one brand: the back office and the portal look as before', async ({ browser }) => {
  const sc = await browser.newContext({ viewport: TABLET });
  await signInStaff(sc);
  const sp = await sc.newPage();
  await sp.goto('/admin/brands');
  await expect(sp.getByTestId(`brand-${DEFAULT_BRAND_ID}`)).toBeVisible();
  await expect(sp.getByTestId('brand-switch')).toHaveCount(0);
  await shot(sp, 'one-brand-admin');

  const pc = await browser.newContext({ viewport: TABLET });
  // Its own visitor address: sign-in limits are per address
  await pc.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(pc, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  const pp = await pc.newPage();
  await pp.goto('/affiliate');
  await expect(pp.getByRole('heading').first()).toBeVisible();
  await expect(pp.getByTestId('brand-switch')).toHaveCount(0);
  await shot(pp, 'one-brand-portal');
  await sc.close();
  await pc.close();
});

test('staff make a second brand, switch to it and build its units; a partner joins it', async ({
  browser,
}) => {
  const sc = await browser.newContext({ viewport: TABLET });
  await signInStaff(sc);
  const sp = await sc.newPage();
  await sp.goto('/admin/brands');

  // A new brand, on its screen
  await sp.getByTestId('brand-new').click();
  await sp.getByTestId('new-brand-name').fill(`Beyond Two ${run}`);
  await sp.getByTestId('new-brand-id').fill(B2);
  await shot(sp, 'new-brand');
  await sp.getByTestId('new-brand-save').click();
  await expect(sp.getByTestId(`brand-${B2}`)).toBeVisible();

  // Its unit levels and how partners of other brands join, edited on the screen
  await sp.getByTestId(`brand-edit-${B2}`).click();
  await sp.getByTestId('brand-levels').fill('Region, Desk');
  await sp.getByTestId('brand-join').click();
  await sp.getByRole('option', { name: /apply from their portal/ }).click();
  await shot(sp, 'edit-brand');
  const saved = sp.waitForResponse(
    (r) => r.url().includes(`/api/admin/brands/${B2}`) && r.request().method() === 'PATCH',
  );
  await sp.getByTestId('brand-save').click();
  expect((await saved).status()).toBe(200);
  const b2 = await prisma.brand.findUniqueOrThrow({ where: { id: B2 } });
  expect(b2.unitLevels).toEqual(['Region', 'Desk']);
  expect(b2.joinFromOtherBrands).toBe('apply');
  await prisma.brand.update({ where: { id: B2 }, data: { portalLanguages: ['en', 'es'] } });

  // The switch in the header now shows; work in the second brand
  await sp.reload();
  await sp.getByTestId('brand-switch').click();
  await sp.getByTestId(`brand-choice-${B2}`).click();
  await expect(sp.getByTestId('brand-switch')).toContainText(`Beyond Two ${run}`);
  await sp.getByTestId('unit-add-top').click();
  await sp.getByTestId('unit-name').fill(`North ${run}`);
  await sp.getByTestId('unit-save').click();
  await expect(sp.getByTestId('unit-row').filter({ hasText: `North ${run}` })).toContainText('Region');
  await shot(sp, 'brands-with-units');
  // The partners list of the second brand is empty: the first brand's partners are not here
  await sp.goto('/admin/partners');
  await expect(sp.getByText(partner.email)).toHaveCount(0);
  await shot(sp, 'second-brand-partners');

  // The partner, in Spanish, sees the switch and applies to the second brand
  const pc = await browser.newContext({ viewport: TABLET });
  // Its own visitor address: sign-in limits are per address
  await pc.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(pc, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  const pp = await pc.newPage();
  await pp.goto('/affiliate');
  await pp.getByTestId('brand-switch').click();
  await shot(pp, 'portal-switch');
  await pp.getByTestId(`brand-choice-${B2}`).click();
  await expect(pp.getByTestId('brand-join')).toBeVisible();
  await expect(pp.getByTestId('brand-join-button')).toContainText('Solicitar');
  await shot(pp, 'portal-join');
  await pp.getByTestId('brand-join-button').click();
  await expect(pp.getByTestId('brand-join')).toContainText('está en revisión');
  await pp.waitForLoadState('networkidle');
  await shot(pp, 'portal-applied');

  // Approved by the second brand's staff (in the brand they work in)
  const second = await prisma.affiliate.findFirstOrThrow({ where: { userId: partner.user.id, brandId: B2 } });
  expect(second.status).toBe('PENDING');
  await sp.goto(`/admin/partners/${second.id}`);
  await expect(sp.getByText(partner.email).first()).toBeVisible();
  await shot(sp, 'second-brand-application');
  expect((await patch(sc, `/api/admin/affiliates/${second.id}`, { status: 'ACTIVE' })).status()).toBe(200);

  // Now the partner works in the second brand, under its name, with their own code there
  await pp.goto('/affiliate');
  await expect(pp.getByTestId('brand-switch')).toContainText(`Beyond Two ${run}`);
  await expect(pp.getByTestId('brand-join')).toHaveCount(0);
  await shot(pp, 'portal-second-brand');
  // And back in the first brand all is as before
  await pp.getByTestId('brand-switch').click();
  await pp.getByTestId(`brand-choice-${DEFAULT_BRAND_ID}`).click();
  await expect(pp.getByTestId('brand-switch')).not.toContainText(`Beyond Two ${run}`);
  await expect(pp.getByTestId('brand-join')).toHaveCount(0);
  await shot(pp, 'portal-first-brand');
  await sc.close();
  await pc.close();
});
