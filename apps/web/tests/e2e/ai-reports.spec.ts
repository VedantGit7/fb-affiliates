/**
 * AI reports in the browser (step 4.6, AI-1, AI-2), at 800px and on a phone: staff change every
 * setting on its screen and see the new value where it is used (the model and instructions the AI
 * gets, the price, the limit, who may ask), ask a question, see a wrong answer held back, set up a
 * summary with its figures, tone, length and recipients, run it, change it, read its history,
 * pause and remove it. A partner asks in Spanish from their reports page, and loses the box when
 * questions to partners are switched off. The AI is the local simulator throughout.
 * The settings are one row per brand, so this file puts the brand's own back at the end.
 */
import { randomUUID } from 'node:crypto';
import { type AiSettings, DEFAULT_BRAND_ID } from '@fb/db';
import { refreshDailyStats } from '@fb/stats';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const brandId = DEFAULT_BRAND_ID;
const run = randomUUID().slice(0, 6);
const SIM = process.env.AI_SIMULATOR_URL || 'http://127.0.0.1:4010/ai';
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
const QUESTION = 'Which country brought the most clicks in the last 30 days?';
let before: { settings: AiSettings | null; portalLanguages: string[] };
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
      await page.screenshot({ path: `${process.env.WALK_DIR}/ai-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext, staffRole?: string) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'aie2e', ...(staffRole && { staffRole }) });
  staffIds.push(s.user.id);
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
  return s;
}
async function pick(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
const sim = async (path: string, json?: unknown) =>
  (
    await fetch(`${SIM}${path}`, {
      method: json === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: json === undefined ? undefined : JSON.stringify(json),
    })
  ).json();
const lastSent = async (): Promise<{ model: string; system: string; user: string }> =>
  (await sim('/_sim/log')).requests.at(-1);
/** Presses a button and waits for the request it makes */
async function sending(page: Page, button: string, path: string, method: string, status = 200) {
  const answer = page.waitForResponse((r) => r.url().includes(path) && r.request().method() === method);
  await page.getByRole('button', { name: button, exact: true }).click();
  expect((await answer).status(), button).toBe(status);
}

test.beforeAll(async () => {
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { portalLanguages: true },
  });
  before = {
    settings: await prisma.aiSettings.findUnique({ where: { brandId } }),
    portalLanguages: brand.portalLanguages,
  };
  await prisma.aiSettings.deleteMany({ where: { brandId } });
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: ['es'] } });
  partner = await createTestUser({ role: 'AFFILIATE', prefix: 'aie2e' });
  const affiliateId = partner.affiliate?.id as string;
  const t = new Date(Date.now() - 3_600_000);
  await prisma.click.createMany({
    data: [
      ...Array.from({ length: 3 }, () => ({ affiliateId, country: 'DE', createdAt: t })),
      ...Array.from({ length: 2 }, () => ({ affiliateId, country: 'ES', createdAt: t })),
    ],
  });
  const day = (d: Date) => d.toISOString().slice(0, 10);
  await refreshDailyStats(prisma, {
    range: {
      from: day(new Date(Date.now() - 2 * 86_400_000)),
      to: day(new Date(Date.now() + 2 * 86_400_000)),
    },
  });
  await sim('/_sim/reset', {});
});

test.afterAll(async () => {
  await sim('/_sim/reset', {});
  await prisma.emailMessage.deleteMany({ where: { kind: 'ai_summary', userId: { in: staffIds } } });
  await prisma.aiRun.deleteMany({
    where: { OR: [{ userId: { in: staffIds } }, { affiliateId: partner.affiliate?.id }] },
  });
  await prisma.aiRun.deleteMany({ where: { summary: { ownerId: { in: staffIds } } } });
  await prisma.aiSummary.deleteMany({ where: { ownerId: { in: staffIds } } });
  await prisma.click.deleteMany({ where: { affiliateId: partner.affiliate?.id } });
  await prisma.aiSettings.deleteMany({ where: { brandId } });
  if (before.settings) await prisma.aiSettings.create({ data: before.settings });
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: before.portalLanguages } });
  await cleanup();
});

test('staff change every AI setting, ask, and run a summary they set up', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(TABLET);
  const admin = await signInStaff(page.context());
  await page.goto('/admin');
  await page.getByRole('button', { name: 'AI reports' }).click();
  await expect(page).toHaveURL(/\/admin\/ai/);
  await expect(page.getByTestId('ai-state')).toHaveText('Off');
  await expect(page.getByText('AI reports are off: nothing is sent to the AI.')).toBeVisible();
  await shot(page, '01-off');

  // Settings: on, a cheaper model (its prices fill in), our instructions, partners may ask, a higher limit
  await page.getByRole('tab', { name: 'Settings' }).click();
  await sending(page, 'Switch on', '/api/admin/ai/settings', 'PUT');
  await expect(page.getByTestId('ai-state')).toHaveText('On');
  await page.getByLabel('Model').fill('claude-haiku-5-5');
  await expect(page.getByLabel('Price of input, $ per million tokens')).toHaveValue('0.1');
  await expect(page.getByLabel('Price of output, $ per million tokens')).toHaveValue('0.5');
  await page.getByLabel('Instructions given to the AI').fill(`Call challenges evaluations ${run}`);
  await page.getByRole('switch', { name: 'Partners may ask questions', exact: true }).click();
  await page.getByLabel('Limit a month, $').fill('80');
  await page.getByRole('button', { name: 'Save settings' }).click();
  // A higher limit is shown before it is saved
  const confirm = page.getByRole('dialog');
  await expect(confirm.getByText('Raise the monthly limit?')).toBeVisible();
  await expect(confirm.getByText(/\$80\.00 a month, \$30\.00 more than now/)).toBeVisible();
  await shot(page, '02-raise-limit');
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/admin/ai/settings') && r.request().method() === 'PUT',
  );
  await confirm.getByRole('button', { name: 'Raise and save' }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByTestId('ai-spent')).toContainText('of $80.00');
  await expect(page.getByText('This check cannot be switched off.', { exact: false })).toBeVisible();
  await shot(page, '03-settings');
  expect(await prisma.aiSettings.findUniqueOrThrow({ where: { brandId } })).toMatchObject({
    enabled: true,
    model: 'claude-haiku-5-5',
    inputPriceCents: 10,
    outputPriceCents: 50,
    monthlyLimitCents: 8000,
    partnerQuestions: true,
    instructions: `Call challenges evaluations ${run}`,
  });
  expect(await prisma.auditLog.count({ where: { action: 'ai.settings', actorId: admin.user.id } })).toBe(2);

  // Ask: the answer, where it comes from, its figures and the rows it used; the model and instructions are used
  await page.getByRole('tab', { name: 'Ask' }).click();
  await page.getByLabel('Your question').fill(QUESTION);
  await sending(page, 'Ask', '/api/admin/ai/ask', 'POST');
  await expect(page.getByTestId('ai-answer')).toContainText('Last 30 days');
  await expect(page.getByTestId('ai-source')).toContainText('From the report Countries');
  await expect(page.getByTestId('ai-rows').getByRole('cell', { name: 'R1', exact: true })).toBeVisible();
  const sent = await lastSent();
  expect(sent.model).toBe('claude-haiku-5-5');
  expect(sent.system).toContain(`Call challenges evaluations ${run}`);
  expect(sent.user).not.toContain(partner.email);
  await shot(page, '04-answer');

  // A made-up wrong number is held back, and staff see why
  await sim('/_sim/next', {});
  await sim('/_sim/next', { text: 'Germany brought 987,654,321 clicks [R1].' });
  await sending(page, 'Ask', '/api/admin/ai/ask', 'POST');
  await expect(page.getByTestId('ai-held')).toContainText('These numbers are not in the report: 987,654,321');
  await expect(page.getByTestId('ai-answer')).toHaveCount(0);
  await shot(page, '05-held-back');

  // Summaries: report, period, figures, tone, length, instructions, schedule and recipients
  await page.getByRole('tab', { name: 'Summaries' }).click();
  await expect(page.getByText('No summaries yet.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'New summary' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Countries ${run}`);
  await pick(page, 'Report', 'Countries');
  await pick(page, 'Period', 'Last 30 days');
  await dialog.getByRole('checkbox', { name: 'Clicks', exact: true }).click();
  await dialog.getByRole('checkbox', { name: 'Sign-ups', exact: true }).click();
  await pick(page, 'Tone', 'Formal');
  await pick(page, 'Length', 'Long (two or three paragraphs)');
  await dialog.getByLabel('Instructions for this summary').fill(`Start with Spain ${run}`);
  await pick(page, 'Day', 'Tuesday');
  await pick(page, 'Hour (UTC)', '07:00');
  await dialog.getByRole('checkbox', { name: new RegExp(admin.email) }).click();
  await shot(page, '06-new-summary');
  await sending(page, 'Add summary', '/api/admin/ai/summaries', 'POST', 201);
  const card = page.getByTestId('ai-summary').filter({ hasText: `Countries ${run}` });
  await expect(card).toContainText('Weekly on Tuesday at 07:00 UTC');
  await expect(card).toContainText('Formal, long');
  const s = await prisma.aiSummary.findFirstOrThrow({ where: { name: `Countries ${run}` } });
  expect(s).toMatchObject({
    report: 'countries',
    period: '30d',
    measures: ['clicks', 'signups'],
    tone: 'formal',
    length: 'long',
    dayOfPeriod: 2,
    hourUtc: 7,
    recipientIds: [admin.user.id],
  });

  // Run now: written with those settings, checked and emailed
  await sim('/_sim/reset', {});
  await sending(page, 'Run now', `/api/admin/ai/summaries/${s.id}/run`, 'POST');
  await expect(card.getByTestId('ai-status')).toHaveText('sent');
  const summarySent = await lastSent();
  expect(summarySent.system).toMatch(/formal/i);
  expect(summarySent.system).toContain('Write two or three short paragraphs.');
  expect(summarySent.system).toContain(`Start with Spain ${run}`);
  expect(JSON.parse(summarySent.user).data.figures.map((f: { key: string }) => f.key)).toEqual([
    'clicks',
    'signups',
  ]);
  const mail = await prisma.emailMessage.findFirstOrThrow({
    where: { kind: 'ai_summary', userId: admin.user.id },
  });
  expect(mail.toEmail).toBe(admin.email);
  await shot(page, '07-summary-sent');

  // Change it: friendly and short, used on the next run
  await card.getByRole('button', { name: `Change Countries ${run}` }).click();
  await pick(page, 'Tone', 'Friendly');
  await pick(page, 'Length', 'Short (2–3 sentences)');
  await sending(page, 'Save changes', `/api/admin/ai/summaries/${s.id}`, 'PATCH');
  await expect(card).toContainText('Friendly, short');
  await sending(page, 'Run now', `/api/admin/ai/summaries/${s.id}/run`, 'POST');
  expect((await lastSent()).system).toContain('Write two or three sentences.');

  // Its history: what was sent, what came back, each number checked, the cost
  await card.getByRole('button', { name: 'Runs' }).click();
  await expect(page).toHaveURL(/tab=history&summary=/);
  const runs = page.getByTestId('ai-run');
  await expect(runs).toHaveCount(2);
  await runs.first().getByRole('button').first().click();
  const details = page.getByTestId('ai-run-details');
  await expect(details.getByText(/Sent to 1 person/)).toBeVisible();
  await expect(details.getByText(/What was sent: Countries, Last 30 days/)).toBeVisible();
  await expect(details.getByTestId('ai-checks').locator('li').first()).toBeVisible();
  await expect(details.getByText(/claude-haiku-5-5/)).toBeVisible();
  await shot(page, '08-history');
  // All requests: the held-back question shows the AI's text, never shown or sent
  await page.getByRole('tab', { name: 'History' }).click();
  await page.goto('/admin/ai?tab=history');
  await page.getByRole('button', { name: 'Questions' }).click();
  const held = page.getByTestId('ai-run').filter({ hasText: 'blocked' }).first();
  await held.getByRole('button').first().click();
  await expect(held.getByText('The AI’s text (held back, never shown or sent)')).toBeVisible();
  await shot(page, '09-history-held');

  // Pause and remove (kept as archived, since it has run)
  await page.goto('/admin/ai?tab=summaries');
  await sending(page, 'Pause', `/api/admin/ai/summaries/${s.id}`, 'PATCH');
  await expect(card.getByText('Paused')).toBeVisible();
  await card.getByRole('button', { name: `Remove Countries ${run}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(card).toHaveCount(0);
  expect((await prisma.aiSummary.findUniqueOrThrow({ where: { id: s.id } })).archivedAt).not.toBeNull();

  // The monthly limit stops a question before anything is sent
  await prisma.aiSettings.update({ where: { brandId }, data: { monthlyLimitCents: 0 } });
  await page.goto('/admin/ai?tab=ask');
  const count = (await sim('/_sim/log')).requests.length;
  await page.getByLabel('Your question').fill(QUESTION);
  await sending(page, 'Ask', '/api/admin/ai/ask', 'POST');
  await expect(page.getByTestId('ai-held')).toContainText('spending limit');
  expect((await sim('/_sim/log')).requests.length).toBe(count);
  await prisma.aiSettings.update({ where: { brandId }, data: { monthlyLimitCents: 8000 } });
});

test('an analyst may ask but not change settings, and marketing has no AI reports', async ({ browser }) => {
  const analyst = await browser.newContext({
    viewport: TABLET,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const p = await analyst.newPage();
  await signInStaff(analyst, 'analyst');
  await p.goto('/admin/ai?tab=settings');
  await expect(p.getByLabel('Model')).toBeDisabled();
  await expect(p.getByRole('button', { name: 'Save settings' })).toHaveCount(0);
  await expect(p.getByRole('tab', { name: 'Ask' })).toBeVisible();
  await p.goto('/admin/ai?tab=summaries');
  await expect(p.getByRole('button', { name: 'New summary' })).toHaveCount(0);
  await analyst.close();
  const marketing = await browser.newContext({
    viewport: TABLET,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const m = await marketing.newPage();
  await signInStaff(marketing, 'marketing');
  await m.goto('/admin');
  await expect(m.getByRole('button', { name: 'AI reports' })).toHaveCount(0);
  await marketing.close();
});

test('a partner asks about their own results in Spanish, until questions to partners are closed', async ({
  browser,
}) => {
  await prisma.aiSettings.upsert({
    where: { brandId },
    create: { brandId, enabled: true, partnerQuestions: true },
    update: { enabled: true, partnerQuestions: true, monthlyLimitCents: 8000 },
  });
  await prisma.user.update({ where: { id: partner.user.id }, data: { locale: 'es' } });
  const context = await browser.newContext({
    viewport: TABLET,
    locale: 'es-ES',
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const p = await context.newPage();
  expect(
    (
      await post(context, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })
    ).ok(),
  ).toBe(true);
  await p.goto('/affiliate/reports');
  const box = p.getByTestId('ask-ai');
  await expect(box.getByText('Pregunta sobre tus resultados')).toBeVisible();
  await sim('/_sim/reset', {});
  const answer = p.waitForResponse(
    (r) => r.url().endsWith('/api/affiliate/ai') && r.request().method() === 'POST',
  );
  await box.getByRole('button', { name: '¿Cómo cambiaron mis ventas en los últimos 30 días?' }).click();
  expect((await answer).status()).toBe(200);
  await expect(box.getByTestId('ai-answer')).toBeVisible();
  await expect(box.getByText('Filas que usó la respuesta')).toBeVisible();
  // Only the partner's own report reached the AI, asked to answer in Spanish
  const sent = await lastSent();
  expect(sent.system).toContain('Spanish');
  expect(JSON.parse(sent.user).data.figures.find((f: { key: string }) => f.key === 'clicks').display).toBe(
    '5',
  );
  await shot(p, '10-partner-es');
  // A wrong answer: the partner gets a plain message and no reason
  await sim('/_sim/next', {});
  await sim('/_sim/next', { text: 'Tuviste 4.444 clics [R1].' });
  await box.getByLabel('Tu pregunta').fill('¿Cuántos clics tuve?');
  await box.getByRole('button', { name: 'Preguntar', exact: true }).click();
  await expect(box.getByTestId('ai-held')).toContainText('no coincidía con tu informe');
  await shot(p, '11-partner-held');
  await prisma.aiSettings.update({ where: { brandId }, data: { partnerQuestions: false } });
  await p.reload();
  await expect(p.getByText(/Data as of|Datos a/)).toBeVisible();
  await expect(p.getByTestId('ask-ai')).toHaveCount(0);
  await context.close();
});
