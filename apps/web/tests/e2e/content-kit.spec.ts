/**
 * The AI content kit in the browser (step 4.7, BEY-18), at 800px and on a phone: staff switch it
 * on and change a rule in every section (limits, tone, forbidden phrase, risk wording, offer, kind
 * of text, banner colours with the contrast check); a partner in Spanish has the AI write a post
 * and a banner, edits them, is stopped by a forbidden claim, copies the text and downloads the
 * banner as a PNG drawn in the browser; with approval on, staff approve and then withdraw, and the
 * partner sees why. The AI is the local simulator throughout.
 * The settings are one row per brand, so this file puts the brand's own back at the end.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const brandId = DEFAULT_BRAND_ID;
const run = randomUUID().slice(0, 6);
const SIM = process.env.AI_SIMULATOR_URL || 'http://127.0.0.1:4010/ai';
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
let before: { settings: unknown; portalLanguages: string[] };
let partner: Awaited<ReturnType<typeof createTestUser>>;
const staffIds: string[] = [];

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
        ...[...document.querySelectorAll('main')].map((m) => m.scrollWidth - m.clientWidth),
      ),
    );
    expect(wide, `${name} at ${k} is too wide`).toBeLessThanOrEqual(0);
    if (process.env.WALK_DIR)
      await page.screenshot({ path: `${process.env.WALK_DIR}/kit-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext, staffRole?: string) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'kite2e', ...(staffRole && { staffRole }) });
  staffIds.push(s.user.id);
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
  return s;
}
const sim = async (path: string, json?: unknown) =>
  (
    await fetch(`${SIM}${path}`, {
      method: json === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: json === undefined ? undefined : JSON.stringify(json),
    })
  ).json();
/** Presses a button and waits for the request it makes */
async function sending(page: Page, button: string, path: string, method: string, status = 200) {
  const answer = page.waitForResponse((r) => r.url().includes(path) && r.request().method() === method);
  await page.getByRole('button', { name: button, exact: true }).click();
  expect((await answer).status(), button).toBe(status);
}
const kit = () => prisma.contentKitSettings.findUniqueOrThrow({ where: { brandId } });

test.beforeAll(async () => {
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { portalLanguages: true },
  });
  const row = await prisma.contentKitSettings.findUnique({ where: { brandId } });
  before = { settings: row?.settings ?? null, portalLanguages: brand.portalLanguages };
  await prisma.contentKitSettings.deleteMany({ where: { brandId } });
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: ['en', 'es'] } });
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'kite2e' });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });
  await sim('/_sim/reset', {});
});

test.afterAll(async () => {
  await sim('/_sim/reset', {});
  await prisma.contentItem.deleteMany({ where: { affiliateId: partner.affiliate?.id } });
  await prisma.aiRun.deleteMany({ where: { affiliateId: partner.affiliate?.id } });
  await prisma.contentKitSettings.deleteMany({ where: { brandId } });
  if (before.settings)
    await prisma.contentKitSettings.create({ data: { brandId, settings: before.settings as object } });
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: before.portalLanguages } });
  await cleanup();
});

test.describe.configure({ mode: 'serial' });

test('staff set every part of the content kit on its screen', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(TABLET);
  await signInStaff(page.context());
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Content kit' }).click();
  await expect(page).toHaveURL(/\/admin\/content-kit/);
  await expect(page.getByTestId('kit-state')).toHaveText('Off');
  await shot(page, '01-off');

  // Rules: on, limits, a tone's Spanish name, instructions
  await page.getByRole('tab', { name: 'Rules and claims' }).click();
  await page.getByLabel('Content kit on').click();
  await page.getByLabel('Pieces a partner may make a day').fill('12');
  await page.getByLabel('AI requests a partner may make a day').fill('8');
  await page.getByLabel('Friendly in Spanish').fill('Amistoso');
  await page.getByLabel('Instructions for the AI').fill(`Keep it short ${run}`);
  await sending(page, 'Save rules', '/api/admin/content-kit/settings', 'PUT');
  await expect(page.getByTestId('kit-state')).toHaveText('On');
  // Claims: a new forbidden phrase
  await page.getByRole('button', { name: 'Add a forbidden phrase' }).click();
  const phrases = page.getByTestId('kit-forbidden');
  await phrases.last().getByRole('textbox').first().fill(`doble ${run}`);
  await phrases.last().getByRole('textbox').nth(1).fill('Hype');
  await sending(page, 'Save claims', '/api/admin/content-kit/settings', 'PUT');
  await shot(page, '02-rules');
  let s = (await kit()).settings as Record<string, any>;
  expect(s).toMatchObject({
    enabled: true,
    dailyLimit: 12,
    aiDailyLimit: 8,
    instructions: `Keep it short ${run}`,
  });
  expect(s.tones.find((t: { key: string }) => t.key === 'friendly').names).toEqual({ es: 'Amistoso' });
  expect(s.forbiddenClaims.map((f: { phrase: string }) => f.phrase)).toContain(`doble ${run}`);

  // Risk wording and offers: change the Spanish wording and the offer's code
  await page.getByRole('tab', { name: 'Risk wording and offers' }).click();
  const es = `Operar es arriesgado ${run}; las evaluaciones usan cuentas simuladas.`;
  await page.getByLabel('Risk wording 2', { exact: true }).fill(es);
  await sending(page, 'Save risk wording', '/api/admin/content-kit/settings', 'PUT');
  await page.getByLabel('Promo code').first().fill(`KIT${run}`.toUpperCase().slice(0, 12));
  await sending(page, 'Save offers', '/api/admin/content-kit/settings', 'PUT');
  await shot(page, '03-wording');

  // Kinds and banners: a shorter post on X, a colour too pale to read is refused, then a good one
  await page.getByRole('tab', { name: 'Kinds and banners' }).click();
  await page.getByLabel('Most characters for Post on X').fill('500');
  await sending(page, 'Save kinds and sizes', '/api/admin/content-kit/settings', 'PUT');
  await page.locator('#tpl-text-0').fill('#22335F');
  await expect(page.getByTestId('kit-contrast').first()).toBeVisible();
  await sending(page, 'Save templates', '/api/admin/content-kit/settings', 'PUT', 400);
  await page.locator('#tpl-text-0').fill('#FFFFFF');
  await page.locator('#tpl-accent-0').fill('#3EC1F3');
  await expect(page.getByTestId('kit-contrast')).toHaveCount(0);
  await sending(page, 'Save templates', '/api/admin/content-kit/settings', 'PUT');
  await shot(page, '04-banners');
  s = (await kit()).settings as Record<string, any>;
  expect(s.kinds.find((k: { key: string }) => k.key === 'x').maxChars).toBe(500);
  expect(s.templates[0].accent).toBe('#3EC1F3');
  expect(JSON.stringify(s.riskWordings)).toContain(es);
  const audits = await prisma.auditLog.count({
    where: { action: 'content.settings', actorId: { in: staffIds } },
  });
  expect(audits).toBe(6);
});

test('a partner makes a post and a banner in Spanish, edits and downloads them', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    viewport: TABLET,
    locale: 'es-ES',
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write'],
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const p = await context.newPage();
  expect(
    (
      await post(context, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })
    ).ok(),
  ).toBe(true);
  await p.goto('/affiliate');
  await p.getByRole('button', { name: 'Kit de contenidos' }).first().click();
  await expect(p).toHaveURL(/\/affiliate\/content-kit/);
  await expect(p.getByText('Creado hoy: 0 de 12 · IA hoy: 0 de 8')).toBeVisible();
  await shot(p, '05-partner-empty');

  // A post written by the AI, with the Spanish tone name
  await p.getByRole('combobox', { name: 'Tono' }).click();
  await p.getByRole('option', { name: 'Amistoso' }).click();
  const made = p.waitForResponse(
    (r) => r.url().endsWith('/api/affiliate/content-kit') && r.request().method() === 'POST',
  );
  await p.getByRole('button', { name: 'Escríbelo con IA' }).click();
  expect((await made).status()).toBe(201);
  const card = p.getByTestId('kit-item').first();
  await expect(card.getByText('Escrito por IA')).toBeVisible();
  await expect(card.getByRole('textbox')).toHaveValue(/Desafío de dos fases/);
  await expect(card.getByTestId('kit-fixed')).toContainText(`Operar es arriesgado ${run}`);
  await expect(card.getByTestId('kit-fixed')).toContainText(`/r/${partner.affiliate?.referralCode}`);
  // The AI got our instructions and the Spanish tone's guide, in Spanish
  const sent = (await sim('/_sim/log')).requests.at(-1);
  expect(sent.system).toContain(`Keep it short ${run}`);
  expect(sent.system).toContain('Spanish');

  // A forbidden claim cannot be saved; their own words can
  await card.getByRole('textbox').fill('Beneficio garantizado con el desafío');
  const bad = p.waitForResponse((r) => r.request().method() === 'PATCH');
  await card.getByRole('button', { name: 'Guardar' }).click();
  expect((await bad).status()).toBe(400);
  await expect(
    p.getByText('Este texto usa una afirmación no permitida: «beneficio garantizado»'),
  ).toBeVisible();
  await card.getByRole('textbox').fill('Mi propio texto sobre el desafío de dos fases.');
  const ok = p.waitForResponse((r) => r.request().method() === 'PATCH');
  await card.getByRole('button', { name: 'Guardar' }).click();
  expect((await ok).status()).toBe(200);
  const copy = p.getByTestId('kit-item').first().getByRole('button', { name: 'Copiar texto' });
  await copy.click();
  await expect(p.getByTestId('kit-item').first().getByRole('button', { name: 'Copiado' })).toBeVisible();
  const clip = await p.evaluate(() => navigator.clipboard.readText());
  expect(clip.startsWith('Mi propio texto sobre el desafío de dos fases.')).toBe(true);
  expect(clip.endsWith(`Operar es arriesgado ${run}; las evaluaciones usan cuentas simuladas.`)).toBe(true);
  await shot(p, '06-partner-post');

  // A banner, 728×90, drawn from the template, downloaded as a PNG
  await p.getByRole('combobox', { name: 'Qué' }).click();
  await p.getByRole('option', { name: 'Banner' }).click();
  await p.getByRole('combobox', { name: 'Tamaño' }).first().click();
  await p.getByRole('option', { name: '728×90' }).click();
  const madeB = p.waitForResponse(
    (r) => r.url().endsWith('/api/affiliate/content-kit') && r.request().method() === 'POST',
  );
  await p.getByRole('button', { name: 'Escríbelo con IA' }).click();
  expect((await madeB).status()).toBe(201);
  const banner = p.getByTestId('kit-item').first();
  await expect(banner.getByTestId('kit-banner')).toBeVisible();
  // The preview has loaded and been drawn (an SVG with the logo, link and wording)
  await expect
    .poll(() =>
      banner.getByTestId('kit-banner').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth),
    )
    .toBeGreaterThan(0);
  const download = p.waitForEvent('download');
  await banner.getByRole('button', { name: 'PNG' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('banner-728x90.png');
  const png = readFileSync((await file.path()) as string);
  expect(png.subarray(1, 4).toString()).toBe('PNG');
  expect(png.readUInt32BE(16)).toBe(1456);
  expect(png.readUInt32BE(20)).toBe(180);
  await shot(p, '07-partner-banner');
  await context.close();
});

test('with approval on, staff approve and then withdraw; the partner sees why', async ({ browser, page }) => {
  test.setTimeout(180_000);
  const row = await kit();
  await prisma.contentKitSettings.update({
    where: { brandId },
    data: { settings: { ...(row.settings as object), approval: true } },
  });
  const context = await browser.newContext({
    viewport: TABLET,
    locale: 'es-ES',
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const p = await context.newPage();
  await post(context, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  await p.goto('/affiliate/content-kit');
  const banner = p.getByTestId('kit-item').first();
  await expect(banner.getByRole('button', { name: 'PNG' })).toHaveCount(0);
  await banner.getByRole('button', { name: 'Enviar para aprobación' }).click();
  await expect(banner.getByTestId('kit-item-status')).toHaveText('Pendiente de aprobación');
  await shot(p, '08-partner-pending');

  // Risk approves it in the review list
  await page.setViewportSize(TABLET);
  await signInStaff(page.context(), 'risk');
  await page.goto('/admin/content-kit');
  await expect(page.getByTestId('kit-pending')).toHaveText('1');
  await page.getByTestId('kit-made').first().getByRole('button', { name: 'Open' }).click();
  const dialog = page.getByTestId('kit-detail');
  await expect(dialog.getByTestId('kit-detail-banner')).toBeVisible();
  await shot(page, '09-staff-review');
  await sending(page, 'Approve', '/api/admin/content-kit/items/', 'POST');
  await p.reload();
  await expect(p.getByTestId('kit-item').first().getByRole('button', { name: 'PNG' })).toBeVisible();
  const id = (
    await prisma.contentItem.findFirstOrThrow({
      where: { affiliateId: partner.affiliate?.id, type: 'banner' },
    })
  ).id;
  expect((await fetch(`${BASE_URL}/ck/${id}?size=728x90`)).status).toBe(200);

  // Then withdraws it with a note: it disappears from partners' sites and they see why
  await page.getByTestId('kit-made').first().getByRole('button', { name: 'Open' }).click();
  await page.getByLabel('Note for the partner (needed to reject or withdraw)').fill('La oferta cambió');
  await sending(page, 'Withdraw', '/api/admin/content-kit/items/', 'POST');
  expect((await fetch(`${BASE_URL}/ck/${id}?size=728x90`)).status).toBe(404);
  await p.reload();
  await expect(p.getByText('El equipo lo retiró: La oferta cambió')).toBeVisible();
  await expect(p.getByTestId('kit-item').first().getByRole('button', { name: 'Guardar' })).toHaveCount(0);
  await shot(p, '10-partner-withdrawn');
  await page.goto('/admin/content-kit');
  await shot(page, '11-staff-made');
  await context.close();
});
