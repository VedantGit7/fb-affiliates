/**
 * Plan engine v3 in the browser (SPEC COM-10, COM-11, COM-15, BEY-13, MTR-7): staff make a tiered
 * plan with a condition group, a boost and a bounty for one partner, try the simulator, raise the
 * rate and recalculate; the partner sees the offers with a ticking countdown and their tier.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';
import { pickPartner } from '../helpers/ui';

const run = randomBytes(3).toString('hex');
const source = `e2e3_${run}`;
const name = `E2E tiered ${run}`;
const boost = `E2E boost ${run}`;
const bounty = `E2E bounty ${run}`;
let affiliateId = '';

const post = (page: Page, path: string, data: unknown, method = 'POST') =>
  page.request.fetch(`${BASE_URL}${path}`, { method, data, headers: { origin: BASE_URL } });

test.afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  if (affiliateId) await prisma.commission.deleteMany({ where: { affiliateId } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.promotion.deleteMany({ where: { name: { in: [boost, bounty] } } });
  if (affiliateId) await prisma.recalculationRun.deleteMany({ where: { affiliateId } });
  const plan = await prisma.commissionPlan.findFirst({ where: { name } });
  if (plan) {
    await prisma.planAssignment.deleteMany({ where: { planId: plan.id } });
    await prisma.commissionPlan.delete({ where: { id: plan.id } });
  }
  await cleanup();
});

test('staff set up tiers, conditions, a boost and a bounty, simulate and recalculate; the partner sees them', async ({
  page,
  browser,
}) => {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-v3' });
  const partner = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-v3p' });
  if (!partner.affiliate) throw new Error('no affiliate');
  affiliateId = partner.affiliate.id;
  const code = partner.affiliate.referralCode;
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

  // A RevShare plan: 15%, 20% from 2 first purchases a month, and a condition group
  await page.goto(`${BASE_URL}/admin/plans`);
  await page.getByRole('button', { name: 'New plan' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('combobox', { name: 'Plan type' }).click();
  await page.getByRole('option', { name: /^RevShare/ }).click();
  await dialog.getByLabel('RevShare %').fill('15');
  await dialog.getByRole('combobox', { name: 'RevShare scope' }).click();
  await page.getByRole('option', { name: /^All purchases/ }).click();

  await dialog.getByRole('button', { name: 'Add condition group' }).click();
  const group = dialog.getByTestId('condition-group');
  await group.getByRole('combobox', { name: 'Group match' }).click();
  await page.getByRole('option', { name: 'any of these' }).click();
  await group.getByRole('button', { name: 'Add condition' }).click();
  await expect(group.getByTestId('kpi-rule')).toHaveCount(2);

  const tiers = dialog.getByTestId('tiers');
  await tiers.getByLabel('Use tiered rates').check();
  await tiers.getByLabel('Tier threshold').fill('2');
  await tiers.getByLabel('Tier RevShare').fill('20');
  await dialog.getByRole('button', { name: 'Create plan' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText(
    '15% of all purchases · 1 retroactive tier per month, 2 conditions',
  );
  const plan = await prisma.commissionPlan.findFirstOrThrow({ where: { name } });
  expect(plan.tiers).toMatchObject({
    kpi: 'firstPurchases',
    period: 'MONTH',
    mode: 'RETROACTIVE',
    levels: [{ from: 2, revSharePercent: '20' }],
  });
  expect(plan.qualification).toMatchObject({ conditions: [{ match: 'ANY', appliesTo: [] }] });
  await prisma.planAssignment.create({
    data: { planId: plan.id, affiliateId, effectiveFrom: new Date('2026-01-01') },
  });

  // A boost and a bounty for this partner only
  await page.goto(`${BASE_URL}/admin/promotions`);
  await page.getByRole('button', { name: 'New boost' }).click();
  const b = page.getByRole('dialog');
  await b.getByLabel('Name (partners see it)').fill(boost);
  await b.getByLabel('Extra RevShare points (%)').fill('5');
  await b.getByLabel('Partners (referral codes, comma separated)').fill(code);
  await b.getByRole('button', { name: 'Create boost' }).click();
  await expect(b).toBeHidden();
  await page.getByRole('button', { name: 'New bounty' }).click();
  await b.getByLabel('Name (partners see it)').fill(bounty);
  await b.getByLabel('Target').fill('3');
  await b.getByLabel(/^Bounty \(/).fill('100');
  await b.getByLabel('Partners (referral codes, comma separated)').fill(code);
  await b.getByRole('button', { name: 'Create bounty' }).click();
  await expect(b).toBeHidden();
  await expect(page.getByRole('row').filter({ hasText: boost })).toContainText('+5% RevShare');
  await expect(page.getByRole('row').filter({ hasText: bounty })).toContainText('Running');

  // Two sales today, made while the boost runs
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  // After both promotions started: their start is the minute the dialog opened, rounded down, so
  // "a second ago" could fall before it when the dialog opened in a minute's first seconds
  const started = await prisma.promotion.findMany({ where: { name: { in: [boost, bounty] } } });
  const after = Math.max(...started.map((x) => x.startsAt.getTime()));
  for (const [i, cents] of [10_000, 20_000].entries()) {
    const trader = { externalId: `tr-${run}-${i}` };
    const when = new Date(Math.min(after + 1 + i, Date.now() - 2 + i));
    await ingestEvent(
      prisma,
      {
        type: 'SIGNUP',
        externalId: `su-${run}-${i}`,
        occurredAt: when,
        trader,
        attribution: { referralCode: code },
        raw: {},
      },
      ctx,
    );
    await ingestEvent(
      prisma,
      {
        type: 'PURCHASE',
        externalId: `o-${run}-${i}`,
        occurredAt: when,
        trader,
        amountCents: cents,
        currency: 'USD',
        raw: {},
      },
      ctx,
    );
  }

  // The simulator: a $200 sale now, at the tier reached (2 first purchases this month)
  await page.goto(`${BASE_URL}/admin/plans`);
  await page.getByRole('tab', { name: 'Simulator' }).click();
  await pickPartner(page, 'Partner', code, code);
  await page.getByLabel(/^Net sale/).fill('200');
  await page.getByRole('button', { name: 'Simulate' }).click();
  const level = page.getByTestId('sim-level-0');
  await expect(level).toContainText(name);
  // RevShare $30 now, $40 at tier 1, plus a $10 boost
  await expect(level.getByTestId('sim-total')).toHaveText('$50.00');
  await expect(level.getByTestId('sim-tier')).toContainText('tier 1');

  // The rate goes up: recalculate this partner from the start of the month
  expect((await post(page, `/api/admin/plans/${plan.id}`, { revSharePercent: 18 }, 'PATCH')).ok()).toBe(true);
  await page.goto(`${BASE_URL}/admin/recalculations`);
  await page.getByLabel('One partner (optional)').fill(code);
  await page.getByRole('button', { name: 'Preview' }).click();
  const result = page.getByTestId('recalc-run');
  await expect(result).toContainText('Preview: 2 changes');
  await expect(result.getByTestId('recalc-delta')).toHaveText('+$9.00');
  page.once('dialog', (d) => d.accept());
  await result.getByRole('button', { name: 'Apply' }).click();
  await expect(result).toContainText('Applied: 2 changes');
  expect(await prisma.commission.count({ where: { affiliateId, revision: 1 } })).toBe(2);

  // The partner's dashboard: both offers with a countdown, and the tier reached
  const partnerContext = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const pp = await partnerContext.newPage();
  expect(
    (await post(pp, '/api/auth/sign-in/email', { email: partner.email, password: partner.password })).ok(),
  ).toBe(true);
  await pp.goto(`${BASE_URL}/affiliate`);
  const offers = pp.getByTestId('offers');
  await expect(offers).toContainText(boost);
  await expect(offers).toContainText('+5% RevShare on your sales');
  await expect(offers).toContainText(bounty);
  await expect(offers).toContainText('2 of 3');
  const clock = offers.getByTestId('countdown').first();
  const first = await clock.textContent();
  expect(first).toMatch(/^Ends in /);
  await expect.poll(async () => clock.textContent(), { timeout: 5_000 }).not.toBe(first);
  await expect(offers.getByTestId('tier-progress')).toContainText('tier 1 (20%)');
  await partnerContext.close();
});
