/**
 * Languages and the staff address list in the browser at 800px and on a phone (SET-6, ROL-6; step
 * 3.11): staff switch Spanish on, a visitor picks it and applies, a partner uses every page of the
 * portal in it without English left over, and goes back to English. Staff see the address list and
 * the page that refuses them. Set WALK_DIR to keep a screenshot of each screen, and WALK_SEED=1 to
 * walk as the seeded partner, who has data on every page.
 */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { portalTexts } from '@fb/i18n/server';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const PAGES = [
  '',
  '/links',
  '/campaigns',
  '/creatives',
  '/promo-codes',
  '/reports',
  '/traders',
  '/payouts',
  '/subs',
  '/ib',
  '/postbacks',
  '/api-keys',
  '/news',
  '/compliance',
  '/team',
  '/settings',
];
/** English texts of ours that read otherwise in Spanish */
const ENGLISH = Object.entries(portalTexts('es').messages)
  .filter(([en, es]) => en !== es && !/[{<]/.test(en))
  .map(([en]) => en);

let before: { portalLanguages: string[]; staffAccess: unknown };

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (process.env.WALK_DIR) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
  }
}
async function phone(page: Page, name: string) {
  await page.setViewportSize({ width: 375, height: 812 });
  // Spanish is longer: no button may stick out of the screen or of its card
  const out = await page.evaluate(() =>
    [...document.querySelectorAll('main button, main a, form button')]
      .filter((b) => {
        const r = b.getBoundingClientRect();
        if (!r.width || b.closest('.overflow-x-auto, .overflow-auto, table')) return false;
        const card = b.closest('[class*="rounded-"][class*="border"]:not(button, a)');
        return r.right > Math.min(window.innerWidth, card?.getBoundingClientRect().right ?? 9999) + 1;
      })
      .map((b) => b.textContent),
  );
  expect(out, `${name}: buttons that stick out`).toEqual([]);
  // Nor may longer buttons squeeze the text beside them to nothing
  const squeezed = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('main .truncate')]
      .filter((t) => t.clientWidth > 0 && t.clientWidth < 60 && t.scrollWidth > t.clientWidth)
      .map((t) => t.textContent),
  );
  expect(squeezed, `${name}: squeezed text`).toEqual([]);
  await shot(page, name);
  await page.setViewportSize({ width: 800, height: 900 });
}
const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });
async function newPage(browser: Browser, locale = 'en-GB') {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    locale,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  return context.newPage();
}
async function staffPage(browser: Browser) {
  const s = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-lang' });
  const page = await newPage(browser);
  expect((await post(page, '/api/auth/sign-in/email', { email: s.email, password: s.password })).ok()).toBe(
    true,
  );
  const on = await post(page, '/api/auth/two-factor/enable', { password: s.password });
  const { totpURI } = (await on.json()) as { totpURI: string };
  const code = totp(secretFromOtpauthUri(totpURI));
  expect((await post(page, '/api/auth/two-factor/verify-totp', { code })).ok()).toBe(true);
  return page;
}

/** What the page says in English: our own texts untranslated, and sentences with English words. */
async function englishOn(page: Page): Promise<{ ours: string[]; maybe: string[] }> {
  const texts = await page.evaluate(() => {
    const out = new Set<string>();
    const add = (t?: string | null) => {
      const s = t?.replace(/\s+/g, ' ').trim();
      if (s) out.add(s);
    };
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      if (el && !el.closest('script,style,noscript,code,pre,[lang="en"]')) add(n.textContent);
    }
    for (const el of document.querySelectorAll('[aria-label],[placeholder],[title],[alt]'))
      for (const a of ['aria-label', 'placeholder', 'title', 'alt']) add(el.getAttribute(a));
    add(document.title);
    return [...out];
  });
  const known = new Set(ENGLISH);
  return {
    ours: texts.filter((t) => known.has(t)),
    maybe: texts.filter(
      (t) =>
        !known.has(t) && t !== 'you@example.com' && /\b(the|your|you|with|and|from|this|are|when)\b/i.test(t),
    ),
  };
}

test.beforeAll(async () => {
  before = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { portalLanguages: true, staffAccess: true },
  });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: [] } });
});
test.afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { portalLanguages: before.portalLanguages, staffAccess: (before.staffAccess ?? {}) as object },
  });
  await cleanup();
});

test('staff switch Spanish on; a visitor picks it on the sign-in page', async ({ browser }) => {
  test.setTimeout(120_000);
  const visitor = await newPage(browser);
  await visitor.goto('/login');
  await expect(visitor.getByRole('button', { name: /^Language/ })).toHaveCount(0);

  const page = await staffPage(browser);
  await page.goto('/admin/program-settings');
  const spanish = page.getByRole('switch', { name: 'Español' });
  await spanish.scrollIntoViewIfNeeded();
  await expect(spanish).not.toBeChecked();
  await spanish.click();
  await expect(spanish).toBeChecked();
  await expect
    .poll(
      async () => (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).portalLanguages,
    )
    .toEqual(['es']);
  await shot(page, '01-staff-languages');

  await visitor.reload();
  await visitor.getByRole('button', { name: 'Language: English' }).click();
  await shot(visitor, '02-login-picker');
  await visitor.getByRole('menuitem', { name: 'Español' }).click();
  await expect(visitor.getByText('¿Olvidaste tu contraseña?')).toBeVisible();
  expect(await visitor.evaluate(() => document.documentElement.lang)).toBe('es');
  for (const p of [
    '/login',
    '/register',
    '/forgot-password',
    '/unsubscribe',
    '/reset-password',
    '/no-such-page',
  ]) {
    await visitor.goto(p);
    await visitor.waitForLoadState('networkidle');
    const left = await englishOn(visitor);
    expect(left, p).toEqual({ ours: [], maybe: [] });
    await shot(visitor, `03-visitor${p.replace('/', '-')}`);
    await phone(visitor, `03-visitor${p.replace('/', '-')}-phone`);
  }
});

test('a Spanish applicant’s yes reaches us as the Yes that staff and rules know', async ({ browser }) => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['es'] } });
  const page = await newPage(browser, 'es-ES');
  // One question of ours in the form, and the application itself is not sent
  await page.route('**/api/auth/application?*', async (route) => {
    const form = await (await route.fetch()).json();
    const question = { id: 'q1', label: 'Do you trade yourself?', help: null, kind: 'YES_NO', options: [] };
    await route.fulfill({ json: { ...form, questions: [{ ...question, required: true }] } });
  });
  let sent: { answers?: unknown } = {};
  await page.route('**/api/auth/register', async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 400, json: { error: 'Not sent' } });
  });
  await page.goto('/register');
  await page.getByLabel('Nombre completo').fill('Ana Prueba');
  await page.getByLabel('Correo electrónico').fill('ana@fb.test');
  await page.getByLabel('Contraseña', { exact: true }).fill('una-clave-larga-1');
  await page.getByLabel('Confirmar contraseña').fill('una-clave-larga-1');
  await page.getByRole('radio', { name: 'Sí' }).click();
  await page.getByRole('checkbox', { name: /He leído y acepto/ }).click();
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect.poll(() => sent.answers).toEqual([{ questionId: 'q1', value: 'Yes' }]);
});

test('a partner has every page of the portal in Spanish, and can go back to English', async ({ browser }) => {
  test.setTimeout(400_000);
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['es'] } });
  const seeded = process.env.WALK_SEED === '1';
  const p = seeded ? null : await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-lang' });
  const email = p?.email ?? (process.env.SEED_AFFILIATE_EMAIL as string);
  const password = p?.password ?? (process.env.SEED_AFFILIATE_PASSWORD as string);
  const was = await prisma.user.findUniqueOrThrow({ where: { email }, select: { locale: true } });
  try {
    await prisma.user.update({ where: { email }, data: { locale: 'es' } });
    const page = await newPage(browser);
    expect((await post(page, '/api/auth/sign-in/email', { email, password })).ok()).toBe(true);
    const ours: Record<string, string[]> = {};
    const maybe: Record<string, string[]> = {};
    const look = async (at: string) => {
      const l = await englishOn(page);
      if (l.ours.length) ours[at] = l.ours;
      if (l.maybe.length) maybe[at] = l.maybe;
    };
    for (const path of PAGES) {
      await page.goto(`/affiliate${path}`);
      await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => document.documentElement.lang)).toBe('es');
      const name = `04-es${path.replace('/', '-') || '-home'}`;
      await look(path || '/');
      await shot(page, name);
      await phone(page, `${name}-phone`);
      for (let i = 0; i < (await page.getByRole('tab').count()); i++) {
        await page.getByRole('tab').nth(i).click();
        await page.waitForTimeout(500);
        await look(`${path} tab ${i + 1}`);
        if (seeded) await shot(page, `${name}-tab${i + 1}`);
      }
      for (let i = 0; i < (await page.getByRole('combobox').count()); i++) {
        const box = page.getByRole('combobox').nth(i);
        if (!(await box.isVisible()) || !(await box.isEnabled())) continue;
        await box.click();
        await page.waitForTimeout(150);
        await look(`${path} list ${i + 1}`);
        await page.keyboard.press('Escape');
      }
    }
    if (process.env.WALK_DIR) console.log(JSON.stringify({ ours, maybe }, null, 1));
    expect(ours).toEqual({});

    await page.goto('/affiliate/settings');
    await page.getByLabel('Mi idioma').click();
    await page.getByRole('option', { name: 'English' }).click();
    await page.getByRole('button', { name: 'Guardar notificaciones' }).click();
    await expect(page.getByLabel('My language')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('en');
    await shot(page, '05-back-to-english');
  } finally {
    await prisma.user.update({ where: { email }, data: { locale: was.locale } });
  }
});

test('the staff address list warns before it locks anybody out, and refuses from elsewhere', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await staffPage(browser);
  await page.goto('/admin/team');
  const on = page.getByLabel('Only let staff in from these addresses');
  await on.scrollIntoViewIfNeeded();
  await shot(page, '06-address-list');
  await page.getByRole('button', { name: /Add mine/ }).click();
  await page.getByRole('textbox', { name: 'Note for address 1' }).fill('Office');
  await shot(page, '07-address-added');
  await phone(page, '07-address-added-phone');

  const yours = await page.getByRole('textbox', { name: 'Address 1', exact: true }).inputValue();
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { staffAccess: { enabled: true, addresses: [{ cidr: yours, note: 'Office' }] } },
  });
  await page.goto('/admin/team');
  await expect(page.getByLabel('Only let staff in from these addresses')).toBeChecked();
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await page.goto('/admin/team');
  await expect(page).toHaveURL(/\/login\?refused=address/);
  await expect(page.getByText(/approved addresses/)).toBeVisible();
  await shot(page, '08-refused');
  await phone(page, '08-refused-phone');
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { staffAccess: {} } });
});
