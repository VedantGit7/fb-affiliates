/**
 * Staff add sub-affiliates under a master in the browser: from the Partners page (Add
 * sub-affiliate, master chosen by searching the picker) and from a partner's Sub-affiliates tab
 * (Add a sub, that partner already chosen). The master sees both subs in their portal and the
 * notice in their bell. Add partner with a phone (UAE +971 first, another code picked from the
 * list), the country taken from it, a duplicate warning, and a plan of their own from a later day
 * picked by searching. The Invited tab: the link, and sending it again.
 */
import { randomBytes } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { BASE_URL, testIp, uniqueEmail } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';
import { pickPartner } from '../helpers/ui';

const run = randomBytes(3).toString('hex');
const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });

/** A super admin signed in with a two-step code, through the API (no password on screen) */
async function signInAsStaff(page: Page) {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-addsub' });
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
}

test.afterAll(async () => {
  const subs = await prisma.user.findMany({
    where: {
      name: { in: [`Pia Picked ${run}`, `Tab Added ${run}`, `Phil Phone ${run}`, `Ivy Invited ${run}`] },
    },
    select: { id: true },
  });
  for (const u of subs) trackUser(u.id);
  await prisma.planAssignment.deleteMany({ where: { plan: { name: `E2E add form ${run}` } } });
  await prisma.commissionPlan.deleteMany({ where: { name: `E2E add form ${run}` } });
  await cleanup();
});

test('staff add subs under a master from the Partners page and the master’s tab; the master sees them', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await signInAsStaff(page);
  const master = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-addsub-m' });
  const code = master.affiliate!.referralCode;

  // Partners → Add sub-affiliate: the master is found by searching part of their email
  await page.goto(`${BASE_URL}/admin/partners`);
  await page.getByRole('button', { name: 'Add sub-affiliate' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a sub-affiliate' });
  const add = dialog.getByRole('button', { name: 'Add sub-affiliate' });
  await dialog.getByLabel('Name').fill(`Pia Picked ${run}`);
  await dialog.getByLabel('Email').fill(uniqueEmail('e2e-addsub-1'));
  await expect(add).toBeDisabled(); // no master yet
  await pickPartner(page, 'Master', master.email.split('@')[0], code);
  await expect(dialog.getByLabel('Master', { exact: true })).toContainText(code);
  await add.click();
  await expect(dialog.getByRole('status')).toContainText(`Sub-affiliate added under`);
  await expect(dialog.getByRole('status')).toContainText(code);
  await dialog.getByRole('button', { name: 'Done' }).click();

  // The master's Sub-affiliates tab → Add a sub: the master is already chosen
  await page.goto(`${BASE_URL}/admin/partners/${master.affiliate!.id}?tab=subs`);
  await expect(page.getByTestId('sub-row').filter({ hasText: `Pia Picked ${run}` })).toContainText(
    'added by the team',
  );
  await page.getByRole('button', { name: 'Add a sub' }).click();
  const tabDialog = page.getByRole('dialog', { name: 'Add a sub-affiliate' });
  await expect(tabDialog.getByLabel('Master', { exact: true })).toContainText(code);
  await tabDialog.getByLabel('Name').fill(`Tab Added ${run}`);
  await tabDialog.getByLabel('Email').fill(uniqueEmail('e2e-addsub-2'));
  await tabDialog.getByRole('button', { name: 'Add sub-affiliate' }).click();
  await expect(tabDialog.getByRole('status')).toContainText('Sub-affiliate added under');
  await tabDialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('sub-row').filter({ hasText: `Tab Added ${run}` })).toBeVisible();
  // The new sub's own page names the master
  const sub = await prisma.user.findFirstOrThrow({
    where: { name: `Tab Added ${run}` },
    select: { affiliates: { select: { id: true } } },
  });
  await page.goto(`${BASE_URL}/admin/partners/${sub.affiliates[0]!.id}?tab=subs`);
  await expect(page.getByTestId('master')).toContainText(code);
  await expect(page.getByRole('row').filter({ hasText: 'Added by staff' })).toBeVisible();

  // The master signs in: both subs on their page, and the notice in the bell
  const ctx = await browser.newContext();
  await ctx.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const mp = await ctx.newPage();
  expect(
    (
      await mp.request.fetch(`${BASE_URL}/api/auth/sign-in/email`, {
        method: 'POST',
        data: { email: master.email, password: master.password },
        headers: { origin: BASE_URL },
      })
    ).ok(),
  ).toBe(true);
  await mp.goto(`${BASE_URL}/affiliate/subs`);
  await expect(mp.getByTestId('sub-row').filter({ hasText: `Pia Picked ${run}` })).toBeVisible();
  await expect(mp.getByTestId('sub-row').filter({ hasText: `Tab Added ${run}` })).toBeVisible();
  await mp.getByRole('button', { name: /^Notifications/ }).click();
  await expect(mp.getByText(`Tab Added ${run} was added as your sub-affiliate`)).toBeVisible();
  await ctx.close();
});

test('staff add a partner with a phone number and a commission plan of their own', async ({ page }) => {
  test.setTimeout(90_000);
  const plan = await prisma.commissionPlan.create({
    data: { name: `E2E add form ${run}`, type: 'CPA', cpaCents: 100 },
  });
  // Another partner already has this company name: the form warns but lets it through
  const other = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-dupe-co' });
  await prisma.affiliate.update({
    where: { id: other.affiliate!.id },
    data: { companyName: `Dupe Co ${run}` },
  });
  await signInAsStaff(page);
  await page.goto(`${BASE_URL}/admin/partners`);
  await page.getByRole('button', { name: 'Add partner' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a partner' });
  const email = uniqueEmail('e2e-phone-plan');
  await dialog.getByLabel('Name').fill(`Phil Phone ${run}`);
  await dialog.getByLabel('Email').fill(email);

  // UAE first, with a Dubai mobile as the example
  await expect(dialog.getByRole('combobox', { name: 'Country code' })).toContainText('AE +971');
  await expect(dialog.getByLabel(/^Phone/)).toHaveAttribute('placeholder', '50 123 4567');
  // The country code from the list (searched by its code), then the number as dialled at home
  await dialog.getByRole('combobox', { name: 'Country code' }).click();
  await page.getByPlaceholder('Search a country or code').fill('+44');
  await page.getByRole('option').filter({ hasText: 'United Kingdom' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Country code' })).toContainText('GB +44');
  const phone = dialog.getByLabel(/^Phone/);
  await phone.fill('12');
  await expect(dialog.getByText('Choose the country code and enter the number')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Add partner' })).toBeDisabled();
  await phone.fill('07946 000000');
  await expect(dialog.getByText('Saved as +447946000000')).toBeVisible();
  // The country of residence follows the phone code until staff choose one
  await expect(dialog.getByLabel(/^Country of residence/)).toContainText('United Kingdom');

  await dialog.getByLabel(/^Company/).fill(`dupe co ${run}`);
  await expect(dialog.getByText(/^Also on/)).toBeVisible();

  // A plan of their own (optional; the programme's usual plan is the default), found by searching
  const planField = dialog.getByLabel(/^Commission plan/);
  await expect(planField).toContainText('The programme’s usual plan');
  await expect(dialog.getByLabel('Plan starts')).toBeDisabled();
  await planField.click();
  await page.getByPlaceholder('Search plans').fill(run);
  await page.getByRole('option', { name: plan.name }).click();
  const later = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  await dialog.getByLabel('Plan starts').fill(later);
  await dialog.getByRole('button', { name: 'Add partner' }).click();
  const status = dialog.getByRole('status');
  await expect(status).toContainText(
    `Partner added. An invitation to choose a password was sent to ${email}`,
  );
  await expect(status).toContainText(`Plan: ${plan.name}`);
  await expect(status).toContainText('Phone: +447946000000');

  const made = await prisma.affiliate.findFirstOrThrow({
    where: { user: { email } },
    include: { planAssignments: true },
  });
  trackUser(made.userId);
  expect(made).toMatchObject({ phone: '+447946000000', country: 'GB', companyName: `dupe co ${run}` });
  expect(made.planAssignments.map((a) => a.planId)).toEqual([plan.id]);
  expect(made.planAssignments[0].effectiveFrom.toISOString()).toBe(`${later}T00:00:00.000Z`);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
});

test('the Invited tab lists partners without a password, with their link, and sends it again', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signInAsStaff(page);
  const email = uniqueEmail('e2e-invited');
  const made = await post(page, '/api/admin/affiliates', { name: `Ivy Invited ${run}`, email });
  expect(made.status()).toBe(201);
  const { userId } = (await made.json()).affiliate;
  trackUser(userId);
  const first = await prisma.verification.findFirstOrThrow({
    where: { value: userId, identifier: { startsWith: 'reset-password:' } },
  });

  await page.goto(`${BASE_URL}/admin/partners`);
  // Without a tab in the address the page opens on Active, not Invited
  await expect(page.getByRole('tab', { name: /^Active/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: /^Invited/ }).click();
  await expect(page).toHaveURL(/tab=invited/);
  await expect(page.getByText('How long an invitation link works')).toBeVisible();
  await page.getByPlaceholder('Name, email, company or code').fill(email);
  const row = page.getByRole('row').filter({ hasText: `Ivy Invited ${run}` });
  await expect(row).toContainText('Works until');
  await row.getByRole('button', { name: `Send the invitation to Ivy Invited ${run} again` }).click();
  await expect(page.getByText('Invitation sent again')).toBeVisible();
  // A new link, and the old one no longer works
  await expect.poll(() => prisma.verification.count({ where: { id: first.id } })).toBe(0);
  expect(
    await prisma.verification.count({
      where: { value: userId, identifier: { startsWith: 'reset-password:' } },
    }),
  ).toBe(1);

  // The selected rows in one go, and the reminder setting beside the link's hours
  await expect(page.getByText('Reminder before the link stops working')).toBeVisible();
  const second = await prisma.verification.findFirstOrThrow({
    where: { value: userId, identifier: { startsWith: 'reset-password:' } },
  });
  await row.getByRole('checkbox', { name: `Select Ivy Invited ${run}` }).check();
  await page.getByRole('button', { name: 'Send invitations again' }).click();
  await expect(page.getByText('Invitation sent again').last()).toBeVisible();
  await expect.poll(() => prisma.verification.count({ where: { id: second.id } })).toBe(0);

  // The partner's own page says so too
  await row
    .getByRole('link', { name: `Ivy Invited ${run}` })
    .first()
    .click();
  await expect(page.getByTestId('invitation-banner')).toContainText('Invited, no password yet');
});
