/**
 * Commission plans in the back office (SPEC COM-1..5): staff create a Hybrid plan with a
 * per-product rate, assign it to one affiliate and see the assignment.
 */
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';
import { pickPartner } from '../helpers/ui';

const name = `E2E plan ${randomBytes(3).toString('hex')}`;
const other = `${name} second`;

test.afterAll(async () => {
  for (const plan of await prisma.commissionPlan.findMany({ where: { name: { in: [name, other] } } })) {
    await prisma.planAssignment.deleteMany({ where: { planId: plan.id } });
    await prisma.commissionPlan.delete({ where: { id: plan.id } });
  }
  await cleanup();
});

test('staff create a plan and assign it to an affiliate', async ({ page }) => {
  const { affiliate } = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-plan' });
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-plan' });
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

  await page.goto(`${BASE_URL}/admin/plans`);
  await expect(page.getByRole('heading', { name: 'Commission plans' })).toBeVisible();
  await expect(page.getByText('Default: 15% of the first purchase')).toBeVisible();

  // Create a Hybrid plan: $25 CPA + 10% of all purchases, $90 CPA on 100k challenges
  await page.getByRole('button', { name: 'New plan' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('combobox', { name: 'Plan type' }).click();
  await page.getByRole('option', { name: /^Hybrid/ }).click();
  await dialog.getByLabel('CPA amount').fill('25');
  await dialog.getByLabel('RevShare %').fill('10');
  await dialog.getByRole('combobox', { name: 'RevShare scope' }).click();
  await page.getByRole('option', { name: /^All purchases/ }).click();
  // Countries come from the picker; "usa" finds the United States
  await dialog.getByLabel('Never pay for traders from').click();
  await page.getByPlaceholder('Search countries').fill('usa');
  await page.getByRole('option', { name: /^United States/ }).click();
  await page.keyboard.press('Escape'); // closes the list, not the plan editor
  await expect(dialog.getByRole('button', { name: 'Remove United States' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Add rule' }).click();
  await dialog.getByLabel('Rule account size').fill('100000');
  await dialog.getByLabel('Rule CPA').fill('90');
  await dialog.getByRole('button', { name: 'Create plan' }).click();
  await expect(dialog).toBeHidden();

  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toContainText('$25.00 CPA + 10% of all purchases');
  const plan = await prisma.commissionPlan.findFirstOrThrow({
    where: { name },
    include: { productRules: true },
  });
  expect(plan).toMatchObject({ type: 'HYBRID', cpaCents: 2_500, qualification: { blockCountries: ['US'] } });
  expect(plan.productRules).toEqual([
    expect.objectContaining({ productType: 'CHALLENGE', accountSize: 100_000, cpaCents: 9_000 }),
  ]);

  // Assign it to the affiliate, found by referral code in the partner search
  await page.getByRole('tab', { name: 'Assignments' }).click();
  await page.getByRole('button', { name: 'Assign plan' }).click();
  const assign = page.getByRole('dialog');
  await assign.getByRole('combobox', { name: 'Plan' }).click();
  await page.getByRole('option', { name }).click();
  await pickPartner(page, 'Partner', affiliate?.referralCode ?? '', affiliate?.referralCode ?? '');
  await assign.getByRole('button', { name: 'Assign' }).click();
  await expect(assign).toBeHidden();
  await expect(page.getByRole('row').filter({ hasText: affiliate?.referralCode ?? '' })).toContainText(name);
  expect(await prisma.planAssignment.count({ where: { planId: plan.id, affiliateId: affiliate?.id } })).toBe(
    1,
  );

  await page.getByRole('tab', { name: 'Commissions' }).click();
  await expect(page.getByRole('combobox', { name: 'Status filter' })).toBeVisible();

  // Change it from the partner's own page, then end it there (quick win 2)
  const second = await prisma.commissionPlan.create({ data: { name: other, type: 'CPA', cpaCents: 1_000 } });
  await page.goto(`${BASE_URL}/admin/partners/${affiliate?.id}?tab=plans`);
  await page.getByRole('button', { name: 'Change plan' }).click();
  const change = page.getByRole('dialog');
  await change.getByLabel('New plan').click();
  await page.getByPlaceholder('Search plans').fill('second');
  await page.getByRole('option', { name: other }).click();
  await change.getByRole('button', { name: 'Change plan' }).click();
  await expect(change).toBeHidden();
  const rows = page.getByRole('row').filter({ hasText: other });
  await expect(rows).toContainText('ACTIVE', { ignoreCase: true });
  expect(
    await prisma.planAssignment.findFirst({ where: { planId: second.id, affiliateId: affiliate?.id } }),
  ).toMatchObject({ effectiveTo: null });
  // The first plan's assignment ended when the second began
  expect(
    (await prisma.planAssignment.findFirstOrThrow({ where: { planId: plan.id, affiliateId: affiliate?.id } }))
      .effectiveTo,
  ).not.toBeNull();
  await rows.getByRole('button', { name: 'End now' }).click();
  await expect(page.getByText('Assignment ended')).toBeVisible();
  expect(
    (
      await prisma.planAssignment.findFirstOrThrow({
        where: { planId: second.id, affiliateId: affiliate?.id },
      })
    ).effectiveTo,
  ).not.toBeNull();
});
