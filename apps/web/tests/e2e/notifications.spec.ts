/**
 * Notifications and integrations in the browser at 800px (step 2.12): the bell for partners and
 * staff, notification choices, Admin → Webhooks (add, secret once, test, log), the email wording
 * editor with its live preview, and the installable app's manifest and service worker.
 * Set WALK_DIR to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { queueEmail } from '@fb/mail';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, RECEIVER_HOST, RECEIVER_LISTEN, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
let server: Server;
let receiver = '';

test.beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => res.writeHead(200).end('ok'));
  });
  await new Promise<void>((r) => server.listen(0, RECEIVER_LISTEN, r));
  receiver = `http://${RECEIVER_HOST}:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  const eps = await prisma.webhookEndpoint.findMany({
    where: { name: { endsWith: run } },
    select: { id: true },
  });
  await prisma.webhookDelivery.deleteMany({ where: { endpointId: { in: eps.map((e) => e.id) } } });
  await prisma.webhookEndpoint.deleteMany({ where: { id: { in: eps.map((e) => e.id) } } });
  await prisma.emailTemplate.deleteMany({
    where: { brandId: DEFAULT_BRAND_ID, kind: 'payment_sent', locale: 'pt' },
  });
  await cleanup();
});

async function shot(page: Page, name: string) {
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
  const { email, password, user } = await createTestUser({ role: 'ADMIN', staffRole, prefix: 'e2e-nt' });
  expect((await page.request.post('/api/auth/sign-in/email', { data: { email, password } })).ok()).toBe(true);
  const enable = await (
    await page.request.post('/api/auth/two-factor/enable', { data: { password } })
  ).json();
  const code = totp(secretFromOtpauthUri(enable.totpURI));
  expect((await page.request.post('/api/auth/two-factor/verify-totp', { data: { code } })).ok()).toBe(true);
  return { email, user };
}

test('partner: the bell, opening a notification, and notification choices', async ({ browser }) => {
  const { context, page } = await narrow(browser);
  const p = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-nt-p' });
  for (const [kind, data] of [
    [
      'payment_on_hold',
      { amountCents: 50_000, currency: 'USD', reason: 'Your payout method was added recently.' },
    ],
    ['payment_sent', { amountCents: 125_000, currency: 'USD', method: 'USDT (TRC20) …x8Kq' }],
  ] as const)
    await queueEmail(prisma, {
      kind,
      to: p.email,
      userId: p.user.id,
      affiliateId: p.affiliate?.id,
      data,
      dedupeKey: `${kind}:${run}`,
    });
  expect(
    (
      await page.request.post('/api/auth/sign-in/email', { data: { email: p.email, password: p.password } })
    ).ok(),
  ).toBe(true);
  await page.goto('/affiliate');
  const bell = page.getByTestId('notification-bell');
  await expect(bell).toHaveAccessibleName('Notifications, 2 unread');
  await bell.click();
  const list = page.getByRole('list', { name: 'Notifications list' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('listitem').first()).toContainText('We sent you $1,250.00');
  await shot(page, '01-partner-bell');

  await list.getByRole('button', { name: /We sent you/ }).click();
  await expect(page).toHaveURL(/\/affiliate\/payouts/);
  await expect(bell).toHaveAccessibleName('Notifications, 1 unread');
  await bell.click();
  await page.getByRole('button', { name: 'Mark all read' }).click();
  await expect(bell).toHaveAccessibleName('Notifications');
  await page.keyboard.press('Escape');

  await page.goto('/affiliate/settings#notifications');
  const card = page.locator('#notifications');
  await expect(card.getByText('Push on this device')).toBeVisible();
  await card.getByRole('switch', { name: 'A trader signs up through my link: in the app' }).click();
  await expect(card.getByRole('switch', { name: /My account and payments.*: in the app/ })).toBeDisabled();
  // "My language" when the programme offers portal languages (languages.spec may leave them on)
  await card.getByLabel(/^(Language of my emails|My language)$/).click();
  await page.getByRole('option', { name: 'Español' }).click();
  await card.getByRole('button', { name: 'Save notification choices' }).click();
  await expect(page.getByText('Notification choices saved').last()).toBeVisible();
  const saved = await prisma.user.findUniqueOrThrow({ where: { id: p.user.id } });
  expect(saved.locale).toBe('es');
  expect((saved.notificationSettings as { inApp: Record<string, boolean> }).inApp.new_trader).toBe(false);
  await card.scrollIntoViewIfNeeded();
  await shot(page, '02-partner-notification-settings');
  await context.close();
});

test('staff: webhooks, the email wording editor, and their own notifications', async ({ browser }) => {
  const { context, page } = await narrow(browser);
  await staffSession(page, 'super_admin');

  // Webhooks: add one, the secret is shown once, send a test
  await page.goto('/admin/webhooks');
  await expect(page.getByRole('heading', { name: 'Webhooks' })).toBeVisible();
  await page.getByRole('button', { name: 'Add webhook' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`CRM ${run}`);
  await dialog.getByLabel('URL').fill(`${receiver}/hooks`);
  await dialog.getByRole('checkbox').nth(1).check(); // partner.approved
  await dialog.getByRole('checkbox').nth(7).check(); // commission.created
  await shot(page, '03-staff-webhook-add');
  await dialog.getByRole('button', { name: 'Add webhook' }).click();
  await expect(page.getByTestId('webhook-secret')).toContainText('whsec_');
  await shot(page, '04-staff-webhook-secret');
  await page.getByRole('button', { name: 'Done' }).click();
  const cardFor = page
    .locator('div.rounded-xl, div[class*="card"]')
    .filter({ hasText: `CRM ${run}` })
    .first();
  await cardFor.getByRole('button', { name: 'Send test' }).click();
  await expect(page.getByText(/Test delivered: HTTP 200/)).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Webhook deliveries' }).getByText('Test').first(),
  ).toBeVisible();
  await shot(page, '05-staff-webhooks');

  // Email wording: Portuguese for "Payment sent", with a live preview, then reset
  await page.goto('/admin/emails');
  await page.getByRole('tab', { name: /System emails/ }).click();
  const row = page.getByRole('listitem').filter({ hasText: 'Payment sent' }).first();
  await row.getByRole('button', { name: 'Wording' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('Language').click();
  await page.getByRole('option', { name: 'Português' }).click();
  await editor.getByLabel('Subject').fill('Enviamos {amount} para você');
  await expect(editor.getByText('Subject: Enviamos $1,250.00 para você')).toBeVisible();
  await shot(page, '06-staff-email-wording');
  await editor.getByRole('button', { name: 'Save Português wording' }).click();
  await expect(page.getByText('Wording saved').last()).toBeVisible();
  await editor.getByRole('button', { name: 'Reset to default' }).click({ trial: true });
  await page.keyboard.press('Escape');

  // Own notifications page and the bell
  await page.goto('/admin/notifications');
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await expect(page.getByText('New partner applications to review')).toBeVisible();
  await shot(page, '07-staff-notification-settings');
  await page.getByTestId('notification-bell').click();
  await expect(page.getByRole('list', { name: 'Notifications list' })).toBeVisible();
  await shot(page, '08-staff-bell');
  await context.close();
});

test('the app can be installed: manifest, service worker and start page', async ({ request }) => {
  const m = await (await request.get(`${BASE_URL}/manifest.webmanifest`)).json();
  expect(m).toMatchObject({ start_url: '/start', display: 'standalone' });
  expect(m.icons.some((i: { sizes: string }) => i.sizes === '1024x1024')).toBe(true);
  const sw = await request.get(`${BASE_URL}/sw.js`);
  expect(sw.ok()).toBe(true);
  expect(await sw.text()).toContain("addEventListener('push'");
  const start = await request.get(`${BASE_URL}/start`, { maxRedirects: 0 });
  expect(start.headers().location).toMatch(/\/login$/);
});
