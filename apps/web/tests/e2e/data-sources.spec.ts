/**
 * More data sources in the browser at 800px (EVT-8, MTR-8; step 3.8): staff connect TradeLocker
 * and Stripe on the Integrations screen; a trader follows a partner's link, registers at
 * TradeLocker and pays through Stripe (both simulators); the partner sees the trader and earns,
 * and loses the commission with the refund; a payment without a trader ID is shown to staff;
 * staff import traders of the new platform from a CSV file.
 * Needs the tracker, the API and the simulator. Set WALK_DIR to keep a screenshot of each screen.
 * Run with the worker stopped (the test runs the sync itself).
 */
import { randomBytes } from 'node:crypto';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { syncConnector } from '../../../connector/src/sync';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { API_URL, BASE_URL, SIM_URL, TRACKER_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const connectors: string[] = [];
const traders: string[] = [];
// The simulators' own test values (apps/connector/src/simulator)
const TL_KEY = 'sim-tradelocker-key';
const STRIPE_SECRET = 'whsec_simulator';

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
// biome-ignore lint/suspicious/noExplicitAny: simulator JSON
async function sim(path: string, body: unknown): Promise<any> {
  const res = await fetch(`${SIM_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.ok, path).toBe(true);
  return res.json();
}
async function newPage(browser: Browser, userAgent?: string) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    locale: 'en-GB',
    userAgent,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  return context.newPage();
}
const connectorByName = async (name: string) => {
  const c = await prisma.connector.findFirstOrThrow({ where: { name } });
  if (!connectors.includes(c.id)) connectors.push(c.id);
  return c;
};

test.afterAll(async () => {
  await sim('/stripe/_sim/config', { webhookUrl: null });
  await sim('/tradelocker/_sim/reset', {});
  const made = await prisma.connector.findMany({ where: { name: { contains: run } }, select: { id: true } });
  const ids = made.map((c) => c.id);
  const events = await prisma.platformEvent.findMany({
    where: { connectorId: { in: ids } },
    select: { traderId: true },
  });
  traders.push(...events.flatMap((e) => (e.traderId ? [e.traderId] : [])));
  await prisma.platformEvent.deleteMany({ where: { connectorId: { in: ids } } });
  await prisma.trader.deleteMany({ where: { id: { in: traders } } });
  await prisma.trader.deleteMany({ where: { platform: 'tradelocker', externalId: { contains: run } } });
  await prisma.importJob.deleteMany({ where: { fileName: { contains: run } } });
  await prisma.notification.deleteMany({
    where: { OR: ids.map((id) => ({ dedupeKey: { startsWith: `connector:${id}:` } })) },
  });
  await prisma.connector.deleteMany({ where: { id: { in: ids } } });
  await cleanup();
});

test('a trader registers at TradeLocker, pays through Stripe, and the partner earns', async ({ browser }) => {
  test.setTimeout(240_000);
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-src' });
  const s = await newPage(browser);
  await post(s, '/api/auth/sign-in/email', { email: staff.email, password: staff.password });
  const enable = await (await post(s, '/api/auth/two-factor/enable', { password: staff.password })).json();
  await post(s, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(enable.totpURI)) });

  // ── Staff connect both
  const add = async (platform: RegExp, name: string, url?: string) => {
    await s.getByRole('button', { name: 'Add connector' }).click();
    const d = s.getByRole('dialog');
    await d.getByLabel('Platform').click();
    await s.getByRole('option', { name: platform }).click();
    await d.getByLabel('Name').fill(name);
    if (url) await d.getByLabel('API base URL').fill(url);
    await shot(s, `01-add-${name.split(' ')[0].toLowerCase()}`);
    await d.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(d).toBeHidden();
    const card = s.getByTestId(`connector-${name}`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Settings' }).click();
    return s.getByRole('dialog');
  };
  await s.goto(`${BASE_URL}/admin/integrations`);
  let d = await add(/^TradeLocker/, `TradeLocker ${run}`, `${SIM_URL}/tradelocker`);
  await d.getByLabel(/^apiKey/).fill(TL_KEY);
  await d.getByLabel('Trades counted from').click();
  await s.getByRole('option', { name: 'Live and demo accounts' }).click();
  await d.getByLabel('Status').click();
  await s.getByRole('option', { name: 'Active' }).click();
  await shot(s, '02-tradelocker-settings');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();

  d = await add(/^Stripe/, `Stripe ${run}`);
  await d.getByLabel(/^webhookSecret/).fill(STRIPE_SECRET);
  await d.getByLabel('Status').click();
  await s.getByRole('option', { name: 'Active' }).click();
  await expect(d.getByText('Registration hand-off')).toHaveCount(0);
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(s.getByText(/Choose whose trader IDs/).first()).toBeVisible();
  await d.getByLabel('Trader IDs sent are from').click();
  await expect(s.getByRole('option', { name: 'Stripe' })).toHaveCount(0);
  await s.getByRole('option', { name: 'TradeLocker' }).click();
  await shot(s, '03-stripe-settings');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const stripeCard = s.getByTestId(`connector-Stripe ${run}`);
  const tl = await connectorByName(`TradeLocker ${run}`);
  const stripe = await connectorByName(`Stripe ${run}`);
  const hook = `${API_URL}/webhooks/stripe/${stripe.id}`;
  await expect(stripeCard.getByRole('textbox', { name: /Webhook URL/ })).toHaveValue(hook);
  await expect(stripeCard.getByText('charge.dispute.funds_withdrawn')).toBeVisible();
  await shot(s, '04-connectors');
  await sim('/stripe/_sim/config', { webhookUrl: hook, webhookSecret: STRIPE_SECRET, livemode: false });

  // ── A trader follows the partner's link, registers and pays
  const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-src-p' });
  const affiliate = partner.affiliate;
  if (!affiliate) throw new Error('no affiliate');
  // Clicks and purchases seconds apart from one machine would be held by the fraud rules
  await prisma.affiliate.update({ where: { id: affiliate.id }, data: { trustLevel: 'TRUSTED' } });
  const t = await newPage(
    browser,
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  );
  await t.goto(`${TRACKER_URL}/r/${affiliate.referralCode}`);
  const clickId = new URL(t.url()).searchParams.get('fbp_cid') ?? '';
  expect(clickId).toMatch(/^c[a-z0-9]{24}$/);
  await t.goto(`${SIM_URL}/tradelocker/register?fbp_cid=${clickId}&fbp_ref=${affiliate.referralCode}`);
  await t.getByLabel('Email').fill(`tl.${run}@example.com`);
  await t.getByRole('button', { name: 'Register' }).click();
  const traderId = await t.getByLabel('Trader ID').inputValue();
  expect(traderId).toMatch(/^[0-9a-f-]{36}$/);
  await t.getByLabel('Challenge').selectOption('challenge-50k');
  await t.getByRole('button', { name: 'Pay' }).click();
  const payment = ((await t.getByTestId('payment-id').textContent()) ?? '').trim();
  await expect(t.getByText('Webhook answered: 200')).toBeVisible();

  // ── TradeLocker's sync finds the same trader, and a closed trade
  const account = (await (await fetch(`${SIM_URL}/tradelocker/_sim/state`)).json()).accounts.find(
    (a: { userId: string }) => a.userId === traderId,
  );
  await sim('/tradelocker/_sim/positions', { accountId: account.accountId, lots: 2 });
  const synced = await syncConnector(prisma, tl.id, 'INCREMENTAL', 'e2e', {
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
  expect(synced.status).toBe('SUCCEEDED');
  const trader = await prisma.trader.findFirstOrThrow({
    where: { platform: 'tradelocker', externalId: traderId },
    include: { events: true, trades: true },
  });
  expect(trader).toMatchObject({ affiliateId: affiliate.id, clickId });
  expect(trader.events.map((e) => e.type).sort()).toEqual(['PURCHASE', 'SIGNUP']);
  expect(trader.trades).toHaveLength(1);

  // ── The partner sees the trader and the commission (15% of $299, the brand's default plan)
  const p = await newPage(browser);
  await post(p, '/api/auth/sign-in/email', { email: partner.email, password: partner.password });
  await p.goto(`${BASE_URL}/affiliate/traders`);
  await expect(p.getByText('$44.85').first()).toBeVisible();
  await shot(p, '05-partner-traders');

  // ── Staff see where each event came from; then Stripe refunds the payment
  await s.goto(`${BASE_URL}/admin/integrations`);
  await s.getByRole('tab', { name: 'Event log' }).click();
  await s.getByLabel('Trader, order or event ID').fill(traderId);
  await expect(s.getByTestId('event-row')).toHaveCount(2);
  await sim('/stripe/_sim/refunds', { payment_intent: payment });
  await s.getByRole('button', { name: 'Refresh' }).click();
  await expect(s.getByTestId('event-row')).toHaveCount(3);
  await shot(s, '06-event-log');
  await s.getByTestId('event-row').filter({ hasText: 'purchase' }).click();
  await expect(s.getByRole('dialog')).toContainText(`stripe · Stripe ${run}`);
  await expect(s.getByRole('dialog')).not.toContainText(/@example\.com|Test Street|Sim Trader/);
  await shot(s, '07-event');
  await s.keyboard.press('Escape');
  const sale = await prisma.commission.findFirstOrThrow({ where: { affiliateId: affiliate.id } });
  expect(sale).toMatchObject({ amountCents: 4_485, reversedCents: 4_485, status: 'REVERSED' });
  await p.reload();
  await expect(p.getByRole('heading', { name: /traders/i }).first()).toBeVisible();
  await shot(p, '08-partner-after-refund');

  // ── A payment without a trader ID is shown on the connector and in the bell
  await sim('/stripe/_sim/sessions', { amount: 9_900 });
  await s.goto(`${BASE_URL}/admin/integrations`);
  await expect(stripeCard.getByText(/came without a trader ID/)).toBeVisible();
  await shot(s, '09-missing-trader-id');
  await s
    .getByRole('button', { name: /notifications/i })
    .first()
    .click();
  await expect(s.getByText(`Stripe ${run} needs attention`)).toBeVisible();
  await shot(s, '10-bell');

  // ── Importing traders of the new platform
  await s.goto(`${BASE_URL}/admin/data`);
  await s.getByRole('tab', { name: /import/i }).click();
  await s.getByLabel('What to import').click();
  await s.getByRole('option', { name: 'Partners', exact: true }).click();
  await expect(s.getByLabel('Trader IDs are from')).toHaveCount(0);
  await s.getByLabel('What to import').click();
  await s.getByRole('option', { name: 'Traders', exact: true }).click();
  await s.getByLabel('Trader IDs are from').click();
  await s.getByRole('option', { name: 'TradeLocker' }).click();
  await s.locator('#import-file').setInputFiles({
    name: `traders-${run}.csv`,
    mimeType: 'text/csv',
    buffer: Buffer.from(`trader_id,partner\nold-${run},${affiliate.referralCode}\n`),
  });
  await s.getByRole('button', { name: 'Check' }).click();
  await expect(s.getByText(/1 (would be )?(created|new)/i).first()).toBeVisible();
  await shot(s, '11-import');
  await s.getByRole('button', { name: 'Import 1 row' }).click();
  await expect
    .poll(() =>
      prisma.trader.count({
        where: { platform: 'tradelocker', externalId: `old-${run}`, affiliateId: affiliate.id },
      }),
    )
    .toBe(1);
});
