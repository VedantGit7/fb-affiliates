/**
 * Loyalty levels in the browser (step 4.3, GAM-1, PRT-15), at 800px and on a phone: staff change
 * every setting on the plan's screen and partners (or staff) see the new value where it is used;
 * the preview, starting, new rules from a date, giving a level, and the partner's own page in
 * English and Spanish.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomUUID().slice(0, 6);
const source = `loye2e_${run}`;
const TABLET = { width: 800, height: 1000 };
const PHONE = { width: 390, height: 844 };
const plans: string[] = [];
const partners: string[] = [];
let commissionPlan: { id: string; name: string };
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
      await page.screenshot({ path: `${process.env.WALK_DIR}/loyalty-${name}-${k}.png`, fullPage: true });
  }
  await page.setViewportSize(TABLET);
}
const post = (context: BrowserContext, path: string, data: unknown) =>
  context.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

async function partner(name: string) {
  const u = await createTestUser({ role: 'AFFILIATE', prefix: 'loye2e' });
  await prisma.user.update({ where: { id: u.user.id }, data: { name } });
  const id = u.affiliate?.id as string;
  partners.push(id);
  return { ...u, id, name, code: u.affiliate?.referralCode as string };
}
async function signInStaff(context: BrowserContext) {
  const s = await createTestUser({ role: 'ADMIN', prefix: 'loye2e' });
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
const save = async (page: Page, say: RegExp | string = 'Saved') => {
  await page.getByTestId('loyalty-save').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(say).first()).toBeVisible();
  await expect(page.getByTestId('loyalty-save')).toBeHidden();
};

test.beforeAll(async () => {
  before = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { portalLanguages: true, planChangeApproval: true },
  });
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { portalLanguages: ['es'], planChangeApproval: false },
  });
  commissionPlan = await prisma.commissionPlan.create({
    data: { name: `VIP ${run}`, type: 'REVSHARE', revSharePercent: '20', revShareScope: 'ALL_PURCHASES' },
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
  await prisma.loyaltyDecision.deleteMany({ where: { planId: { in: plans } } });
  await prisma.loyaltyStanding.deleteMany({ where: { planId: { in: plans } } });
  await prisma.loyaltyPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
  await prisma.commissionPlan.delete({ where: { id: commissionPlan.id } });
});

test('staff change every setting, preview, start, and partners see it all', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const ana = await partner('Ana Walk');
  const ben = await partner('Ben Walk');
  const out = await partner('Olga Out');
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const lastMonth = new Date(monthStart.getTime() - 4 * 86_400_000);
  for (let i = 0; i < 3; i++) await sale(ana.code, lastMonth);
  await sale(ben.code, lastMonth);

  await signInStaff(page.context());
  await page.goto('/admin/loyalty');
  await page.getByRole('button', { name: 'New loyalty plan' }).click();
  await page.waitForURL(/\/admin\/loyalty\/.+/);
  plans.push(page.url().split('/').pop() as string);
  await expect(page.getByTestId('loyalty-state')).toHaveText('Draft, not started');
  await shot(page, 'draft');

  // ── Name and texts, in both languages
  await page.getByLabel('Plan name (English)').fill('Beyond Circle');
  await page.getByLabel('Plan name (Español)').fill('Círculo Beyond');
  await page.getByLabel('Description (English)').first().fill('Grow with us, month after month.');
  await page.getByLabel('Description (Español)').first().fill('Crece con nosotros, mes a mes.');

  // ── Levels: rename, look, conditions, rewards
  const level = (i: number) => page.getByTestId(`level-${i}`);
  await level(1)
    .getByRole('button', { name: /Bronze/ })
    .first()
    .click();
  await level(1).getByLabel('Level name (English)').fill('Explorer');
  await level(1).getByLabel('Level name (Español)').fill('Explorador');
  await level(1).getByLabel('Colour').fill('#0f766e');
  await level(1).getByRole('button', { name: 'Icon star' }).click();
  await level(1).getByLabel('Description (English)').fill('Where everybody starts.');
  await level(2)
    .getByRole('button', { name: /Silver/ })
    .first()
    .click();
  await level(2).getByLabel('Level name (English)').fill('Navigator');
  await level(2).getByLabel('Level name (Español)').fill('Navegante');
  await level(2).getByLabel('Enter Navigator: value').fill('2');
  await level(2).getByLabel('Stay Navigator: value').fill('1');
  await level(2).getByLabel('Extra RevShare points (%)').fill('3');
  await level(2).getByLabel('Extra per CPA (USD)').fill('7.5');
  await level(2).getByLabel('Extra on commission (%)').fill('10');
  await level(2).getByLabel('Bonus (USD)').fill('150');
  await pick(page, 'Navigator: bonus when', 'Each time they move up to it');
  await shot(page, 'level');
  // A fourth level, with a second condition and a commission plan; moved below Gold; Gold taken out
  await page.getByRole('button', { name: 'Add level' }).click();
  await level(4).getByLabel('Level name (English)').fill('Captain');
  await level(4).getByRole('button', { name: 'Enter Captain: add condition' }).click();
  await page.getByRole('combobox', { name: 'Enter Captain: KPI' }).nth(1).click();
  await page.getByRole('option', { name: 'Net sales', exact: true }).click();
  await page.getByLabel('Enter Captain: value').nth(1).fill('9000');
  await pick(page, 'Enter Captain: match', 'Any one of these');
  await pick(page, 'Captain: commission plan', commissionPlan.name);
  await page.getByRole('button', { name: 'Move Captain lower' }).click();
  await expect(level(3)).toContainText('Captain');
  await level(4).getByRole('button', { name: /Gold/ }).first().click();
  await page.getByRole('button', { name: 'Remove Gold' }).click();
  await expect(level(4)).toBeHidden();

  // ── When and how levels are decided
  await page.getByLabel(/^Results count over the last/).fill('2');
  await page.getByLabel(/^Grace:/).fill('3');
  await pick(page, 'Moving down', 'One level at a time');
  await pick(page, 'At the start', 'Levels from past results, with bonuses');
  await page.getByLabel(/^Hold bonuses for/).fill('4');
  await page.getByLabel(/^A level’s commission plan replaces/).click();

  // ── Who takes part
  await page.getByLabel('Only these partners').fill(`${ana.code}, ${ben.code}, ${out.code}`);
  await page.getByLabel('Never these partners').fill(out.code);
  await page.getByLabel(/^Order between plans/).fill('1');
  await save(page);
  await page.reload();
  await expect(page.getByLabel('Plan name (Español)')).toHaveValue('Círculo Beyond');
  await expect(page.getByLabel(/^Grace:/)).toHaveValue('3');
  await expect(page.getByLabel(/^Hold bonuses for/)).toHaveValue('4');
  await expect(level(2)).toContainText(
    '+3 RevShare points, +$7.50 per CPA, +10% on commission, $150 bonus each time it is reached',
  );
  await expect(level(3)).toContainText(
    'To enter: Purchases at least 30 or Net sales at least $9,000Gives: plan “VIP',
  );

  // ── Preview: Ana had 3 sales last month, so she starts at Navigator with its bonus
  await page.getByRole('tab', { name: 'Preview' }).click();
  await pick(page, 'Preview periods', '1 month');
  await page.getByRole('button', { name: 'Work it out' }).click();
  const preview = page.getByTestId('loyalty-preview');
  await expect(preview).toContainText('2 partners would take part', { timeout: 30_000 });
  await expect(page.getByTestId('preview-total')).toHaveText('$150');
  await expect(preview).toContainText('Ana Walk');
  await shot(page, 'preview');

  // ── Start
  await page.getByRole('button', { name: 'Start…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByTestId('loyalty-state')).toHaveText('Running');
  await page.getByRole('tab', { name: 'Partners' }).click();
  await expect(page.getByTestId(`standing-${ana.code}`)).toContainText('Navigator');
  await expect(page.getByTestId(`standing-${ben.code}`)).toContainText('Explorer');
  await expect(page.getByTestId(`standing-${out.code}`)).toBeHidden();
  await shot(page, 'partners');

  // ── The partner's side
  const own = await browser.newContext({
    viewport: TABLET,
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'x-forwarded-for': testIp() },
  });
  const portal = await own.newPage();
  await post(own, '/api/auth/sign-in/email', { email: ana.email, password: ana.password });
  await portal.goto('/affiliate');
  const card = portal.getByTestId('loyalty-card');
  await expect(card).toContainText('Beyond Circle');
  await expect(card).toContainText('Navigator');
  await expect(card).toContainText('Captain');
  await shot(portal, 'dashboard');
  await card.getByRole('link', { name: 'See the levels' }).click();
  const now = portal.getByTestId('loyalty-now');
  await expect(now).toContainText('Grow with us, month after month.');
  await expect(now).toContainText('over the last 2 months');
  await expect(now).toContainText('$150 in bonuses');
  await expect(portal.getByTestId('level-1')).toContainText('Where everybody starts.');
  await expect(portal.getByTestId('level-2')).toContainText('You are here');
  await expect(portal.getByTestId('level-2')).toContainText('+3 points of RevShare on your sales');
  await expect(portal.getByTestId('level-2')).toContainText('+$7.50 on every CPA');
  await expect(portal.getByTestId('level-2')).toContainText('+10% on your commission');
  await expect(portal.getByTestId('level-2')).toContainText('A bonus of $150 each time you move up to it');
  await expect(portal.getByTestId('level-3')).toContainText(`The commission plan ${commissionPlan.name}`);
  await shot(portal, 'mine');
  // In Spanish, with staff's own names where they wrote them
  await prisma.user.update({ where: { id: ana.user.id }, data: { locale: 'es' } });
  await portal.reload();
  await expect(now).toContainText('Círculo Beyond');
  await expect(now).toContainText('Navegante');
  await expect(now).toContainText('Crece con nosotros, mes a mes.');
  await expect(portal.getByTestId('level-1')).toContainText('Explorador');
  await expect(portal.getByTestId('level-3')).toContainText('Captain');
  await expect(portal.getByTestId('level-2')).toContainText('Estás aquí');
  await shot(portal, 'mine-es');
  await prisma.user.update({ where: { id: ana.user.id }, data: { locale: 'en' } });

  // ── A name at once; new rules from the next month, then cancelled
  await page.getByRole('tab', { name: 'Plan', exact: true }).click();
  await level(1)
    .getByRole('button', { name: /Explorer/ })
    .first()
    .click();
  await level(1).getByLabel('Level name (English)').fill('Scout');
  await save(page);
  await portal.reload();
  await expect(portal.getByTestId('level-1')).toContainText('Scout');
  await level(2)
    .getByRole('button', { name: /Navigator/ })
    .first()
    .click();
  await level(2).getByLabel('Bonus (USD)').fill('175');
  await expect(page.getByLabel('The new rules count from')).toBeVisible();
  await page.getByLabel('Note (staff only)').fill('A little more');
  await shot(page, 'save');
  await save(page, /The new rules count from/);
  await expect(page.getByTestId('loyalty-planned')).toBeVisible();
  await portal.reload();
  await expect(portal.getByTestId('loyalty-upcoming')).toContainText('A bonus of $175');
  await expect(portal.getByTestId('level-2').first()).toContainText('A bonus of $150');
  await page.getByRole('button', { name: 'Cancel this change' }).click();
  await expect(page.getByTestId('loyalty-planned')).toBeHidden();

  // ── Staff give Ben a level, and it shows on his page
  await page.getByRole('tab', { name: 'Partners' }).click();
  await page.getByRole('button', { name: 'Change level of Ben Walk' }).click();
  await pick(page, 'New level', 'Navigator');
  await page.getByLabel('Fixed: results do not change it.', { exact: false }).check();
  await page.getByLabel('Reason (staff only)').fill('Promised at the conference');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId(`standing-${ben.code}`)).toContainText('Promised at the conference');
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByText('Promised at the conference').first()).toBeVisible();
  await shot(page, 'history');
  await page.goto(`/admin/partners/${ben.id}?tab=plans`);
  await expect(page.getByTestId('partner-loyalty')).toContainText('Navigator');
  await expect(page.getByTestId('partner-loyalty')).toContainText('Promised at the conference');
  await shot(page, 'partner');

  // ── End: the portal has no level any more
  await page.goto('/admin/loyalty');
  await shot(page, 'list');
  await page.getByRole('link', { name: 'Beyond Circle' }).first().click();
  await page.getByRole('button', { name: 'End…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End', exact: true }).click();
  await expect(page.getByTestId('loyalty-state')).toHaveText('Ended');
  await portal.reload();
  await expect(portal.getByText('There are no partner levels at the moment.')).toBeVisible();
  await own.close();
});
