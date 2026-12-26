/**
 * Refer a friend in the browser (step 4.5, RAF-1 to RAF-3, BEY-15), at 800px and on a phone: staff
 * change every setting on its screen; the new values show where they are used, in the widget on
 * another website, on the friend's link and in the rewards. Then a friend joins through the link
 * and buys, staff approve, both get their reward once, a refund takes it back, and a held purchase
 * is decided in the review queue. Partner money never moves.
 * The programme is one per brand, so this file puts the brand's own back at the end.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { DEFAULT_BRAND_ID, type FriendProgram, type FriendRulesVersion, type Prisma } from '@fb/db';
import {
  encryptCredentials,
  friendProgram,
  friendRulesAt,
  ingestEvent,
  pushFriendCodes,
  settleFriendRewards,
} from '@fb/ingest';
import { signWidgetToken } from '@fb/shared/friend-tokens';
import { type BrowserContext, expect, type FrameLocator, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, SIM_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const brandId = DEFAULT_BRAND_ID;
const run = randomUUID().slice(0, 6);
const source = `rafe2e_${run}`;
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
/** A website of ours: served by the test, allowed on the settings page */
const SITE = 'http://shop.localhost:4999';
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3300';
const SMALL = `10K test ${run}`;
const BIG = `100K test ${run}`;
let small = '';
let big = '';
let key = '';
let before: {
  program: FriendProgram | null;
  versions: FriendRulesVersion[];
  brand: { portalLanguages: string[]; planChangeApproval: boolean };
};

async function shot(page: Page, name: string) {
  for (const [k, size] of [
    ['800', TABLET],
    ['phone', PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    const wide = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - innerWidth,
        ...[...document.querySelectorAll('main')].map((m) => m.scrollWidth - m.clientWidth),
      ),
    );
    expect(wide, `${name} at ${k} is too wide`).toBeLessThanOrEqual(0);
    // The widget's frame is as high and wide as what is in it
    for (const f of page.frames().filter((x) => x.url().includes('/friends/widget')))
      await expect
        .poll(() =>
          f.evaluate(() => [
            scrollY,
            document.documentElement.scrollHeight - innerHeight,
            document.documentElement.scrollWidth - innerWidth,
          ]),
        )
        .toEqual([0, 0, 0]);
    if (process.env.WALK_DIR)
      await page.screenshot({ path: `${process.env.WALK_DIR}/friends-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });
async function signInStaff(context: BrowserContext, staffRole?: string) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'rafe2e', ...(staffRole && { staffRole }) });
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
  return s;
}
async function pick(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
/** Presses save and waits until the server has it */
async function save(page: Page, button: string) {
  const answer = page.waitForResponse(
    (r) => r.url().endsWith('/api/admin/friends') && r.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: button }).click();
  expect((await answer).status(), button).toBe(200);
  await expect(page.getByRole('button', { name: button })).toBeDisabled();
}
const toggle = (page: Page, label: string) => page.getByRole('switch', { name: label, exact: true }).click();

let n = 0;
const send = (type: 'SIGNUP' | 'PURCHASE' | 'REFUND', trader: string, more: Record<string, unknown> = {}) =>
  ingestEvent(
    prisma,
    {
      type,
      externalId: `${type}-${run}-${++n}`,
      occurredAt: new Date(),
      trader: { externalId: trader, country: 'GB' },
      raw: {},
      ...(type === 'PURCHASE' && {
        product: { externalId: `small-${run}` },
        amountCents: 10_000,
        currency: 'USD',
      }),
      ...more,
    } as never,
    { brandId, source, connectorId: null, traderPlatform: 'match_trader' },
  );

let dashboard = '';
const server = createServer((_, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(dashboard);
});
/** The website's page, with the widget for a trader, as its server would make it. */
async function website(page: Page, trader: string, lang: string): Promise<FrameLocator> {
  const token = signWidgetToken({ sub: trader, lang, exp: Math.floor(Date.now() / 1000) + 600 }, key);
  dashboard = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Dashboard</title></head>
<body style="margin:0"><main style="padding:12px"><h1 style="font:600 20px sans-serif">Trader dashboard</h1><div id="invite"></div>
<script src="${API}/friends/widget.js" data-target="invite" data-token="${token}" async></script></main></body></html>`;
  await page.goto(`${SITE}/dashboard`);
  return page.frameLocator('iframe[title="Invite a friend"]');
}

// Codes go to a connected platform that takes promo codes: the Match-Trader simulator, made here
// rather than relying on one other tests left behind
let connectorId = '';
test.beforeAll(async () => {
  await new Promise<void>((ok) => server.listen(4999, ok));
  const conn = await prisma.connector.create({
    data: {
      platform: 'match_trader',
      name: `raf e2e sim ${run}`,
      environment: 'SIMULATOR',
      baseUrl: SIM_URL,
      status: 'ACTIVE',
    },
  });
  connectorId = conn.id;
  await prisma.connector.update({
    where: { id: conn.id },
    data: {
      credentialsEncrypted: encryptCredentials(conn.id, {
        apiToken: process.env.MT_SIM_TOKEN || 'sim-token',
      }),
    },
  });
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { portalLanguages: true, planChangeApproval: true },
  });
  before = {
    brand,
    program: await prisma.friendProgram.findUnique({ where: { brandId } }),
    versions: await prisma.friendRulesVersion.findMany({ where: { brandId } }),
  };
  expect(await prisma.friendReward.count({ where: { brandId } }), 'needs no real rewards').toBe(0);
  await prisma.friendRulesVersion.deleteMany({ where: { brandId } });
  await prisma.friendProgram.deleteMany({ where: { brandId } });
  await prisma.brand.update({
    where: { id: brandId },
    data: { portalLanguages: ['es'], planChangeApproval: false },
  });
  const product = (externalId: string, name: string, priceCents: number) =>
    prisma.product.create({ data: { brandId, externalId, name, priceCents } });
  small = (await product(`small-${run}`, SMALL, 10_000)).id;
  big = (await product(`big-${run}`, BIG, 50_000)).id;
});
test.beforeEach(async ({ page, context }) => {
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await page.setViewportSize(TABLET);
});
test.afterAll(async () => {
  server.close();
  if (connectorId) await prisma.connector.delete({ where: { id: connectorId } }).catch(() => {});
  const mine = { trader: { externalId: { contains: run } } };
  await prisma.friendReward.deleteMany({ where: { brandId, ...mine } });
  await prisma.friendReview.deleteMany({ where: { brandId, event: { source } } });
  await prisma.friendMember.deleteMany({ where: { brandId, ...mine } });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { brandId, externalId: { contains: run } } });
  await prisma.friendRulesVersion.deleteMany({ where: { brandId } });
  await prisma.friendProgram.deleteMany({ where: { brandId } });
  await prisma.product.deleteMany({ where: { id: { in: [small, big] } } });
  if (before.program)
    await prisma.friendProgram.create({ data: before.program as Prisma.FriendProgramUncheckedCreateInput });
  for (const v of before.versions)
    await prisma.friendRulesVersion.create({ data: v as Prisma.FriendRulesVersionUncheckedCreateInput });
  await prisma.brand.update({ where: { id: brandId }, data: before.brand });
  await cleanup();
});

test('staff set everything up, a friend joins and buys, and both are rewarded once', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(15_000);
  const commissions = await prisma.commission.count();
  await signInStaff(page.context());
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Refer a friend' }).click();
  await expect(page.getByTestId('friends-state')).toHaveText('Off');
  await expect(page.getByText('An example to start from')).toBeVisible();
  await shot(page, 'rules-example');

  // ── Rules: rewards per product and for whom
  const every = page.getByTestId('reward-row-1');
  await every.getByLabel('The trader who invited gets: percent').fill('30');
  await pick(page, 'The friend gets: kind', 'Challenge credit');
  await every.getByLabel('The friend gets: amount').fill('25');
  await page.getByRole('button', { name: 'Other rewards for some products' }).click();
  const own = page.getByTestId('reward-row-1');
  await own.getByLabel(BIG).check();
  await own.getByRole('combobox', { name: 'The trader who invited gets: kind' }).click();
  // Cash waits for the lawyer
  await expect(page.getByRole('option', { name: 'Cash' })).toHaveCount(0);
  await page.getByRole('option', { name: 'Challenge credit' }).click();
  await own.getByLabel('The trader who invited gets: amount').fill('75.50');
  await own.getByLabel('The friend gets: percent').fill('15');
  await expect(page.getByTestId('reward-row-2')).toContainText('Every other product');
  await toggle(page, 'Give the friend something off at once');
  await page.getByLabel('Welcome discount').fill('5');
  // ── When a purchase counts
  await page.getByLabel('Days to wait after the purchase').fill('0');
  await page.getByLabel('Purchases per friend that are rewarded').fill('2');
  await page.getByLabel('Smallest sale that counts').fill('50');
  await pick(page, 'If part of the price is refunded', 'Keep it unless all is refunded');
  await page.getByLabel('Days a reward code can be used').fill('45');
  await toggle(page, 'Paid resets count too');
  // ── Who, and how often
  await page.getByLabel('Rewarded friends per trader and month').fill('4');
  await page.locator('#total-none').uncheck();
  await page.getByLabel('Rewarded friends per trader in all').fill('7');
  await toggle(page, 'Only traders who bought can invite');
  await toggle(page, 'Traders of a partner can invite');
  await toggle(page, 'Partners can invite as a trader too');
  await toggle(page, 'A friend who belongs to a partner still gives rewards');
  await pick(page, 'Where traders who invite live', 'Every country except these');
  await page.locator('#member-countries').fill('FR');
  await pick(page, 'Where friends live', 'Only these countries');
  await page.locator('#friend-countries').fill('GB, DE');
  // ── What it costs, then save
  await page.getByRole('button', { name: 'Work it out' }).click();
  const cost = page.getByTestId('friend-preview');
  // 75.50 and 15% of 500; 30% of 100 and 25
  await expect(cost.getByRole('row', { name: BIG })).toContainText(/150\.50.*30\.1%.*75\.50.*15%/);
  await expect(cost.getByRole('row', { name: SMALL })).toContainText(/\$55.*55%.*30%.*\$25/);
  await shot(page, 'rules');
  await page.getByLabel('Note (for staff)').fill('First rules');
  await save(page, 'Save the rules');
  await expect(page.getByTestId('friend-versions')).toContainText('First rules');
  const saved = await friendRulesAt(prisma, brandId, new Date());
  expect(saved?.rules).toEqual({
    rewards: [
      {
        id: expect.any(String),
        productIds: [big],
        referrer: { kind: 'CREDIT', cents: 7550 },
        friend: { kind: 'DISCOUNT', percent: 15 },
      },
      {
        id: 'every',
        productIds: [],
        referrer: { kind: 'DISCOUNT', percent: 30 },
        friend: { kind: 'CREDIT', cents: 2500 },
      },
    ],
    welcomePercent: 5,
    waitDays: 0,
    purchasesPerFriend: 2,
    resets: true,
    minSaleCents: 5000,
    perMonth: 4,
    total: 7,
    needsPurchase: false,
    partnerTradersInvite: false,
    partnersInvite: true,
    memberCountries: { mode: 'except', codes: ['FR'] },
    friendCountries: { mode: 'only', codes: ['DE', 'GB'] },
    partnerTradersCount: true,
    partialRefund: 'KEEP',
    codeDays: 45,
  });

  // ── Set-up: codes, links, approval, fraud rules, the website and its key
  await page.getByRole('tab', { name: 'Set-up' }).click();
  await page.getByLabel('Pattern of a trader’s code').fill('pal');
  await expect(page.getByText('Put {6} once')).toBeVisible();
  await page.getByLabel('Pattern of a trader’s code').fill('pal-{7}');
  await page.getByLabel('Pattern of a reward code').fill('gift-{9}');
  await page.getByLabel('Where a friend’s link leads').fill('http://localhost:3200/_dev/landing?from=friend');
  await page.getByLabel('Days a friend has to sign up after opening the link').fill('12');
  await pick(page, 'When the waiting time is over', 'Approve rewards automatically');
  await pick(page, 'How challenge credit is given', 'Your website books it (webhook)');
  await page.getByRole('switch', { name: /can also type/ }).click();
  await save(page, 'Save codes and links');
  expect((await friendProgram(prisma, brandId)).settings).toMatchObject({
    codePattern: 'PAL-{7}',
    rewardCodePattern: 'GIFT-{9}',
    landingUrl: 'http://localhost:3200/_dev/landing?from=friend',
    linkDays: 12,
    approval: 'AUTO',
    creditBy: 'WEBSITE',
    typedCodes: false,
  });
  // Back to what the rest of this walk needs
  await pick(page, 'When the waiting time is over', 'Staff approve each reward');
  await pick(page, 'How challenge credit is given', 'As a code worth the amount');
  await page.getByRole('switch', { name: /can also type/ }).click();
  await save(page, 'Save codes and links');
  await page.getByLabel('Hold a purchase from').fill('40');
  const burst = page.getByTestId('friend-rule-burst');
  await burst.getByLabel('Points').fill('45');
  await burst.getByLabel('Friends at least').fill('2');
  await burst.getByLabel('Within (hours)').fill('3');
  await page.getByTestId('friend-rule-same_name').getByRole('switch').click();
  await save(page, 'Save the fraud rules');
  await page.getByLabel('Websites that may show it, one per line').fill(`${SITE}/`);
  await save(page, 'Save the websites');
  await expect(page.getByLabel('Websites that may show it, one per line')).toHaveValue(SITE);
  await page.getByRole('button', { name: 'Make a key' }).click();
  key = await page.getByLabel('Signing key').inputValue();
  expect(key).toMatch(/^fbw_/);
  await page.getByRole('button', { name: 'I have stored it' }).click();
  await expect(page.getByText(key)).toHaveCount(0);
  await shot(page, 'setup');

  // ── The widget: parts and order, share buttons, colours, texts in both languages
  await page.getByRole('tab', { name: 'Widget' }).click();
  await page.getByRole('switch', { name: 'How it works' }).click();
  await page.getByRole('button', { name: 'Numbers: up' }).click();
  await page.getByLabel('Facebook').check();
  await page.getByLabel('Telegram').uncheck();
  await page.getByLabel('Buttons', { exact: true }).fill('#7A1FA2');
  await page.getByLabel('Background', { exact: true }).fill('#FFFBF0');
  await page.getByLabel('Boxes', { exact: true }).fill('#F3E9FF');
  await page.getByLabel('Text', { exact: true }).fill('#201030');
  await page.getByLabel('Round corners (pixels)').fill('22');
  await page.getByLabel('Font').fill('Georgia, serif');
  await page.locator('summary', { hasText: /^Top$/ }).click();
  await page.locator('#text-title').fill('Bring a mate');
  const preview = page.frameLocator('iframe[title="Widget preview"]');
  await expect(preview.getByRole('heading', { name: 'Bring a mate' })).toBeVisible();
  // The best one on a typical challenge; it was saved on the rules screen a moment ago
  await expect(preview.getByText('up to 30% off', { exact: false }).first()).toBeVisible();
  await pick(page, 'Language of the texts', 'Español');
  // A translation never says something older than the English text
  await expect(preview.getByRole('heading', { name: 'Bring a mate' })).toBeVisible();
  await page.locator('#text-title').fill('Trae a un colega');
  await expect(preview.getByRole('heading', { name: 'Trae a un colega' })).toBeVisible();
  await save(page, 'Save the widget');
  await shot(page, 'widget');

  await page.getByRole('button', { name: 'Switch on' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Switch on' }).click();
  await expect(page.getByTestId('friends-state')).toHaveText('On');

  // ── A trader opens the widget on the website
  const trader = `anna-${run}`;
  await send('PURCHASE', trader, { occurredAt: new Date(Date.now() - 5000) });
  const visitor = await browser.newContext({ viewport: TABLET });
  const site = await visitor.newPage();
  let box = await website(site, trader, 'es');
  await expect(box.getByRole('heading', { name: 'Trae a un colega' })).toBeVisible();
  await shot(site, 'site-es');
  box = await website(site, trader, 'en');
  await expect(box.getByRole('heading', { name: 'Bring a mate' })).toBeVisible();
  const code = await box.getByLabel('Your code').inputValue();
  expect(code).toMatch(/^PAL-[A-Z2-9]{7}$/);
  const link = await box.getByLabel('Your link').inputValue();
  expect(link).toBe(`http://localhost:3200/f/${code}`);
  await expect(box.getByText('How it works')).toHaveCount(0);
  await expect(box.getByRole('link', { name: 'Facebook' })).toBeVisible();
  await expect(box.getByRole('link', { name: 'Telegram' })).toHaveCount(0);
  await expect(box.getByRole('row', { name: BIG })).toContainText(/\$75\.50 challenge credit.*15% off/);
  await expect(box.getByRole('row', { name: 'Any other challenge' })).toContainText(/30% off.*\$25/);
  const copy = box.getByRole('button', { name: 'Copy' }).first();
  expect(
    await copy.evaluate((b) => {
      const s = getComputedStyle(b);
      return [s.backgroundColor, s.borderRadius, getComputedStyle(b.closest('.fbw') as Element).fontFamily];
    }),
  ).toEqual(['rgb(122, 31, 162)', '22px', 'Georgia, serif']);
  await shot(site, 'site-en');

  // ── The friend follows the link and signs up on the page it leads to
  const ben = await visitor.newPage();
  await ben.goto(link);
  await expect(ben).toHaveURL(/\/_dev\/landing\?from=friend&fbp_friend=/);
  await expect(ben.locator('input[name="fbp_friend"]').first()).toHaveValue(new RegExp(`^${code}\\.`));
  const friendToken = await ben.locator('input[name="fbp_friend"]').first().inputValue();
  const friend = `ben-${run}`;
  await send('SIGNUP', friend, { attribution: { friendToken } });
  const order = `order-${run}`;
  await send('PURCHASE', friend, {
    externalId: order,
    product: { externalId: `big-${run}` },
    amountCents: 50_000,
  });

  // ── Staff see the friend, and approve both rewards
  const member = await prisma.friendMember.findFirstOrThrow({ where: { brandId, code } });
  const only = { memberIds: [member.id] };
  await settleFriendRewards(prisma, only);
  await page.goto('/admin/friends?state=TO_APPROVE');
  const list = page.getByTestId('friend-rewards');
  await expect(list.getByTestId('friend-reward')).toHaveCount(2);
  await expect(list).toContainText('$75.50 challenge credit');
  await expect(list).toContainText('15% off the next challenge');
  await shot(page, 'rewards');
  await page.getByLabel('Select every reward on this page').check();
  await page.getByRole('button', { name: 'Approve selected' }).click();
  await expect(page.getByText('2 rewards approved')).toBeVisible();

  // ── The worker makes the codes and brings them to the trading platform (the simulator)
  await settleFriendRewards(prisma, only);
  const push = await pushFriendCodes(prisma, only);
  expect(push).toMatchObject({ failed: 0 });
  await page.getByRole('button', { name: /^Given/ }).click();
  await expect(list.getByTestId('friend-reward')).toHaveCount(2);
  box = await website(site, trader, 'en');
  await expect(box.getByText(/^Your code: GIFT-[A-Z2-9]{9}$/)).toBeVisible();
  await expect(box.getByText('With it your friend gets 5% off right away.', { exact: false })).toBeVisible();
  await expect(box.getByText('Bought a challenge')).toBeVisible();
  await shot(site, 'site-rewarded');

  // ── People and numbers
  await page.getByRole('tab', { name: 'Friends', exact: true }).click();
  await expect(page.getByTestId('friend-list')).toContainText(friend);
  await shot(page, 'friends');
  await page.getByRole('tab', { name: 'Traders' }).click();
  const row = page.getByTestId('friend-members').locator('li', { hasText: trader });
  await expect(row).toContainText('1 link open · 1 friend · 0 rewards on the way · 1 given');
  await row.getByRole('button', { name: 'Change code' }).click();
  await page.getByLabel('New code').fill(`anna-${run}`);
  await page.getByRole('button', { name: 'Save the code' }).click();
  await expect(row).toContainText(`ANNA-${run}`.toUpperCase());
  await shot(page, 'traders');
  await page.getByRole('tab', { name: 'Report' }).click();
  const report = page.getByTestId('friend-report');
  await expect(report.getByRole('row', { name: trader })).toContainText(/\$500.*\$150\.50.*1.*1.*1.*1/);
  await shot(page, 'report');

  // ── All of it is refunded: both rewards go back
  await send('REFUND', friend, { orderId: order, amountCents: 50_000, currency: 'USD' });
  await page.goto('/admin/friends?state=TAKEN_BACK');
  await expect(list.getByTestId('friend-reward')).toHaveCount(2);
  await expect(list).toContainText('the purchase was refunded');
  box = await website(site, trader, 'en');
  await expect(box.getByText('Taken back: the purchase was refunded')).toBeVisible();

  // ── A burst of friends is held, and decided in the review queue
  const typed = { attribution: { friendCode: `anna-${run}` } };
  for (const who of ['cara', 'dave']) await send('PURCHASE', `${who}-${run}`, typed);
  await page.goto('/admin/fraud');
  await page.getByRole('tab', { name: 'Refer a friend' }).click();
  const held = page.getByTestId('friend-review');
  await expect(held.first()).toContainText('Many friends at once');
  await shot(page, 'held');
  const count = await held.count();
  await held.first().getByRole('button', { name: 'Reject' }).click();
  await page.getByLabel('Why (for staff)').fill('One household');
  await page.getByRole('dialog').getByRole('button', { name: 'Reject' }).click();
  await expect(held).toHaveCount(count - 1);
  await page.getByRole('button', { name: /^Rejected/ }).click();
  await expect(page.getByTestId('friend-reviews')).toContainText('One household');

  // ── Off again: the widget says so, the rewards stay to be seen
  await page.goto('/admin/friends');
  await page.getByRole('button', { name: 'Switch off' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Switch off' }).click();
  await expect(page.getByTestId('friends-state')).toHaveText('Off');
  box = await website(site, trader, 'en');
  await expect(box.getByText('Inviting friends is closed at the moment.')).toBeVisible();
  await expect(box.getByRole('heading', { name: 'Your rewards' })).toBeVisible();
  await visitor.close();
  expect(await prisma.commission.count(), 'partner commissions').toBe(commissions);
});

test('new rules wait for a second person, and each role sees only its part', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await prisma.brand.update({ where: { id: brandId }, data: { planChangeApproval: true } });
  await signInStaff(page.context());
  await page.goto('/admin/friends?tab=rules');
  await page.getByLabel('Days to wait after the purchase').fill('30');
  const later = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 16);
  await page.getByLabel('Counts from').fill(later);
  await page.getByRole('button', { name: 'Save and ask for approval' }).click();
  const waiting = page.getByTestId('friend-rules-waiting');
  await expect(waiting).toContainText('wait for approval');
  await expect(waiting.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  const other = await browser.newContext({
    viewport: TABLET,
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  await signInStaff(other);
  const boss = await other.newPage();
  await boss.goto('/admin/friends?tab=rules');
  await shot(boss, 'approval');
  await boss.getByRole('button', { name: 'Approve' }).click();
  await expect(boss.getByTestId('friend-rules-planned')).toBeVisible();
  await boss.getByRole('button', { name: 'Withdraw' }).click();
  await expect(boss.getByTestId('friend-rules-planned')).toHaveCount(0);
  await other.close();

  // Finance approves rewards and reads the rest
  const money = await browser.newContext({
    viewport: TABLET,
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  await signInStaff(money, 'finance');
  const fin = await money.newPage();
  await fin.goto('/admin/friends?tab=rules');
  await expect(fin.getByTestId('friend-versions')).toBeVisible();
  await expect(fin.getByRole('button', { name: /Save/ })).toHaveCount(0);
  await expect(fin.getByRole('button', { name: 'Switch on' })).toHaveCount(0);
  await expect(fin.getByLabel('Days to wait after the purchase')).toBeDisabled();
  await money.close();
});
