/**
 * Customer quality rules in the browser at 800px (SPEC DRM-1; OPEN-ITEMS 4.2): staff add a rule;
 * a matching sale waits out its window (shown under "Customer check running"); one that failed its
 * check is rejected with a message for the partner; the partner sees both on their Traders page,
 * with why, and is notified. Set WALK_DIR to keep a screenshot of each screen.
 *
 * The rule only matches customers from Antarctica (AQ), which no other test uses; the window is
 * ended by calling the worker's job with a later clock.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent, settleQualityHolds } from '@fb/ingest';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const source = `qualitye2e_${run}`;
const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
const H = 3_600_000;
const t0 = Date.now();
let planId = '';
let n = 0;
const ruleName = `Quick refunds ${run}`;

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (process.env.WALK_DIR) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
  }
}

const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });

async function newPage(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  return context.newPage();
}

async function sale(code: string, opts: { at: Date; refundCents?: number }) {
  const trader = { externalId: `tr-${run}-${++n}`, email: `c${n}-${run}@example.org`, country: 'AQ' };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${run}-${n}`,
      occurredAt: new Date(opts.at.getTime() - H),
      trader,
      attribution: { referralCode: code },
      raw: {},
    },
    ctx,
  );
  const order = `o-${run}-${n}`;
  const r = await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: order,
      orderId: order,
      occurredAt: opts.at,
      trader,
      amountCents: 30_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
  );
  if (opts.refundCents)
    await ingestEvent(
      prisma,
      {
        type: 'REFUND',
        externalId: `rf-${run}-${n}`,
        orderId: order,
        occurredAt: new Date(opts.at.getTime() + H),
        trader,
        amountCents: opts.refundCents,
        currency: 'USD',
        raw: {},
      },
      ctx,
    );
  return { eventId: r.eventId, trader: trader.externalId };
}

test.afterAll(async () => {
  await prisma.qualityRule.deleteMany({ where: { name: ruleName } });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
  if (planId) {
    await prisma.planAssignment.deleteMany({ where: { planId } });
    await prisma.commissionPlan.delete({ where: { id: planId } });
  }
});

test('staff add a quality rule and reject a failed sale; the partner sees why', async ({ browser }) => {
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'risk', prefix: 'e2e-quality' });
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-qualityp' });
  if (!p.affiliate) throw new Error('no affiliate');
  planId = (
    await prisma.commissionPlan.create({
      data: {
        name: `E2E quality ${run}`,
        type: 'REVSHARE',
        revSharePercent: 10,
        revShareScope: 'ALL_PURCHASES',
      },
    })
  ).id;
  await prisma.planAssignment.create({
    data: { planId, affiliateId: p.affiliate.id, effectiveFrom: new Date('2026-01-01') },
  });

  // Staff sign in (2FA) and add the rule on the Customer quality rules tab
  const page = await newPage(browser);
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
  await page.goto(`${BASE_URL}/admin/fraud`);
  await expect(page.getByRole('heading', { name: 'Sale review' })).toBeVisible();
  await page.getByRole('tab', { name: 'Customer quality rules' }).click();
  await page.getByRole('button', { name: 'Add a rule' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(ruleName);
  await dialog.getByLabel('Window', { exact: true }).fill('2');
  await dialog.getByRole('combobox', { name: 'Window unit' }).click();
  await page.getByRole('option', { name: 'days' }).click();
  await dialog.getByLabel('Fails when refunded (%)').fill('50');
  await dialog.getByLabel('Only customers from').fill('aq');
  await dialog.getByLabel('Challenges').check();
  await shot(page, 'staff-quality-rule-dialog');
  await dialog.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.getByText('Rule added').last()).toBeVisible();
  const card = page.getByTestId('quality-rule').filter({ hasText: ruleName });
  await expect(card.getByTestId('quality-rule-text')).toHaveText(
    'First purchases of challenges from AQ wait 2 days; sent to review if refunded 50% or more',
  );
  await shot(page, 'staff-quality-rules');

  // Products: the sales are challenges only if the product says so; the rule then needs them
  const rule = await prisma.qualityRule.findFirstOrThrow({ where: { name: ruleName } });
  expect(rule.productTypes).toEqual(['CHALLENGE']);
  await prisma.qualityRule.update({ where: { id: rule.id }, data: { productTypes: [] } });

  // Two sales: one refunded inside its window, one still waiting
  const failed = await sale(p.affiliate.referralCode, { at: new Date(t0 - 10 * H), refundCents: 20_000 });
  const waiting = await sale(p.affiliate.referralCode, { at: new Date(t0 - H) });
  await settleQualityHolds(prisma, { now: new Date(t0 + 40 * H) });
  expect(await prisma.fraudReview.findUniqueOrThrow({ where: { eventId: failed.eventId } })).toMatchObject({
    status: 'PENDING',
    heldFor: 'quality',
  });

  // The waiting one is under "Customer check running", with when its window ends
  await page.goto(`${BASE_URL}/admin/fraud?affiliateId=${p.affiliate.id}`);
  await page.getByRole('tab', { name: 'Review queue' }).click();
  await page.getByRole('button', { name: /^Customer check running/ }).click();
  const w = page.getByTestId('review').filter({ hasText: waiting.trader });
  await expect(w.getByTestId('review-quality')).toContainText('window ends');
  await expect(w.getByTestId('review-rules')).toContainText(ruleName);
  await shot(page, 'staff-quality-waiting');

  // The failed one is to decide, with what was found; reject it with a message for the partner
  await page.getByRole('button', { name: /^To decide/ }).click();
  await page.getByRole('button', { name: 'Customer quality' }).click();
  const f = page.getByTestId('review').filter({ hasText: failed.trader });
  await expect(f.getByTestId('review-reasons')).toContainText('Failed');
  await expect(f.getByTestId('review-reasons')).toContainText('66.67% of the sale refunded');
  await expect(f.getByTestId('review-earns')).toHaveText(
    'Earns the partner $30.00 if approved, less the share of the $200.00 refunded since',
  );
  await shot(page, 'staff-quality-failed');
  await f.getByRole('button', { name: 'Reject' }).click();
  const reject = page.getByRole('dialog');
  await reject.getByLabel('Why (for staff)').fill('Refunded most of it within the hour');
  await reject.getByLabel('What the partner is told').fill('The customer refunded most of this purchase.');
  await shot(page, 'staff-quality-reject-dialog');
  await reject.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText('Rejected 1 sale')).toBeVisible();
  await page.getByRole('button', { name: /^Rejected/ }).click();
  await expect(
    page.getByTestId('review').filter({ hasText: failed.trader }).getByTestId('review-partner-note'),
  ).toHaveText('Partner told: The customer refunded most of this purchase.');
  await shot(page, 'staff-quality-rejected');

  // The partner sees both on their Traders page, and the notification
  const pp = await newPage(browser);
  expect((await post(pp, '/api/auth/sign-in/email', { email: p.email, password: p.password })).ok()).toBe(
    true,
  );
  await pp.goto(`${BASE_URL}/affiliate/traders`);
  const held = pp.getByTestId('held-sales');
  await expect(held).toContainText('1 sale in a customer check · 1 sale rejected in the last 180 days');
  const rejected = held.getByTestId('held-sale').filter({ hasText: 'Rejected' });
  await expect(rejected.getByTestId('held-sale-message')).toHaveText(
    'The customer refunded most of this purchase.',
  );
  const checking = held.getByTestId('held-sale').filter({ hasText: 'Customer check' });
  await expect(checking).toContainText('Check ends');
  await expect(checking.getByTestId('held-sale-message')).toContainText(
    "We check new customers' first purchases for 2 days",
  );
  await expect(pp.getByTestId('in-review').first()).toBeVisible();
  await shot(pp, 'partner-held-sales');
  expect(
    await prisma.notification.count({
      where: {
        userId: p.user.id,
        kind: 'partner.sale_rejected',
        body: 'The customer refunded most of this purchase.',
      },
    }),
  ).toBe(1);
});
