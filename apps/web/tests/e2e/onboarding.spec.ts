/**
 * Onboarding depth in the browser at 800px (SPEC ONB-1, ONB-5, ONB-6; step 3.6): staff switch on
 * sign-up fields, set up Sumsub on the simulator and ask for an identity check in a country's
 * profile; someone applies from another country than they give; staff see that; the partner
 * verifies on the provider's page and comes back verified, and staff see the result.
 * Set WALK_DIR to keep a screenshot of each screen. Run with the worker stopped.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, setPartnerStatus, trackUser } from '../helpers/db';
import { BASE_URL, testIp, uniqueEmail } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const SIM = process.env.IDENTITY_SIMULATOR_URL || 'http://127.0.0.1:4010/identity';
const accountName = `Sumsub walk ${run}`;
const profileName = `Malta walk ${run}`;
let fieldsBefore: Prisma.JsonValue = {};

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

async function newPage(browser: Browser, headers: Record<string, string> = {}) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    locale: 'en-GB',
    extraHTTPHeaders: { 'x-forwarded-for': testIp(), ...headers },
  });
  return context.newPage();
}

test.beforeAll(async () => {
  const b = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { signupFields: true },
  });
  fieldsBefore = b.signupFields;
  await fetch(`${SIM}/_sim/reset`, { method: 'POST' });
});

test.afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { signupFields: (fieldsBefore ?? {}) as Prisma.InputJsonValue },
  });
  await cleanup();
  await prisma.identityProviderAccount.deleteMany({ where: { name: accountName } });
  await prisma.complianceProfile.deleteMany({ where: { name: profileName } });
  await fetch(`${SIM}/_sim/reset`, { method: 'POST' });
});

test('from the sign-up form to a verified identity', async ({ browser }) => {
  test.setTimeout(180_000);
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-onb' });
  const s = await newPage(browser);
  await post(s, '/api/auth/sign-in/email', { email: staff.email, password: staff.password });
  const enable = await (await post(s, '/api/auth/two-factor/enable', { password: staff.password })).json();
  await post(s, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(enable.totpURI)) });

  // The form: phone required
  await s.goto(`${BASE_URL}/admin/compliance?view=application`);
  const phone = s.getByTestId('signup-field-phone');
  await phone.getByLabel('Asked', { exact: true }).selectOption('required');
  await s
    .getByTestId('signup-field-socialLinks')
    .getByLabel('Asked', { exact: true })
    .selectOption('optional');
  await shot(s, '01-staff-signup-fields');
  await s.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(s.getByText('Application form saved').last()).toBeVisible();

  // Sumsub on the simulator: add, test, switch on
  await s.getByRole('tab', { name: 'Identity checks' }).click();
  await s.getByRole('button', { name: 'Add provider' }).click();
  const add = s.getByRole('dialog');
  await add.getByLabel('Name', { exact: true }).fill(accountName);
  // Simulator-only test values (apps/connector/src/simulator/identity.ts)
  await add.locator('#ip-appToken').fill('sim-sumsub-token');
  await add.locator('#ip-secretKey').fill('sim-sumsub-secret');
  await add.locator('#ip-webhookSecret').fill('sim-sumsub-webhook');
  await shot(s, '02-staff-add-provider');
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(add).toBeHidden();
  const row = s.getByTestId('identity-accounts').getByRole('listitem').filter({ hasText: accountName });
  await row.getByRole('button', { name: 'Test' }).click();
  await expect(row.getByText(/^Tested /)).toBeVisible();
  await row.getByRole('switch').click();
  await expect(row.getByText('On', { exact: true })).toBeVisible();
  await shot(s, '03-staff-provider-on');

  // Malta asks for an identity check
  await s.getByRole('tab', { name: 'Profiles' }).click();
  await s.getByRole('button', { name: 'New profile' }).click();
  const prof = s.getByRole('dialog');
  await prof.getByLabel('Name', { exact: true }).fill(profileName);
  await prof.locator('#p-country').click();
  await s.keyboard.type('Malta');
  await s.getByRole('option', { name: /Malta/ }).first().click();
  await s.keyboard.press('Escape');
  await expect(prof).toBeVisible();
  await prof.getByRole('button', { name: 'Identity check', exact: true }).click();
  await shot(s, '04-staff-profile');
  await prof.getByRole('button', { name: /^(Save|Create)/ }).click();
  await expect(prof).toBeHidden();

  // Someone applies from Italy and says they live in Malta
  const a = await newPage(browser, { 'cf-ipcountry': 'IT' });
  await a.goto(`${BASE_URL}/register`);
  await expect(a.getByText('Filled in from where you are applying from.')).toBeVisible();
  const email = uniqueEmail('e2e-onb');
  const password = `T-${randomBytes(12).toString('base64url')}`;
  await a.getByLabel('Full name').fill('Joe Vella');
  await a.getByLabel('Email address').fill(email);
  await a.locator('#country').click();
  await a.keyboard.type('Malta');
  await a.getByRole('option', { name: /Malta/ }).first().click();
  await a.locator('#field-phone').fill('12');
  await a.getByRole('textbox', { name: /Social profiles 1/ }).fill('https://instagram.com/joevella');
  await a.getByLabel('YouTube', { exact: true }).click();
  await a.getByLabel('Password', { exact: true }).fill(password);
  await a.getByLabel('Confirm password').fill(password);
  await a.getByRole('button', { name: 'Submit application' }).click();
  await expect(a.getByRole('alert').filter({ hasText: /phone/i })).toBeVisible();
  await expect(a.getByRole('alert').filter({ hasText: /phone/i })).toBeInViewport();
  await expect(a.locator('#field-phone')).toBeFocused();
  await shot(a, '05-applicant-bad-phone');
  await a.locator('#field-phone').fill('+356 2122 0000');
  await a.getByRole('button', { name: 'Submit application' }).click();
  await expect(a.getByText('Application received')).toBeVisible();

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { affiliates: true } });
  trackUser(user.id);
  const id = user.affiliates[0]?.id as string;
  expect(user.status).toBe('PENDING');
  await s.goto(`${BASE_URL}/admin/partners/${id}?tab=compliance`);
  await expect(s.getByTestId('ip-country-differs')).toContainText('They applied from Italy');
  await expect(s.getByTestId('application-card')).toContainText('+356 2122 0000');
  await expect(s.getByRole('button', { name: 'Upload for them' })).toHaveCount(0);
  await shot(s, '06-staff-application');

  // Approved, the partner verifies on the provider's page
  await setPartnerStatus(user.id, 'ACTIVE');
  await post(a, '/api/auth/sign-in/email', { email, password });
  await a.goto(`${BASE_URL}/affiliate/compliance`);
  await shot(a, '07-partner-compliance');
  await a.getByRole('button', { name: 'Verify my identity' }).click();
  await expect(a.getByRole('heading', { name: 'Verify your identity' })).toBeVisible();
  await a.getByLabel('First name').fill('Joe');
  await a.getByLabel('Last name').fill('Vella');
  await a.getByLabel(/Country of the document/).fill('ITA');
  await shot(a, '08-provider-page');
  await a.getByRole('button', { name: 'Send for checking' }).click();
  await a.getByRole('link', { name: 'Back to the partner portal' }).click();
  await expect(a.getByText('All done')).toBeVisible();
  await expect(a.getByTestId('compliance-item')).toContainText(/Verified/);
  await expect(a.getByRole('button', { name: 'Verify my identity' })).toHaveCount(0);
  await expect(a.getByText('Your identity is verified. Thank you.')).toBeVisible();
  await shot(a, '09-partner-verified');

  // Staff see the check, the name, and that the ID is from another country
  await s.reload();
  await expect(s.getByTestId('identity-card')).toContainText('Name on the ID: Joe Vella · Italy');
  await expect(s.getByLabel('Name', { exact: true })).toHaveValue('Joe Vella');
  await s.getByRole('button', { name: 'Ask the provider again' }).click();
  await expect(s.getByText('No change')).toBeVisible();
  await expect(s.getByTestId('id-country-differs')).toContainText('The ID is from Italy');
  await shot(s, '10-staff-identity');
  const notes = await prisma.notification.findMany({
    where: { userId: staff.user.id, kind: 'staff.identity' },
  });
  expect(notes.map((n) => n.title)).toEqual(['Identity checked in another country: Joe Vella']);
});
