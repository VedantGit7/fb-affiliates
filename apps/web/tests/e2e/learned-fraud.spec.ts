/**
 * The learned fraud score in the browser (step 4.15, BEY-11), at 800px and on a phone, on
 * made-up decided sales. Staff change its settings, train a model, watch it, switch it on (it
 * qualifies with the numbers they set), train another, go back to the first and switch it off;
 * the review queue shows a sale's learned score next to the rules.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { keepLearned, seedDecidedSales } from '../helpers/learned';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
let restore: () => Promise<void>;
let seeded: Awaited<ReturnType<typeof seedDecidedSales>>;
let heldEvent = '';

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
      await page.screenshot({ path: `${process.env.WALK_DIR}/lf-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'lfe2e' });
  // Its own visitor address: sign-in limits are per address
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  restore = await keepLearned();
  await prisma.learnedFraudSettings.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
  seeded = await seedDecidedSales(80, `e2e${run}`);
});

test.afterAll(async () => {
  if (heldEvent) {
    await prisma.fraudReview.deleteMany({ where: { eventId: heldEvent } });
    await prisma.platformEvent.deleteMany({ where: { id: heldEvent } });
  }
  await restore();
  await seeded.remove();
  await cleanup();
});

test('staff train, watch, switch on and go back; the queue shows the learned score', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ viewport: TABLET });
  await signInStaff(context);
  const page = await context.newPage();
  await page.goto(`${BASE_URL}/admin/fraud?view=learned`);
  const root = page.getByTestId('learned-fraud');
  await expect(root.getByText('Learned fraud score', { exact: true })).toBeVisible();
  await expect(page.getByTestId('learned-no-models')).toBeVisible();
  await expect(page.getByTestId('learned-mode-off')).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'start');

  // Settings: staff numbers, one signal less
  await page.getByLabel('Points it adds at most').fill('30');
  await page.getByLabel('Confirmed sales needed').fill('30');
  await page.getByLabel('Cleared sales needed').fill('30');
  await page.getByLabel('Share of the partner’s earlier sales staff rejected').uncheck();
  await page.getByTestId('learned-save').click();
  await expect(page.getByText('Settings saved').last()).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Points it adds at most')).toHaveValue('30');
  await expect(page.getByLabel('Share of the partner’s earlier sales staff rejected')).not.toBeChecked();
  await expect(page.getByTestId('learned-counts')).toContainText(
    'switching on needs a model trained on 30 and 30',
  );

  // Train: model 1 scores sales straight away (it is not on)
  await page.getByTestId('learned-train').click();
  await expect(page.getByText('A new model was trained')).toBeVisible({ timeout: 60_000 });
  const models = page.getByTestId('learned-model');
  await expect(models).toHaveCount(1);
  await expect(models.first()).toContainText('Model 1');
  await expect(models.first().getByTestId('learned-active')).toBeVisible();
  await expect(models.first()).toContainText('Can be switched on');
  await expect(models.first()).not.toContainText('earlier sales staff rejected');

  // Watching, then on
  await page.getByTestId('learned-mode-watch').click();
  await expect(page.getByTestId('learned-mode-text')).toContainText('It changes nothing');
  await page.getByTestId('learned-mode-on').click();
  await expect(page.getByTestId('learned-mode-text')).toContainText('never rejects a sale');
  await shot(page, 'on');

  // While on, a new model waits; staff choose it, then go back to the first
  await page.getByTestId('learned-train').click();
  await expect(models).toHaveCount(2, { timeout: 60_000 });
  await expect(models.first()).toContainText('Model 2');
  await expect(models.nth(1).getByTestId('learned-active')).toBeVisible();
  await models.first().getByTestId('learned-use').click();
  await expect(page.getByText('Model 2 now scores sales')).toBeVisible();
  await expect(models.nth(1).getByTestId('learned-use')).toHaveText('Go back to this model');
  await models.nth(1).getByTestId('learned-use').click();
  await expect(page.getByText('Model 1 now scores sales')).toBeVisible();
  await expect(models.nth(1).getByTestId('learned-active')).toBeVisible();

  // Stricter numbers: it no longer qualifies; off is always allowed
  await page.getByLabel('Confirmed sales needed').fill('5000');
  await page.getByTestId('learned-save').click();
  await expect(page.getByText('Settings saved').last()).toBeVisible();
  await expect(models.first()).toContainText('Watching only');
  await page.getByTestId('learned-mode-off').click();
  await expect(page.getByTestId('learned-mode-off')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('learned-mode-on').click();
  await expect(page.getByText(/cannot be switched on yet: .*5000 are needed/)).toBeVisible();
  await page.getByTestId('learned-mode-watch').click();
  await expect(page.getByTestId('learned-not-yet')).toContainText('5000 are needed');
  await shot(page, 'models');

  const audit = await prisma.auditLog.findMany({
    where: { action: { startsWith: 'fraud.learned_' }, createdAt: { gte: new Date(Date.now() - 300_000) } },
    select: { action: true },
  });
  expect(new Set(audit.map((a) => a.action))).toEqual(
    new Set([
      'fraud.learned_settings_changed',
      'fraud.learned_trained',
      'fraud.learned_mode_changed',
      'fraud.learned_model_used',
    ]),
  );

  // The review queue: a held sale shows its learned score and reasons next to the rules
  const model = await prisma.fraudModel.findFirstOrThrow({
    where: { brandId: DEFAULT_BRAND_ID, version: 1 },
    orderBy: { createdAt: 'desc' },
  });
  const ev = await prisma.platformEvent.create({
    data: {
      source: `learned_e2e${run}`,
      type: 'PURCHASE',
      externalId: `held-${run}`,
      affiliateId: seeded.affiliates[0] as string,
      occurredAt: new Date(),
      status: 'PROCESSED',
      amountCents: 19_900,
      currency: 'USD',
      netBaseCents: 19_900,
      riskScore: 27,
      riskReasons: [
        {
          key: 'learned',
          label: 'Learned fraud score',
          points: 27,
          detail: 'Scored 91 of 100 (model 1): made up',
        },
      ],
      reviewStatus: 'PENDING',
      learnedScore: 91,
      learnedReasons: [
        { input: 'click_to_sale', raises: true, text: 'Bought 3 minutes after the click' },
        { input: 'partner_age', raises: true, text: 'The partner joined 3 days before' },
      ],
      learnedModelId: model.id,
    },
  });
  heldEvent = ev.id;
  await prisma.fraudReview.create({
    data: {
      eventId: ev.id,
      affiliateId: seeded.affiliates[0] as string,
      score: 27,
      heldFor: 'learned',
      threshold: 85,
      reasons: [
        {
          key: 'learned',
          label: 'Learned fraud score',
          points: 27,
          detail: 'Scored 91 of 100 (model 1): made up',
        },
      ],
    },
  });
  await page.goto(`${BASE_URL}/admin/fraud`);
  const card = page.getByTestId('review-learned').filter({ hasText: 'Learned score 91' });
  await expect(card).toBeVisible();
  await expect(card).toContainText('on: +27 points');
  await expect(card).toContainText('Bought 3 minutes after the click');
  await expect(page.getByText('learned score from 85').first()).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await shot(page, 'queue');
  await context.close();
});
