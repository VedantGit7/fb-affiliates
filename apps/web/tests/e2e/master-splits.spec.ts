/**
 * Splits a partner sets for their subs, in the browser (SPEC MT-4, lib/master-splits): staff turn
 * it on with a highest share; the partner sets a share for all, makes a group, puts two subs in it
 * at once and gives one a share of their own, at 1280, 800 and 375 wide; staff see the choices on
 * the partner's profile. The brand's settings are put back.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
const post = (page: Page, path: string, data: unknown, method = 'POST') =>
  page.request.fetch(`${BASE_URL}${path}`, { method, data, headers: { origin: BASE_URL } });
const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test.afterAll(async () => {
  await cleanup();
});

test('staff allow partners to set their subs’ split; a partner sets it for all, by group and per sub', async ({
  page,
  browser,
}) => {
  const saved = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { masterSplits: true, masterSplitMax: true },
  });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { masterSplits: false } });
  const subIds: string[] = [];
  let masterId = '';
  try {
    const master = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-msplit' });
    if (!master.affiliate) throw new Error('no affiliate');
    masterId = master.affiliate.id;
    const names = [`Ana Split ${run}`, `Ben Split ${run}`];
    for (const n of names) {
      const s = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-msplit-s' });
      if (!s.affiliate) throw new Error('no affiliate');
      await prisma.user.update({ where: { id: s.user.id }, data: { name: n } });
      subIds.push(s.affiliate.id);
    }
    await prisma.affiliate.updateMany({ where: { id: { in: subIds } }, data: { masterId } });

    // Staff turn it on, with a highest share of 18%
    const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-msplit-a' });
    await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
    expect(
      (await post(page, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
    ).toBe(true);
    const enable = await (
      await post(page, '/api/auth/two-factor/enable', { password: staff.password })
    ).json();
    expect(
      (
        await post(page, '/api/auth/two-factor/verify-totp', {
          code: totp(secretFromOtpauthUri(enable.totpURI)),
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`${BASE_URL}/admin/partners?tab=queue`);
    const row = page.getByTestId('master-splits-setting');
    const sw = row.getByRole('switch', { name: 'Partners set their subs’ split' });
    await expect(sw).not.toBeChecked();
    await sw.click();
    await expect(sw).toBeChecked();
    await row.getByLabel('Highest share').fill('18');
    await expect(row.getByLabel('Highest share')).toHaveValue('18');
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(/Highest share 18%/)).toBeVisible();

    // The partner chooses
    const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
    const pp = await ctx.newPage();
    expect(
      (await post(pp, '/api/auth/sign-in/email', { email: master.email, password: master.password })).ok(),
    ).toBe(true);
    await pp.goto(`${BASE_URL}/affiliate/subs`);
    const card = pp.getByTestId('sub-splits');
    await expect(card).toContainText('up to 18%');
    await expect(card.getByTestId('split-sub')).toHaveCount(2);

    await card.getByLabel('Share for all subs (%)').fill('10');
    await card.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(pp.getByText(/10% for all subs: 2 subs’ shares changed/)).toBeVisible();
    await expect(card.getByTestId('split-now').first()).toContainText('10% to you');

    await card.getByRole('button', { name: 'New group' }).click();
    await card.getByLabel('Group name').fill('Top team');
    await card.getByLabel('Share (%)', { exact: true }).fill('15');
    await card.getByRole('button', { name: 'Save group' }).click();
    await expect(card.getByTestId('split-group')).toContainText('Top team');

    // Both at once into the group
    await card.getByText('Select all shown').click();
    const bulk = card.getByTestId('bulk-bar');
    await expect(bulk).toContainText('2 selected');
    await bulk.getByRole('combobox', { name: 'Group for the selected subs' }).click();
    await pp.getByRole('option', { name: 'Top team (15%)' }).click();
    await bulk.getByRole('button', { name: 'Put in group' }).click();
    await expect(pp.getByText(/2 subs updated: 2 subs’ shares changed/)).toBeVisible();
    await expect(bulk).toBeHidden();

    // One with a share of their own
    const ana = card.getByTestId('split-sub').filter({ hasText: names[0] });
    await ana.getByLabel(`Own share of ${names[0]} (%)`).fill('5');
    await ana.getByRole('button', { name: `Save the share of ${names[0]}` }).click();
    await expect(ana.getByTestId('split-now')).toContainText('5% to you');
    await expect(ana.getByTestId('split-now')).toContainText('their own share');
    const ben = card.getByTestId('split-sub').filter({ hasText: names[1] });
    await expect(ben.getByTestId('split-now')).toContainText('15% to you');
    await expect(ben.getByTestId('split-now')).toContainText('group Top team');

    for (const width of [800, 375]) {
      await pp.setViewportSize({ width, height: 900 });
      await expect(card).toBeVisible();
      expect(await noOverflow(pp)).toBeLessThanOrEqual(0);
    }
    await ctx.close();

    const splits = await prisma.affiliateSplit.findMany({
      where: { affiliateId: { in: subIds }, effectiveTo: null },
      select: { affiliateId: true, percent: true, source: true },
    });
    expect(splits.map((s) => [s.affiliateId, s.percent.toString(), s.source]).sort()).toEqual(
      [
        [subIds[0], '5', 'MASTER'],
        [subIds[1], '15', 'MASTER'],
      ].sort(),
    );

    // Staff see the partner's choices and the sub's split as set by the master
    await page.goto(`${BASE_URL}/admin/partners/${masterId}?tab=subs`);
    const choices = page.getByTestId('split-choices');
    await expect(choices).toContainText('For all subs: 10%');
    await expect(choices).toContainText('Top team 15% (2)');
    await page.goto(`${BASE_URL}/admin/partners/${subIds[0]}?tab=subs`);
    // Each change the partner made is a split of its own (10%, then 15%, then 5%)
    await expect(page.getByText('set by the master', { exact: true })).toHaveCount(3);
    await expect(page.getByTestId('split-owner')).toContainText('The master chooses this split');
    await page.setViewportSize({ width: 375, height: 900 });
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  } finally {
    await prisma.brand.update({
      where: { id: DEFAULT_BRAND_ID },
      data: { masterSplits: saved.masterSplits, masterSplitMax: saved.masterSplitMax.toString() },
    });
    await prisma.affiliateSplit.deleteMany({ where: { affiliateId: { in: subIds } } });
    if (masterId) await prisma.masterSubGroup.deleteMany({ where: { masterId } });
  }
});
