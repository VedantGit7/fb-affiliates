/**
 * Fraud review in the browser (SPEC FRD-2, FRD-3, FRD-4): a self-referred sale is held; staff see
 * it on the dashboard and in the queue with why, approve it (the partner then earns) and reject
 * another with a reason; they change a rule; and they lock a partner's risk level on the Risk tab,
 * which the partners grid then filters on.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const source = `fraude2e_${run}`;
const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
let planId = '';
let savedRules: Prisma.FraudRuleCreateManyInput[] = [];
let n = 0;

const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });

async function heldSale(email: string, code: string) {
  const [local, domain] = email.split('@');
  const trader = { externalId: `tr-${run}-${++n}`, email: `${local}+t${n}@${domain}`, country: 'GB' };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${run}-${n}`,
      occurredAt: new Date(Date.now() - 7_200_000),
      trader,
      attribution: { referralCode: code },
      raw: {},
    },
    ctx,
  );
  const r = await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `o-${run}-${n}`,
      orderId: `o-${run}-${n}`,
      occurredAt: new Date(Date.now() - 3_600_000),
      trader,
      amountCents: 30_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
  );
  return { eventId: r.eventId, trader: trader.externalId };
}

test.beforeAll(async () => {
  savedRules = (await prisma.fraudRule.findMany({ where: { brandId: DEFAULT_BRAND_ID } })).map((r) => ({
    ...r,
    params: (r.params ?? {}) as Prisma.InputJsonValue,
  }));
});

test.afterAll(async () => {
  await prisma.fraudRule.deleteMany({ where: { brandId: DEFAULT_BRAND_ID } });
  if (savedRules.length) await prisma.fraudRule.createMany({ data: savedRules });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
  if (planId) {
    await prisma.planAssignment.deleteMany({ where: { planId } });
    await prisma.commissionPlan.delete({ where: { id: planId } });
  }
});

test('staff review held sales, change a rule and lock a partner’s risk level', async ({ page }) => {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-fraud' });
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-fraudp' });
  if (!p.affiliate) throw new Error('no affiliate');
  planId = (
    await prisma.commissionPlan.create({
      data: {
        name: `E2E fraud ${run}`,
        type: 'REVSHARE',
        revSharePercent: 10,
        revShareScope: 'ALL_PURCHASES',
      },
    })
  ).id;
  await prisma.planAssignment.create({
    data: { planId, affiliateId: p.affiliate.id, effectiveFrom: new Date('2026-01-01') },
  });
  const first = await heldSale(p.email, p.affiliate.referralCode);
  const second = await heldSale(p.email, p.affiliate.referralCode);
  expect(await prisma.commission.count({ where: { eventId: first.eventId } })).toBe(0);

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

  // The dashboard leads to the queue
  await page.goto(`${BASE_URL}/admin`);
  await page.getByRole('link', { name: /Sales held for review/ }).click();
  await expect(page).toHaveURL(/\/admin\/fraud/);

  // Only this partner's sales
  await page.goto(`${BASE_URL}/admin/fraud?affiliateId=${p.affiliate.id}`);
  const one = page.getByTestId('review').filter({ hasText: first.trader });
  await expect(one).toContainText('Self-referral');
  await expect(one).toContainText(/the buyer’s email is an alias of the partner’s/i);
  await expect(one.getByTestId('review-earns')).toContainText('$30.00');
  await one.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved 1 sale')).toBeVisible();
  await expect(page.getByTestId('review').filter({ hasText: first.trader })).toHaveCount(0);
  expect(await prisma.commission.count({ where: { eventId: first.eventId } })).toBe(1);

  const two = page.getByTestId('review').filter({ hasText: second.trader });
  await two.getByRole('button', { name: 'Reject' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Why').fill('The partner’s own second account');
  await dialog.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText('Rejected 1 sale')).toBeVisible();
  await page.getByRole('button', { name: /^Rejected/ }).click();
  await expect(page.getByTestId('review').filter({ hasText: second.trader })).toContainText(
    'The partner’s own second account',
  );
  expect(await prisma.commission.count({ where: { eventId: second.eventId } })).toBe(0);

  // A rule change
  await page.getByRole('tab', { name: 'Rules and thresholds' }).click();
  const flooding = page.getByTestId('rule-click_flooding');
  await flooding.getByLabel('Points').fill('35');
  await page.getByTestId('rule-country_mismatch').getByRole('switch').click();
  await page.getByRole('button', { name: 'Save rules' }).click();
  await expect(page.getByText(/Rules saved/)).toBeVisible();
  const rows = await prisma.fraudRule.findMany({ where: { brandId: DEFAULT_BRAND_ID } });
  expect(rows.find((r) => r.key === 'click_flooding')?.weight).toBe(35);
  expect(rows.find((r) => r.key === 'country_mismatch')?.enabled).toBe(false);

  // The partner's Risk tab: lock their level
  await page.goto(`${BASE_URL}/admin/partners/${p.affiliate.id}?tab=risk`);
  await expect(page.getByTestId('risk-score')).toBeVisible();
  const levels = page.getByTestId('risk-levels');
  await levels.getByRole('combobox', { name: 'Risk level' }).click();
  await page.getByRole('option', { name: 'High (locked)' }).click();
  await levels.getByLabel('Reason').fill('Rejected self-referrals');
  await levels.getByRole('button', { name: 'Save levels' }).click();
  await expect(page.getByTestId('risk-effects')).toContainText('Every sale waits for a fraud review');
  await expect(page.getByTestId('risk-score')).toContainText('level set by staff');

  // The grid's risk filter finds them
  await page.goto(`${BASE_URL}/admin/partners?tab=all&risk=HIGH&q=${encodeURIComponent(p.email)}`);
  await expect(page.getByRole('row').filter({ hasText: p.affiliate.referralCode })).toContainText('High');
});
