/**
 * The KPI dictionary and plan engine v2 in the back office (SPEC COM-16, COM-17, COM-18): staff
 * add a formula KPI with the live preview, then make a RevShare plan that takes fees and trader
 * payouts off, pays a milestone bonus and has a condition on the new KPI (COM-11).
 */
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const key = `e2eNet${run}`;
const label = `E2E net per sale ${run}`;
const name = `E2E net plan ${run}`;

test.afterAll(async () => {
  await prisma.commissionPlan.deleteMany({ where: { name } });
  await prisma.kpiDefinition.deleteMany({ where: { key } });
  await cleanup();
});

test('staff add a formula KPI and use it in a plan with milestones and net revenue', async ({ page }) => {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-kpi' });
  const post = (path: string, data: unknown) =>
    page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
  expect((await post('/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok()).toBe(
    true,
  );
  const enable = await (await post('/api/auth/two-factor/enable', { password: staff.password })).json();
  expect(
    (
      await post('/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(enable.totpURI)) })
    ).ok(),
  ).toBe(true);

  // The dictionary lists the built-in KPIs, and a formula KPI is tried as it is typed
  await page.goto(`${BASE_URL}/admin/kpis`);
  await expect(page.getByRole('heading', { name: 'KPI dictionary' })).toBeVisible();
  await expect(page.getByTestId('builtin-refundRate')).toBeVisible();
  await page.getByLabel('Find a KPI').fill('pass rate');
  await expect(page.getByTestId('builtin-passRate')).toBeVisible();
  await expect(page.getByTestId('builtin-clicks')).toBeHidden();

  await page.getByRole('button', { name: 'New KPI' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'New formula KPI' })).toBeVisible();
  await dialog.getByLabel('Name').fill(label);
  await dialog.getByLabel('Key').fill(key);
  const preview = dialog.getByTestId('kpi-preview');
  await dialog.getByLabel('Formula').fill('netRevenueCents / purchasez');
  await expect(preview).toContainText('unknown KPI "purchasez"');
  await dialog.getByLabel('Formula').fill('netRevenueCents / purchases');
  await expect(preview).toContainText('Works.');
  await dialog.getByRole('combobox', { name: 'Shown as' }).click();
  await page.getByRole('option', { name: /^Money/ }).click();
  await dialog.getByLabel('Partners can add it to their reports').check();
  await dialog.getByRole('button', { name: 'Add KPI' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`kpi-${key}`)).toContainText(label);
  await expect(page.getByTestId(`kpi-${key}`)).toContainText('netRevenueCents / purchases');

  // A RevShare plan with fees and trader payouts off, a phase 1 bonus and a KPI rule
  await page.goto(`${BASE_URL}/admin/plans`);
  await page.getByRole('button', { name: 'New plan' }).click();
  const plan = page.getByRole('dialog');
  await plan.getByLabel('Name').fill(name);
  await plan.getByRole('combobox', { name: 'Plan type' }).click();
  await page.getByRole('option', { name: /^RevShare/ }).click();
  await plan.getByLabel('RevShare %').fill('10');
  await plan.getByRole('combobox', { name: 'RevShare scope' }).click();
  await page.getByRole('option', { name: /^All purchases/ }).click();

  const net = plan.getByTestId('net-revenue');
  await net.getByLabel('Take trader payouts off').check();
  await net.getByLabel('Take payment fees off').check();
  await net.getByLabel('Fee % when the platform does not send one').fill('3');

  await plan.getByRole('button', { name: 'Add bonus' }).click();
  const bonus = plan.getByTestId('milestone');
  await bonus.getByRole('combobox', { name: 'Milestone' }).click();
  await page.getByRole('option', { name: 'Passes phase 1' }).click();
  await bonus.getByLabel('Bonus amount').fill('20');

  await plan.getByRole('button', { name: 'Add condition group' }).click();
  const rule = plan.getByTestId('kpi-rule');
  await rule.getByRole('combobox', { name: 'Rule KPI' }).click();
  await page.getByRole('option', { name: label }).click();
  await rule.getByRole('combobox', { name: 'Rule comparison' }).click();
  await page.getByRole('option', { name: '≥ at least' }).click();
  await rule.getByLabel('Rule value').fill('50');
  await rule.getByLabel('Rule days').fill('30');

  await plan.getByRole('button', { name: 'Create plan' }).click();
  await expect(plan).toBeHidden();
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText(
    '10% of all purchases less fees and trader payouts + 1 milestone bonus · 1 condition',
  );

  const saved = await prisma.commissionPlan.findFirstOrThrow({ where: { name } });
  expect(saved).toMatchObject({
    deductTraderPayouts: true,
    deductPaymentFees: true,
    milestones: [{ event: 'CHALLENGE_PASSED', stage: 'PHASE_1', amountCents: 2_000, oncePerTrader: true }],
  });
  expect(Number(saved.paymentFeePercent)).toBe(3);
  expect(saved.qualification).toMatchObject({
    conditions: [{ appliesTo: [], match: 'ALL', rules: [{ kpi: key, op: 'gte', value: 5_000, days: 30 }] }],
  });

  // The KPI is in use now, so the dictionary says so and will not archive it
  await page.goto(`${BASE_URL}/admin/kpis`);
  await expect(page.getByTestId(`kpi-${key}`)).toContainText(name);
});
