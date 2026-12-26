/**
 * Step 5.3 in the browser, at 800px and on a phone: the pages made faster for a full database. Staff:
 * the dashboard (one read of the daily totals), a drill over many rows ("of more than" once past
 * 10,000) and System health; a partner: the dashboard and the analytics of all links, in English and
 * Spanish. On the ordinary test database it makes its own partner with a few clicks; on a filled
 * database (scripts/load/fill.sql) set LOAD_WALK=1 to walk as the biggest partner
 * (SEED_AFFILIATE_EMAIL), as RUNBOOK part 3 describes.
 */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { refreshDailyStats } from '@fb/stats';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
const LOAD = !!process.env.LOAD_WALK;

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
    // Which elements stick out, to say in the failure
    const culprits = wide
      ? await page.evaluate(() =>
          [...document.querySelectorAll('[role=dialog] *, main *')]
            .filter((e) => {
              // The edge of the dialog's or page's content: running into its padding scrolls it too
              const holder = e.closest('[role=dialog], main');
              const box = holder
                ? holder.getBoundingClientRect().right -
                  Number.parseFloat(getComputedStyle(holder).paddingRight)
                : innerWidth;
              if (e.getBoundingClientRect().right <= Math.min(box, innerWidth) + 1) return false;
              // Inside something that scrolls or clips by itself it cannot stretch the page
              for (
                let a = e.parentElement;
                a && a.tagName !== 'MAIN' && a.getAttribute('role') !== 'dialog';
                a = a.parentElement
              )
                if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(a).overflowX)) return false;
              return true;
            })
            .slice(0, 5)
            .map(
              (e) =>
                `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 60)} "${(e.textContent ?? '').slice(0, 30)}"`,
            ),
        )
      : [];
    expect(wide, `${name} at ${k} is ${wide}px too wide: ${culprits.join(' | ')}`).toBeLessThanOrEqual(0);
    if (process.env.WALK_DIR)
      await page.screenshot({ path: `${process.env.WALK_DIR}/cap-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}

const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

async function signedIn(browser: Browser, email: string, password: string, twoStep: boolean, lang?: string) {
  const context = await browser.newContext({
    viewport: TABLET,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  if (lang) await context.addCookies([{ name: 'fb_lang', value: lang, url: BASE_URL }]);
  const page = await context.newPage();
  expect((await post(page, '/api/auth/sign-in/email', { email, password })).ok()).toBe(true);
  if (twoStep) {
    const { totpURI } = await (await post(page, '/api/auth/two-factor/enable', { password })).json();
    expect(
      (
        await post(page, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(totpURI)) })
      ).ok(),
    ).toBe(true);
  }
  return page;
}

const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
let languages: string[] = [];

test.beforeAll(async () => {
  languages = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).portalLanguages;
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
});

test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: languages } });
  await cleanup();
});

test('staff: the dashboard, a drill over many rows and System health', async ({ browser }) => {
  test.setTimeout(LOAD ? 600_000 : 180_000);
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-cap' });
  if (!LOAD) {
    const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-cap' });
    if (!partner.affiliate) throw new Error('no affiliate');
    await prisma.click.createMany({
      data: [1, 2, 3].map((n) => ({
        affiliateId: partner.affiliate?.id ?? '',
        s1: 'e2e-cap',
        country: 'ES',
        createdAt: new Date(Date.now() - n * 86_400_000),
      })),
    });
    await refreshDailyStats(prisma, { range: { from: day(-5), to: day(1) } });
  }
  const s = await signedIn(browser, staff.email, staff.password, true);

  await s.goto(`${BASE_URL}/admin`);
  await expect(s.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(s.getByText('Clicks').first()).toBeVisible({ timeout: LOAD ? 60_000 : 15_000 });
  await shot(s, 'staff-dashboard');

  await s.goto(`${BASE_URL}/admin/reports?report=affiliates&from=${day(-30)}&to=${day(0)}`);
  await expect(s.getByText(/Data as of/)).toBeVisible({ timeout: LOAD ? 60_000 : 15_000 });
  await s
    .getByRole('button', { name: /^Show the rows behind Clicks/ })
    .first()
    .click();
  const sheet = s.getByRole('dialog');
  await expect(sheet.getByText(/^Clicks: /)).toBeVisible({ timeout: LOAD ? 60_000 : 15_000 });
  // Past 10,000 rows the count stops: "1–50 of more than 10,000"; a short list says how many
  await expect(sheet.getByText(LOAD ? /of more than 10,000/ : /^[\d,]+ rows? · /)).toBeVisible({
    timeout: LOAD ? 60_000 : 15_000,
  });
  if (LOAD) await expect(sheet.getByText(/^More than 10,000 rows · /)).toBeVisible();
  await shot(s, 'staff-drill');
  await sheet.getByRole('button', { name: 'Close' }).click();

  await s.goto(`${BASE_URL}/admin/system`);
  await expect(s.getByRole('heading', { name: 'System health', level: 1 })).toBeVisible();
  await shot(s, 'staff-system');
});

for (const lang of ['en', 'es'] as const) {
  test(`a partner: the dashboard and the analytics of all links (${lang})`, async ({ browser }) => {
    test.setTimeout(LOAD ? 600_000 : 180_000);
    let email = process.env.SEED_AFFILIATE_EMAIL ?? '';
    let password = process.env.SEED_AFFILIATE_PASSWORD ?? '';
    if (!LOAD || !email || !password) {
      const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-cap' });
      if (!partner.affiliate) throw new Error('no affiliate');
      await prisma.click.createMany({
        data: ['ES', 'DE', 'ES'].map((country, n) => ({
          affiliateId: partner.affiliate?.id ?? '',
          country,
          isUnique: true,
          createdAt: new Date(Date.now() - (n + 1) * 3_600_000),
        })),
      });
      ({ email, password } = partner);
    }
    // A signed-in partner's own language comes before the browser's
    const { locale } = await prisma.user.findUniqueOrThrow({ where: { email }, select: { locale: true } });
    await prisma.user.update({ where: { email }, data: { locale: lang } });
    try {
      await walkPartner(browser, email, password, lang);
    } finally {
      await prisma.user.update({ where: { email }, data: { locale } });
    }
  });
}

async function walkPartner(browser: Browser, email: string, password: string, lang: 'en' | 'es') {
  const p = await signedIn(browser, email, password, false, lang);
  const t =
    lang === 'es'
      ? { all: 'Analítica, todos los enlaces', title: 'Analítica' }
      : { all: 'Analytics, all links', title: 'Analytics' };

  await p.goto(`${BASE_URL}/affiliate`);
  await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(p, `partner-dashboard-${lang}`);

  await p.goto(`${BASE_URL}/affiliate/links`);
  await p.getByRole('button', { name: t.all }).click();
  const dialog = p.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: t.title })).toBeVisible();
  // The breakdown comes from the same read as the totals: by country, the busiest first
  await expect(dialog.getByRole('cell', { name: LOAD ? /\w/ : 'ES' }).first()).toBeVisible({
    timeout: LOAD ? 120_000 : 15_000,
  });
  await shot(p, `partner-analytics-${lang}`);
}
