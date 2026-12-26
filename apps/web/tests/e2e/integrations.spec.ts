/**
 * The whole path a referred trader takes (SPEC MTR-1, MTR-2, EVT, COM): partner link → tracker →
 * website → Match-Trader registration (the simulator) → webhook → API → trader attributed and
 * the commission made; then
 * staff see it in Integrations. Needs the tracker (TRACKER_SETTINGS_CACHE_SECONDS=0), the API and
 * the simulator running (CI starts them).
 */
import { randomBytes } from 'node:crypto';
import { encryptCredentials } from '@fb/ingest';
import { expect, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { API_URL, BASE_URL, SIM_URL, TRACKER_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const SIM_TOKEN = process.env.MT_SIM_TOKEN || 'sim-token';
const connectors: string[] = [];
const traders: string[] = [];

test.afterAll(async () => {
  await prisma.platformEvent.deleteMany({ where: { connectorId: { in: connectors } } });
  await prisma.trader.deleteMany({ where: { id: { in: traders } } });
  await prisma.connector.deleteMany({ where: { id: { in: connectors } } });
  await fetch(`${SIM_URL}/_sim/config`, {
    method: 'POST',
    body: JSON.stringify({ webhookUrl: null, webhookSecret: null }),
  });
  await cleanup();
});

test('a trader referred by a partner link is attributed when they register and buy on Match-Trader', async ({
  page,
}) => {
  const webhookSecret = randomBytes(24).toString('base64url');
  const conn = await prisma.connector.create({
    data: {
      platform: 'match_trader',
      name: `e2e sim ${randomBytes(3).toString('hex')}`,
      environment: 'SIMULATOR',
      baseUrl: SIM_URL,
      status: 'ACTIVE',
      settings: {
        // The simulator stands in for the Match-Trader registration page
        registration: {
          hosts: [new URL(SIM_URL).hostname],
          params: {
            fbp_cid: '{click_id}',
            fbp_ref: '{ref}',
            utm_source: 'partners',
            utm_content: '{click_id}',
          },
        },
      },
    },
  });
  connectors.push(conn.id);
  await prisma.connector.update({
    where: { id: conn.id },
    data: { credentialsEncrypted: encryptCredentials(conn.id, { apiToken: SIM_TOKEN, webhookSecret }) },
  });
  const res = await fetch(`${SIM_URL}/_sim/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhookUrl: `${API_URL}/webhooks/match_trader/${conn.id}`,
      webhookSecret,
      webhookMode: 'immediate',
      duplicate: true,
    }),
  });
  expect(res.ok).toBe(true);

  const { affiliate } = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-mt' });
  const code = affiliate?.referralCode ?? '';
  // Every test run clicks from this machine and buys within seconds, which the fraud rules rightly
  // flag (fast conversion, many traders on one IP). This test is about attribution, so the partner
  // is trusted (review only from 80 points); tests/e2e/fraud.spec.ts covers held sales.
  if (affiliate)
    await prisma.affiliate.update({ where: { id: affiliate.id }, data: { trustLevel: 'TRUSTED' } });

  // 1. The partner's link → the website, which links to registration with the click
  await page.goto(`${TRACKER_URL}/r/${code}?c=youtube`);
  await expect(page).toHaveURL(/\/_dev\/landing\?/);
  const clickId = new URL(page.url()).searchParams.get('fbp_cid') ?? '';
  expect(clickId).toMatch(/^c[a-z0-9]{24}$/);
  await page.locator('#mt-register').click();

  // 2. Registration and checkout on "Match-Trader"
  await expect(page).toHaveURL(new RegExp(`^${SIM_URL}/register\\?.*fbp_cid=${clickId}`));
  await page.getByLabel('Email').fill(`trader.${randomBytes(3).toString('hex')}@example.com`);
  await page.getByRole('button', { name: 'Register' }).click();
  const accountId = ((await page.getByTestId('account-id').textContent()) ?? '')
    .replace('Account ', '')
    .trim();
  await page.getByLabel('Challenge').selectOption('offer-50k-2step');
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page.getByTestId('order-id')).toBeVisible();

  // 3. The webhooks (each sent twice) made one trader, bound to the partner, with both events
  const trader = await prisma.trader.findFirstOrThrow({
    where: { platform: 'match_trader', externalId: accountId },
  });
  traders.push(trader.id);
  expect(trader).toMatchObject({ affiliateId: affiliate?.id, clickId, attributionMethod: 'COOKIE' });
  const events = await prisma.platformEvent.findMany({
    where: { traderId: trader.id },
    orderBy: { occurredAt: 'asc' },
  });
  expect(events.map((e) => [e.type, e.status])).toEqual([
    ['SIGNUP', 'PROCESSED'],
    ['PURCHASE', 'PROCESSED'],
  ]);
  expect(events[1]).toMatchObject({ amountCents: 29_900, currency: 'USD', isFirstPurchase: true });
  // ...and the engine paid the brand default plan: 15% of the first purchase, held (SPEC COM)
  expect(await prisma.commission.findMany({ where: { eventId: events[1].id } })).toEqual([
    expect.objectContaining({
      kind: 'REVSHARE',
      amountCents: 4_485,
      status: 'PENDING',
      affiliateId: affiliate?.id,
    }),
  ]);

  // 4. Staff see the connector and the events in Integrations
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-int' });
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

  await page.goto(`${BASE_URL}/admin/integrations`);
  const card = page.getByTestId(`connector-${conn.name}`);
  await expect(card).toBeVisible();
  await expect(card.getByText('apiToken ✓')).toBeVisible();
  await expect(card.getByRole('textbox', { name: /Webhook URL/ })).toHaveValue(
    `${API_URL}/webhooks/match_trader/${conn.id}`,
  );

  await page.getByRole('tab', { name: 'Event log' }).click();
  await page.getByLabel('Trader, order or event ID').fill(accountId);
  await expect(page.getByTestId('event-row')).toHaveCount(2);
  await page.getByTestId('event-row').filter({ hasText: 'purchase' }).click();
  await expect(page.getByRole('dialog')).toContainText('offer-50k-2step');
  await expect(page.getByRole('dialog')).not.toContainText('@example.com'); // personal data removed
});
