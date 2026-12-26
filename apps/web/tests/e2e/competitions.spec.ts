/**
 * Competitions in the browser (step 4.4, GAM-2, PRT-15), at 800px and on a phone: staff change
 * every setting on the competition's screen and partners (or staff) see the new value where it is
 * used; the preview, publishing, a change with a reason, penalties and disqualification, the
 * approval, and the partner's own pages in English and Spanish.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const source = `cmpe2e_${run}`;
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
const made: string[] = [];
const partners: string[] = [];
let before: { portalLanguages: string[]; planChangeApproval: boolean };

async function shot(page: Page, name: string) {
  for (const [k, size] of [
    ['800', TABLET],
    ['phone', PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    // The page itself, and the main area, which scrolls on its own and would hide what sticks out
    const wide = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - innerWidth,
        ...[...document.querySelectorAll('main')].map((m) => m.scrollWidth - m.clientWidth),
      ),
    );
    expect(wide, `${name} at ${k} is too wide`).toBeLessThanOrEqual(0);
    if (process.env.WALK_DIR)
      await page.screenshot({ path: `${process.env.WALK_DIR}/competition-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

async function partner(name: string) {
  const u = await createTestUser({ role: 'AFFILIATE', prefix: 'cmpe2e' });
  await prisma.user.update({ where: { id: u.user.id }, data: { name } });
  const id = u.affiliate?.id as string;
  partners.push(id);
  return { ...u, id, name, code: u.affiliate?.referralCode as string };
}
async function portalFor(
  browser: import('@playwright/test').Browser,
  who: { email: string; password: string },
) {
  const own = await browser.newContext({
    viewport: TABLET,
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  await post(own, '/api/auth/sign-in/email', { email: who.email, password: who.password });
  return own.newPage();
}
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'cmpe2e' });
  await post(context, '/api/auth/sign-in/email', { email: s.email, password: s.password });
  const on = await (await post(context, '/api/auth/two-factor/enable', { password: s.password })).json();
  await post(context, '/api/auth/two-factor/verify-totp', { code: totp(secretFromOtpauthUri(on.totpURI)) });
}
let n = 0;
async function sale(code: string, at: Date) {
  const id = `${run}-${++n}`;
  for (const type of ['SIGNUP', 'PURCHASE'])
    await ingestEvent(
      prisma,
      {
        type,
        externalId: `${type}-${id}`,
        occurredAt: at,
        trader: { externalId: id, country: 'GB' },
        attribution: { referralCode: code },
        ...(type === 'PURCHASE' && { amountCents: 20_000, currency: 'USD' }),
        raw: {},
      } as never,
      { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source },
      { now: new Date(at.getTime() + 1000) },
    );
}
async function pick(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
const save = async (page: Page) => {
  await page.getByTestId('competition-save').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/^Saved/).first()).toBeVisible();
  await expect(page.getByTestId('competition-save')).toBeHidden();
};
const iso = (d: Date) => d.toISOString().slice(0, 10);
const DAY = 86_400_000;
// Started three days ago and ends in five, in UTC unless a test says otherwise
const today = new Date(`${iso(new Date())}T00:00:00Z`);
const day = (n: number) => iso(new Date(today.getTime() + n * DAY));
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test.beforeAll(async () => {
  before = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { portalLanguages: true, planChangeApproval: true },
  });
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { portalLanguages: ['es'], planChangeApproval: false },
  });
});
test.beforeEach(async ({ page, context }) => {
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  await page.setViewportSize(TABLET);
});
test.afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: before });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: partners } } });
  await prisma.competition.deleteMany({ where: { id: { in: made } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
});

test('staff change every setting, partners compete, and the prizes are approved', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const ana = await partner('Ana Runner');
  const ben = await partner('Ben Runner');
  const out = await partner('Olga Out');
  const at = (d: number) => new Date(today.getTime() + d * DAY + 60_000);
  for (let i = 0; i < 3; i++) await sale(ana.code, at(-2));
  await sale(ben.code, at(-2));
  await sale(ben.code, at(-1));

  await signInStaff(page.context());
  await page.goto('/admin/competitions');
  await page.getByRole('button', { name: 'New competition' }).click();
  await page.waitForURL(/\/admin\/competitions\/.+/);
  const id = page.url().split('/').pop() as string;
  made.push(id);
  await expect(page.getByTestId('competition-state')).toHaveText('Draft');
  await shot(page, 'draft');

  // ── Name, texts, picture, telling partners
  await page.getByLabel('Name (English)').fill('Sprint {year}');
  await page.getByLabel('Name (Español)').fill('Carrera {year}');
  await page.getByLabel('Description (English)').fill('Sell more, win more.');
  await page.getByLabel('Description (Español)').fill('Vende más, gana más.');
  await page.getByLabel('Rules text (English)').fill('Own purchases do not count.');
  await page.getByLabel('Rules text (Español)').fill('Las compras propias no cuentan.');
  await page.locator('#competition-picture').setInputFiles({
    name: 'cup.png',
    mimeType: 'image/png',
    buffer: PNG,
  });
  await expect(page.getByText('Picture saved').last()).toBeVisible();

  // ── Dates
  await page.getByLabel('First day').fill(day(-3));
  await page.getByLabel('Last day').fill(day(5));
  await page.getByLabel('Time zone').selectOption('Europe/London');

  // ── Scoring and ties
  const one = page.getByTestId('score-1');
  await one.getByLabel('Result 1: points').fill('2');
  await one.getByLabel('Result 1: for each').fill('100');
  await page.getByTestId('score-2').getByLabel('Remove result 2').click();
  await page.getByRole('button', { name: 'Add result' }).click();
  await pick(page, 'Result 2: KPI', 'Purchases');
  await page.getByLabel('Result 2: points').fill('1.5');
  await page.getByLabel('Result 2: for each').fill('1');
  await pick(page, 'Tie rule', 'Whoever has more of another result is ahead');
  await pick(page, 'Tie KPI', 'Purchases');

  // ── Prizes
  await page.getByTestId('prize-1').getByLabel('Money (USD)').fill('300');
  await page.getByTestId('prize-1').getByLabel('Prize in words (English)').fill('A laptop');
  await page.getByTestId('prize-1').getByLabel('Prize in words (Español)').fill('Un portátil');
  await page.getByTestId('prize-3').getByLabel('to place').fill('5');
  await page.getByRole('button', { name: 'Add prize' }).click();
  await expect(page.getByTestId('prize-4').getByLabel('Place', { exact: true })).toHaveValue('6');
  await page.getByTestId('prize-4').getByLabel('Remove prize 4').click();
  await page.getByLabel('Points needed to win anything').fill('3');
  await page.getByLabel('Hold money prizes for').fill('0');

  // ── Who takes part, what they see, repeating
  await page.getByLabel('Only these partners').fill(`${ana.code}, ${ben.code}, ${out.code}`);
  await page.getByLabel('Never these partners').fill(out.code);
  await page.getByLabel('Places shown on the leaderboard').fill('1');
  await pick(page, 'Repeat', 'Every month');
  await page.getByLabel('Made … days before it starts').fill('0');
  await page.getByLabel('Publish new rounds by themselves').click();
  await page.getByLabel('No round starts after').fill(day(1));
  await save(page);
  await page.reload();
  const title = `Sprint ${day(-3).slice(0, 4)}`;
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByLabel('Name (Español)')).toHaveValue('Carrera {year}');
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/London');
  await expect(page.getByLabel('Result 2: points')).toHaveValue('1.5');
  await expect(page.getByRole('combobox', { name: 'Tie rule' })).toContainText('more of another result');
  await expect(page.getByLabel('Points needed to win anything')).toHaveValue('3');
  await expect(page.getByLabel('Hold money prizes for')).toHaveValue('0');
  await expect(page.getByTestId('prize-3').getByLabel('to place')).toHaveValue('5');
  await expect(page.getByLabel('Places shown on the leaderboard')).toHaveValue('1');
  await expect(page.getByLabel('No round starts after')).toHaveValue(day(1));
  await expect(page.locator('#competition-publish')).toHaveAttribute('data-state', 'unchecked');
  await shot(page, 'setup');

  // ── Preview on the days so far: Ana 3 sales of $200 = 12 + 4.5, Ben 2 = 8 + 3
  await page.getByRole('tab', { name: 'Preview' }).click();
  await page.getByLabel('From').fill(day(-3));
  await page.getByLabel('To', { exact: true }).fill(day(0));
  await page.getByRole('button', { name: 'Work it out' }).click();
  const preview = page.getByTestId('competition-preview');
  await expect(preview).toContainText('2 partners could take part; 2 had points', { timeout: 30_000 });
  await expect(page.getByTestId('preview-total')).toHaveText('$550');
  await expect(preview.getByRole('row', { name: /Ana Runner/ })).toContainText('16.5');
  await expect(preview.getByRole('row', { name: /Ana Runner/ })).toContainText('$300 and A laptop');
  await shot(page, 'preview');

  // ── Publish
  await page.getByRole('button', { name: 'Publish…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByTestId('competition-state')).toHaveText('Running');
  await page.getByRole('tab', { name: 'Partners' }).click();
  await expect(page.getByTestId(`entry-${ana.code}`)).toContainText('16.5');
  await expect(page.getByTestId(`entry-${ben.code}`)).toContainText('11');
  await shot(page, 'partners');

  // ── The partner's side: Ben sees his own points, the top place by nickname, no other points
  const portal = await portalFor(browser, ben);
  const anas = await portalFor(browser, ana);
  await anas.goto('/affiliate/competitions');
  await anas.getByRole('button', { name: 'Choose a nickname' }).click();
  await anas.getByLabel('Nickname').fill('SpeedQueen');
  await anas.getByRole('button', { name: 'Save' }).click();
  await expect(anas.getByTestId('nickname')).toHaveText('SpeedQueen');
  await shot(anas, 'list');

  await portal.goto('/affiliate');
  await expect(portal.getByTestId('competitions-card')).toContainText(title);
  await expect(portal.getByTestId('competitions-card')).toContainText('Place 2 with 11 points');
  await expect(portal.getByTestId('competitions-card')).toContainText('First prize: $300 + A laptop');
  await shot(portal, 'dashboard');
  await portal.getByTestId(`competition-${id}`).click();
  const board = portal.getByTestId('leaderboard');
  await expect(board).toContainText('SpeedQueen');
  await expect(board).not.toContainText('Ana Runner');
  // Points of others show only once staff switch that on
  await expect(board).not.toContainText('16.5');
  await expect(board.getByRole('row', { name: /\(you\)/ })).toContainText('11$250');
  await expect(portal.getByText('Sell more, win more.')).toBeVisible();
  await expect(portal.getByText('Own purchases do not count.')).toBeVisible();
  await expect(portal.getByText('London time')).toBeVisible();
  await expect(portal.getByText('Net sales: 2 points for each $100')).toBeVisible();
  await expect(portal.getByText('Purchases: 1.5 points each')).toBeVisible();
  await expect(portal.getByText('the partner with more of this is ahead: Purchases')).toBeVisible();
  await expect(portal.getByText('You need at least 3 points to win a prize.')).toBeVisible();
  await expect(portal.getByText('Places 3 to 5')).toBeVisible();
  const picture = await portal.request.get(
    (await portal.locator('main img').first().getAttribute('src')) as string,
  );
  expect(picture.headers()['content-type']).toBe('image/png');
  await shot(portal, 'mine');
  await prisma.user.update({ where: { id: ben.user.id }, data: { locale: 'es' } });
  await portal.reload();
  await expect(portal.getByRole('heading', { name: /^Carrera/ })).toBeVisible();
  await expect(portal.getByText('Vende más, gana más.')).toBeVisible();
  await expect(portal.getByText('Las compras propias no cuentan.')).toBeVisible();
  await expect(portal.getByText('Un portátil').first()).toBeVisible();
  await expect(portal.getByTestId('my-standing')).toContainText('Puesto 2 con 11 puntos');
  await shot(portal, 'mine-es');
  await prisma.user.update({ where: { id: ben.user.id }, data: { locale: 'en' } });

  // ── While it runs: what partners see changes at once, the deal only with a reason
  await page.getByRole('tab', { name: 'Set-up' }).click();
  await expect(page.getByLabel('First day')).toBeDisabled();
  await page.getByLabel('Places shown on the leaderboard').fill('10');
  await page.getByLabel('Show the points of others').click();
  await page.getByLabel('Show real names instead of nicknames').click();
  await page.getByTestId('prize-2').getByLabel('Money (USD)').fill('275');
  await page.getByLabel('Last day').fill(day(6));
  const bar = page.getByTestId('competition-save');
  await expect(bar).toContainText('Partners have seen the prizes and the last day');
  await expect(bar.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByLabel('Reason for the change (English)').fill('A day more and a better second prize');
  await page.getByLabel('Reason for the change (Español)').fill('Un día más y un segundo premio mejor');
  await shot(page, 'save');
  await save(page);
  await page.getByRole('tab', { name: 'Changes' }).click();
  await expect(page.getByText('A day more and a better second prize')).toBeVisible();
  await shot(page, 'changes');
  await portal.reload();
  await expect(board).toContainText('Ana Runner');
  await expect(board).toContainText('16.5');
  const changes = portal.getByTestId('competition-changes');
  await expect(changes).toContainText('A day more and a better second prize');
  await expect(changes).toContainText('$250');
  await shot(portal, 'changed');

  // ── A penalty with a reason, then Ana is disqualified and taken back
  await page.getByRole('tab', { name: 'Partners' }).click();
  await page.getByRole('button', { name: 'Change Ana Runner' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason, which the partner reads (English)').fill('Two own purchases');
  await dialog.getByLabel('Points to take off').fill('6');
  await shot(page, 'penalty');
  await dialog.getByRole('button', { name: 'Take off' }).click();
  await expect(page.getByTestId(`entry-${ana.code}`)).toContainText('10.5');
  await expect(page.getByTestId(`entry-${ben.code}`)).toContainText('$300 and A laptop');
  await anas.goto(`/affiliate/competitions/${id}`);
  await expect(anas.getByTestId('my-points')).toContainText('Taken off: Two own purchases');
  await expect(anas.getByTestId('my-standing')).toContainText('Place 2 with 10.5 points');
  await page.getByRole('button', { name: 'Change Ana Runner' }).click();
  await dialog.getByLabel('Reason, which the partner reads (English)').fill('Fake accounts');
  await dialog.getByRole('button', { name: 'Disqualify' }).click();
  await expect(page.getByTestId(`entry-${ana.code}`)).toContainText('Disqualified');
  await anas.reload();
  await expect(anas.getByTestId('my-standing')).toContainText('You are out of this competition.');
  await expect(anas.getByTestId('my-standing')).toContainText('Reason: Fake accounts');
  await page.getByRole('button', { name: 'Change Ana Runner' }).click();
  await dialog.getByRole('button', { name: 'Take back into the competition' }).click();
  await expect(page.getByTestId(`entry-${ana.code}`)).not.toContainText('Disqualified');
  await page.getByRole('button', { name: 'Change Ana Runner' }).click();
  await dialog.getByRole('button', { name: 'Give back' }).click();
  await expect(page.getByTestId(`entry-${ana.code}`)).toContainText('16.5');

  // ── It ends (the clock is moved in the database); the prizes are approved
  await prisma.competition.update({
    where: { id },
    data: { endDay: day(-1), endsAt: new Date(`${day(0)}T00:00:00Z`) },
  });
  await page.getByRole('button', { name: 'Work out now' }).click();
  await expect(page.getByTestId('competition-state')).toHaveText('Ended, prizes to approve');
  const approval = page.getByTestId('competition-approval');
  await expect(approval).toContainText('$575');
  await shot(page, 'approve');
  await portal.reload();
  await expect(portal.getByTestId('competition-state')).toHaveText('Over, being checked');
  await approval.getByRole('button', { name: 'Approve the prizes…' }).click();
  await dialog.getByLabel('Note (staff only)').fill('Checked with the risk team');
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByTestId('competition-state')).toHaveText('Finished');
  await expect(page.getByTestId('competition-approved')).toContainText('$575');
  await page.getByRole('button', { name: 'Check the ranking again' }).click();
  await expect(page.getByTestId('ranking-check')).toContainText('the same for all 2 partners');
  expect(
    (
      await prisma.commission.findMany({ where: { competitionId: id }, orderBy: { amountCents: 'desc' } })
    ).map((c) => [c.affiliateId, c.amountCents]),
  ).toEqual([
    [ana.id, 30_000],
    [ben.id, 27_500],
  ]);

  // ── The laptop is handed over, and partners see what they won
  await page.getByRole('button', { name: 'Change Ana Runner' }).click();
  await dialog.getByLabel('Note (staff only)').fill('Parcel 42');
  await dialog.getByRole('button', { name: 'Mark as handed over' }).click();
  await expect(page.getByTestId(`entry-${ana.code}`)).toContainText('handed over');
  await shot(page, 'finished');
  await anas.reload();
  await expect(anas.getByTestId('my-standing')).toContainText('You won $300 + A laptop.');
  await expect(anas.getByTestId('my-points')).toContainText('Your prize money is in your earnings');
  await shot(anas, 'won');
  await page.goto(`/admin/partners/${ana.id}?tab=plans`);
  await expect(page.getByTestId('partner-competitions')).toContainText('Place 1, 16.5 points');
  await page.goto('/admin/competitions');
  await expect(page.getByTestId(`competition-${id}`)).toContainText('$575 given');
  await shot(page, 'admin-list');
});

test('partners accept an invitation, join, decline and leave', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const cleo = await partner('Cleo Guest');
  await signInStaff(page.context());
  const create = async (name: string, join: string) => {
    await page.goto('/admin/competitions');
    await page.getByRole('button', { name: 'New competition' }).click();
    await page.waitForURL(/\/admin\/competitions\/.+/);
    const id = page.url().split('/').pop() as string;
    made.push(id);
    await page.getByLabel('Name (English)').fill(name);
    await page.getByLabel('First day').fill(day(0));
    await page.getByLabel('Last day').fill(day(9));
    await pick(page, 'Joining', join);
    return id;
  };
  const publish = async () => {
    await page.getByRole('button', { name: 'Publish…' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
  };
  const closed = await create('Founders cup', 'Only partners you invite, who accept');
  await pick(page, 'Count from', 'From the moment they joined');
  await save(page);
  await publish();
  await expect(page.getByText('Invite at least one partner first, under Partners')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Back' }).click();
  await page.getByRole('tab', { name: 'Partners' }).click();
  await page.getByLabel('Invite partners').fill(cleo.code);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(page.getByTestId(`entry-${cleo.code}`)).toContainText('Invited');
  await publish();
  await expect(page.getByTestId('competition-state')).toHaveText('Running');

  const portal = await portalFor(browser, cleo);
  await portal.goto(`/affiliate/competitions/${closed}`);
  const mine = portal.getByTestId('my-standing');
  await expect(mine).toContainText('You are invited.');
  await expect(mine).toContainText('Your results count from the moment you join.');
  await shot(portal, 'invited');
  await portal.getByRole('button', { name: 'No, thanks' }).click();
  await expect(mine).toContainText('You do not take part.');
  await portal.getByRole('button', { name: 'Take part' }).click();
  await expect(mine).toContainText('You take part. No points yet.');
  await portal.getByRole('button', { name: 'Leave the competition' }).click();
  await expect(mine).toContainText('You do not take part.');

  const open = await create('Open cup', 'Partners join with a button');
  await page.getByLabel('Only these partners').fill(cleo.code);
  await save(page);
  await publish();
  await expect(page.getByTestId('competition-state')).toHaveText('Running');
  await portal.goto(`/affiliate/competitions/${open}`);
  await portal.getByRole('button', { name: 'Take part' }).click();
  await expect(mine).toContainText('You take part. No points yet.');

  // Cancelled with a reason that Cleo reads
  await page.getByRole('button', { name: 'Cancel it…' }).click();
  await page.getByRole('dialog').getByLabel('Reason (English)').fill('Not enough partners');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel the competition' }).click();
  await expect(page.getByTestId('competition-state')).toHaveText('Cancelled');
  await portal.reload();
  await expect(portal.getByText('Reason: Not enough partners')).toBeVisible();
  await shot(portal, 'cancelled');
});
