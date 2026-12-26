/**
 * Access and accounts in the browser at 800px (step 2.10): the roles editor and data scope on
 * Staff & roles, signing in as a partner from the partner page, a partner's team member who sees
 * only what they were given, and passkeys (with Chrome's virtual authenticator).
 * Set WALK_DIR to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { BASE_URL, testIp, uniqueEmail } from '../helpers/env';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const roleKeys: string[] = [];
test.afterAll(async () => {
  await prisma.staffRole.deleteMany({ where: { key: { in: roleKeys } } });
  await cleanup();
});

async function shot(page: Page, name: string) {
  // Nothing may scroll sideways at 800px
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (process.env.WALK_DIR)
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
}

async function narrow(browser: Browser) {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 800, height: 1000 },
    extraHTTPHeaders: { origin: BASE_URL, 'x-forwarded-for': testIp() },
  });
  return { context, page: await context.newPage() };
}

async function staffSession(page: Page, staffRole: string) {
  const { email, password, user } = await createTestUser({ role: 'ADMIN', staffRole, prefix: 'e2e-acc' });
  expect((await page.request.post('/api/auth/sign-in/email', { data: { email, password } })).ok()).toBe(true);
  const enable = await (
    await page.request.post('/api/auth/two-factor/enable', { data: { password } })
  ).json();
  const code = totp(secretFromOtpauthUri(enable.totpURI));
  expect((await page.request.post('/api/auth/two-factor/verify-totp', { data: { code } })).ok()).toBe(true);
  return { email, user };
}

test('staff: roles editor, data scope, and signing in as a partner', async ({ browser }) => {
  const { context, page } = await narrow(browser);
  await staffSession(page, 'super_admin');
  const other = await createTestUser({ role: 'ADMIN', staffRole: 'analyst', prefix: 'e2e-scope' });
  const p = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-imp' });

  await page.goto('/admin/team');
  await expect(page.getByRole('heading', { name: 'Staff & roles', exact: true })).toBeVisible();

  // A custom role: the analyst role without payments
  const key = `t_walk_${randomBytes(3).toString('hex')}`;
  roleKeys.push(key);
  await page.getByRole('button', { name: 'Add role' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Walk viewer');
  await dialog.getByLabel('Key', { exact: true }).fill(key);
  await dialog.getByLabel('Analyst (read-only)').check();
  const payRow = dialog.locator('div.flex-wrap', {
    has: page.locator('code', { hasText: /^payouts\.view$/ }),
  });
  await payRow.getByLabel('Leave out').check();
  await shot(page, '01-role-editor');
  await dialog.getByRole('button', { name: 'Save role' }).click();
  await expect(page.getByText('Role added').last()).toBeVisible();
  await expect(page.locator('span.font-medium', { hasText: /^Walk viewer$/ })).toBeVisible();
  const role = await prisma.staffRole.findFirstOrThrow({ where: { key } });
  expect(role.includes).toEqual(['analyst']);
  expect(role.excludes).toEqual(['payouts.view']);

  // Data scope of another staff member
  const row = page.getByRole('row', { name: new RegExp(other.email) });
  await row.getByRole('button', { name: /^Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Data scope' }).click();
  await page.getByRole('dialog').getByLabel('Partners', { exact: true }).click();
  await page.getByRole('option', { name: 'Partners they manage' }).click();
  await page.getByRole('dialog').getByLabel('Only these countries').fill('BR, MX');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(row.getByText('Partners they manage')).toBeVisible();
  await expect(row.getByText('BR, MX')).toBeVisible();
  await shot(page, '02-staff');
  expect((await prisma.user.findUniqueOrThrow({ where: { id: other.user.id } })).dataScope).toBe('ASSIGNED');

  // Sign in as the partner, read-only, and come back
  await page.goto(`/admin/partners/${p.affiliate!.id}?tab=access`);
  await expect(page.getByText('People on this account')).toBeVisible();
  await shot(page, '03-partner-access');
  await page.getByRole('button', { name: 'Sign in read-only' }).click();
  await page.waitForURL(/\/affiliate$/);
  await expect(
    page.getByRole('status').filter({ hasText: 'is signed in as this partner, read-only' }),
  ).toBeVisible();
  await expect(page.getByText('Loading...')).toHaveCount(0);
  await shot(page, '04-signed-in-as-partner');
  await page.getByRole('button', { name: 'Back to the back office' }).click();
  await page.waitForURL(new RegExp(`/admin/partners/${p.affiliate!.id}`));
  await expect(page.getByText('People on this account')).toBeVisible();
  await context.close();
});

test('partner: a team member limited to one campaign, and passkeys', async ({ browser }) => {
  const owner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-owner' });
  const campaign = await prisma.campaign.create({
    data: {
      affiliateId: owner.affiliate!.id,
      key: `walk-${randomBytes(2).toString('hex')}`,
      name: 'Walk campaign',
    },
  });
  const { context, page } = await narrow(browser);
  expect(
    (
      await page.request.post('/api/auth/sign-in/email', {
        data: { email: owner.email, password: owner.password },
      })
    ).ok(),
  ).toBe(true);

  await page.goto('/affiliate/team');
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add team member' }).click();
  const dialog = page.getByRole('dialog');
  const email = uniqueEmail('e2e-member');
  const since = new Date(Date.now() - 5_000);
  await dialog.getByLabel('Name').fill('Walk Member');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByLabel('Only some campaigns').check();
  await dialog.getByLabel(/Walk campaign/).check();
  await shot(page, '05-team-invite');
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText('Invited', { exact: true })).toBeVisible();
  await shot(page, '06-team');
  const member = await prisma.user.findUniqueOrThrow({ where: { email } });
  trackUser(member.id);

  // The member chooses a password from the invitation
  const link = await linkFromEmail(await waitForEmail(email, since), '/reset-password/');
  const landing = await fetch(link.replace(/^https?:\/\/[^/]+/, BASE_URL), { redirect: 'manual' });
  const target = new URL(landing.headers.get('location') ?? '', BASE_URL);
  const m = await narrow(browser);
  await m.page.goto(`${target.pathname}${target.search}`);
  await expect(m.page.getByText('Welcome to the team')).toBeVisible();
  const password = `walk-${randomBytes(6).toString('hex')}`;
  await m.page.getByLabel('New password', { exact: true }).fill(password);
  await m.page.getByRole('button', { name: 'Set password' }).click();
  await m.page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await m.page.waitForURL(/\/login/);

  await m.page.getByLabel('Email address').fill(email);
  await m.page.getByLabel('Password').fill(password);
  await m.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  // No dashboard for a member limited to a campaign: they land on Links
  await m.page.waitForURL(/\/affiliate\/links/);
  const sidebar = m.page.locator('[data-sidebar="sidebar"]');
  await expect(sidebar.getByRole('button', { name: 'Links' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Reports' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Payouts' })).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: 'Team' })).toHaveCount(0);
  await expect(sidebar.getByText(/Team of/)).toBeVisible();
  await expect(m.page.getByText('Sub-IDs', { exact: true })).toHaveCount(0);
  await shot(m.page, '07-member-links');
  void campaign;

  // Passkeys: add one with Chrome's virtual authenticator, then sign in with it
  const cdp = await m.context.newCDPSession(m.page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await m.page.goto('/account/security');
  await m.page.getByLabel('Name (optional)').fill('Walk laptop');
  await m.page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(m.page.getByText('Passkey added').last()).toBeVisible();
  await expect(m.page.getByTestId('passkey-list')).toContainText('Walk laptop');
  await shot(m.page, '08-passkeys');
  expect(await prisma.passkey.count({ where: { userId: member.id } })).toBe(1);

  await m.page.getByRole('button', { name: 'Sign out' }).click();
  await m.page.waitForURL(/\/login/);
  await m.page.getByRole('button', { name: 'Use a passkey' }).click();
  await m.page.waitForURL(/\/affiliate/);
  await expect(m.page.getByRole('heading', { name: 'Links', exact: true })).toBeVisible();
  await shot(m.page, '09-signed-in-with-passkey');
  await m.context.close();
  await context.close();
});
