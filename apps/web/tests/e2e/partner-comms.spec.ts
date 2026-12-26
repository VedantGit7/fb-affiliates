/**
 * Partner communications in the browser at 800px and on a phone (COMM-2, BEY-16; step 3.10): staff
 * write news for a segment and send it, the partner reads it and leaves by the email's link; staff
 * set up the Telegram bot and a partner connects it; staff add a Slack channel. Needs the simulator.
 * Set WALK_DIR to keep a screenshot of each screen.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { deliverDueEmails, runBroadcasts } from '@fb/mail';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, MAILPIT_URL, SIM_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const tag = `walk-${run}`;
const token = `${1_000_000 + Math.floor(Math.random() * 8_000_000)}:${randomBytes(26).toString('base64url')}`;
let botBefore: unknown;

async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (process.env.WALK_DIR) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${process.env.WALK_DIR}/${name}.png`, fullPage: true });
  }
}
/** The same screen on a phone */
async function phone(page: Page, name: string) {
  await page.setViewportSize({ width: 375, height: 812 });
  await shot(page, name);
  await page.setViewportSize({ width: 800, height: 900 });
}
const post = (page: Page, path: string, data: unknown) =>
  page.request.fetch(`${BASE_URL}${path}`, { method: 'POST', data, headers: { origin: BASE_URL } });
async function newPage(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    locale: 'en-GB',
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  return context.newPage();
}
async function staffPage(browser: Browser, staffRole = 'super_admin') {
  const s = await createTestUser({ role: 'ADMIN', staffRole, prefix: 'e2e-comms' });
  const page = await newPage(browser);
  expect((await post(page, '/api/auth/sign-in/email', { email: s.email, password: s.password })).ok()).toBe(
    true,
  );
  const on = await post(page, '/api/auth/two-factor/enable', { password: s.password });
  const { totpURI } = (await on.json()) as { totpURI: string };
  const code = totp(secretFromOtpauthUri(totpURI));
  expect((await post(page, '/api/auth/two-factor/verify-totp', { code })).ok()).toBe(true);
  return page;
}
async function partner(browser: Browser) {
  const p = await createTestUser({ role: 'AFFILIATE', prefix: 'e2e-comms' });
  const id = p.affiliate?.id as string;
  await prisma.affiliate.update({ where: { id }, data: { tags: [tag], country: 'ES' } });
  const page = await newPage(browser);
  expect((await post(page, '/api/auth/sign-in/email', { email: p.email, password: p.password })).ok()).toBe(
    true,
  );
  return { ...p, id, page };
}
async function chooseTag(page: Page) {
  await page.getByRole('button', { name: 'Tag', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: tag }).click();
  await page.keyboard.press('Escape');
}
const sim = (path: string, json: object) =>
  fetch(`${SIM_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(json),
  }).then((r) => r.json());

test.beforeAll(async () => {
  botBefore = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).telegramBot;
});
test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { telegramBot: botBefore as object } });
  await prisma.alertChannel.deleteMany({ where: { name: { contains: run } } });
  await prisma.broadcast.deleteMany({ where: { name: { contains: run } } });
  await cleanup();
});

test('staff send news to a segment; the partner reads it and unsubscribes', async ({ browser }) => {
  test.setTimeout(240_000);
  const p = await partner(browser);
  const page = await staffPage(browser);
  await page.goto('/admin/broadcasts');
  await expect(page.getByRole('heading', { name: 'Partner news' })).toBeVisible();
  await shot(page, '01-news-list');
  await page.getByRole('link', { name: 'Write news' }).first().click();
  await page.getByLabel('Name, for your team only').fill(`Offer ${run}`);
  await shot(page, '02-news-empty');

  // Who
  await chooseTag(page);
  await expect(page.getByText(/^1 partner/).first()).toBeVisible();
  // What
  await page.getByLabel('Subject').fill('A new offer, {firstName}');
  await page
    .getByLabel('Message')
    .fill('Hello {firstName},\n\nYour traders get 20% off with code {referralCode}.');
  await page.getByLabel('Button goes to').fill('/affiliate/creatives');
  await page.getByLabel('Text on the button').fill('See the banners');
  const preview = page.frameLocator('iframe[title="Preview of the email"]');
  await expect(preview.getByText('See the banners')).toBeVisible();
  await shot(page, '03-news-written');
  // A long screenshot leaves frames below the fold empty: look at the preview itself
  await page.locator('iframe').scrollIntoViewIfNeeded();
  if (process.env.WALK_DIR) await page.screenshot({ path: `${process.env.WALK_DIR}/03c-preview.png` });
  await phone(page, '03b-news-written-phone');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).not.toHaveURL(/new$/);
  await expect(page.getByRole('heading', { name: 'Edit news' })).toBeVisible();

  await page.getByRole('button', { name: 'Send me a test' }).click();
  await expect(page.getByText(/Test sent to/)).toBeVisible();
  await page.getByRole('button', { name: 'Send…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/It goes to 1 partner/)).toBeVisible();
  await shot(page, '04-news-confirm');
  await dialog.getByRole('button', { name: 'Send to 1 partner' }).click();
  // Exactly this heading: the box above has the name in its title too, before anything is saved
  await expect(page.getByRole('heading', { name: `Offer ${run}`, exact: true })).toBeVisible();
  // What the worker does every half minute; the page follows by itself. A running worker may be first
  const { id: newsId } = await prisma.broadcast.findFirstOrThrow({ where: { name: `Offer ${run}` } });
  await runBroadcasts(prisma, { ids: [newsId] });
  await deliverDueEmails(prisma, { affiliateIds: [p.id], bulk: true });
  await expect(page.getByText('Emails sent').locator('..')).toContainText('1', { timeout: 90_000 });
  await expect(page.getByText('None waiting')).toBeVisible({ timeout: 90_000 });
  await shot(page, '05-news-sent');
  await phone(page, '05b-news-sent-phone');
  await page.goto('/admin/broadcasts');
  await expect(page.getByText(`Offer ${run}`)).toBeVisible();
  await shot(page, '06-news-list-sent');
  await phone(page, '06b-news-list-phone');

  // Partner
  await p.page.goto('/affiliate/news');
  await expect(p.page.getByRole('heading', { name: 'A new offer, Test' })).toBeVisible();
  await shot(p.page, '07-partner-news');
  await phone(p.page, '07b-partner-news-phone');
  const found = (await (
    await fetch(
      `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${p.email} subject:"A new offer"`)}`,
    )
  ).json()) as { messages: { ID: string }[] };
  const mail = `${MAILPIT_URL}/api/v1/message/${found.messages[0]?.ID}`;
  const headers = (await (await fetch(`${mail}/headers`)).json()) as Record<string, string[]>;
  expect(headers['List-Unsubscribe-Post']).toEqual(['List-Unsubscribe=One-Click']);
  const { HTML } = (await (await fetch(mail)).json()) as { HTML: string };
  const link = /href="([^"]*\/unsubscribe\?t=[^"]+)"/.exec(HTML)?.[1] as string;
  expect(link).toBeTruthy();
  const out = await newPage(browser);
  await out.goto(link);
  await shot(out, '08-unsubscribe');
  await out.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(out.getByText('You are unsubscribed')).toBeVisible();
  await phone(out, '08b-unsubscribed-phone');
  await page.goto('/admin/broadcasts/new');
  await chooseTag(page);
  await expect(page.getByText(/news emails turned off/)).toBeVisible();

  // Use again, then schedule and take back
  await page.goto('/admin/broadcasts');
  await page.getByRole('link', { name: `Offer ${run}` }).click();
  await page.getByRole('button', { name: 'Use again' }).click();
  await expect(page.getByLabel('Name, for your team only')).toHaveValue(`Offer ${run} (copy)`);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByRole('button', { name: 'Send…' }).click();
  await dialog.getByLabel('Later').click();
  await dialog.getByRole('button', { name: 'Schedule' }).click();
  await expect(page.getByText('Worked out when sending starts')).toBeVisible();
  await shot(page, '09-news-scheduled');
  await page.getByRole('button', { name: 'Back to draft' }).click();
  await dialog.getByRole('button', { name: 'Back to draft' }).click();
  await expect(page.getByRole('heading', { name: 'Edit news' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete draft' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/admin\/broadcasts$/);
});

test('staff set up the bot; a partner connects it and gets a message', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await staffPage(browser);
  await page.goto('/admin/integrations?tab=telegram');
  await expect(page.getByText('Telegram bot for partners')).toBeVisible();
  await shot(page, '10-bot-empty');
  await page.getByLabel('Bot token').fill(token);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('link', { name: /^@fb_\d+_bot$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Check' }).click();
  await shot(page, '11-bot-on');
  await phone(page, '11b-bot-phone');

  const p = await partner(browser);
  await p.page.goto('/affiliate/settings');
  await p.page.getByRole('button', { name: 'Connect Telegram' }).click();
  const open = p.page.getByRole('link', { name: /^Open @fb_/ });
  await expect(open).toBeVisible();
  await shot(p.page, '12-telegram-connect');
  const url = new URL((await open.getAttribute('href')) as string);
  expect(url.hostname).toBe('t.me');
  const chatId = 10_000_000 + Math.floor(Math.random() * 1e9);
  const said = await sim('/telegram/_sim/message', {
    token,
    chatId,
    text: `/start ${url.searchParams.get('start')}`,
    username: 'walker',
  });
  expect(said.reply).toContain('Connected');
  // The page notices by itself
  await expect(p.page.getByText(/Connected to @walker/)).toBeVisible({ timeout: 15_000 });
  await expect(p.page.getByRole('switch', { name: /: Telegram$/ }).first()).toBeVisible();
  await shot(p.page, '13-telegram-connected');
  await phone(p.page, '13b-telegram-phone');
  await p.page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(p.page.getByRole('button', { name: 'Connect Telegram' })).toBeVisible();

  await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('write /newbot to @BotFather')).toBeVisible();
});

test('staff add a Slack channel, test it and pause it; an analyst only looks', async ({ browser }) => {
  const page = await staffPage(browser);
  await page.goto('/admin/integrations?tab=alerts');
  await page.getByRole('button', { name: 'Add channel' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`#risk ${run}`);
  await dialog.getByLabel('Webhook address').fill('https://example.com/hook');
  await shot(page, '14-alerts-add');
  await dialog.getByRole('button', { name: 'Add channel' }).click();
  await expect(page.getByText(/hooks\.slack\.com/).first()).toBeVisible();
  await dialog.getByLabel('Webhook address').fill(`${SIM_URL}/chat/slack/walk-${run}`);
  await dialog.getByRole('button', { name: 'Add channel' }).click();
  const row = page.getByRole('listitem').filter({ hasText: `#risk ${run}` });
  await row.getByRole('button', { name: 'Test' }).click();
  await expect(page.getByText(`Sent. Look in #risk ${run}`)).toBeVisible();
  await shot(page, '15-alerts');
  await phone(page, '15b-alerts-phone');
  await row.getByRole('switch').click();
  await expect(row.getByText('Paused')).toBeVisible();

  const analyst = await staffPage(browser, 'analyst');
  await analyst.goto('/admin/broadcasts');
  await shot(analyst, '16-analyst-news');
});
