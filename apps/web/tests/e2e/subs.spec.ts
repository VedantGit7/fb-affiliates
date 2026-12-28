/**
 * Sub-affiliates in the browser (SPEC MT-1, MT-2, MT-3, MT-5, PRT-12, BEY-6): staff make a plan
 * with overrides; a partner sees their sub link and rates and makes an invite link; someone joins
 * with it; staff see the tree, move the new partner off and back under their master, and simulate
 * the chain.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma, setPartnerStatus, signupFields, trackUser } from '../helpers/db';
import { BASE_URL, testIp, uniqueEmail } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';
import { pickCountry } from '../helpers/ui';

const run = randomBytes(3).toString('hex');
const name = `E2E overrides ${run}`;

const post = (page: Page, path: string, data: unknown, method = 'POST') =>
  page.request.fetch(`${BASE_URL}${path}`, { method, data, headers: { origin: BASE_URL } });

test.afterAll(async () => {
  const plan = await prisma.commissionPlan.findFirst({ where: { name } });
  if (plan) {
    await prisma.planAssignment.deleteMany({ where: { planId: plan.id } });
    await prisma.commissionPlan.delete({ where: { id: plan.id } });
  }
  await cleanup();
});

test('a partner invites a sub, staff see and move them, and the simulator shows the chain', async ({
  page,
  browser,
}) => {
  await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': testIp() });
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-subs' });
  const master = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-subm' });
  if (!master.affiliate) throw new Error('no affiliate');
  const masterCode = master.affiliate.referralCode;
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: staff.email, password: staff.password })).ok(),
  ).toBe(true);
  const enable = await (await post(page, '/api/auth/two-factor/enable', { password: staff.password })).json();
  expect(
    (
      await post(page, '/api/auth/two-factor/verify-totp', {
        code: totp(secretFromOtpauthUri(enable.totpURI)),
      })
    ).ok(),
  ).toBe(true);

  // A plan paying 10% on level 1, nothing on level 2 and 2% from level 3 down
  await page.goto(`${BASE_URL}/admin/plans`);
  await page.getByRole('button', { name: 'New plan' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('combobox', { name: 'Plan type' }).click();
  await page.getByRole('option', { name: /^RevShare/ }).click();
  await dialog.getByLabel('RevShare %').fill('20');
  await dialog.getByRole('combobox', { name: 'RevShare scope' }).click();
  await page.getByRole('option', { name: /^All purchases/ }).click();
  const overrides = dialog.getByTestId('overrides');
  await overrides.getByLabel('Pay sub-affiliate overrides').check();
  await expect(overrides.getByLabel('Override level 1')).toHaveValue('10');
  await overrides.getByRole('button', { name: 'Add level' }).click();
  await overrides.getByLabel('Override deeper levels').fill('2');
  await dialog.getByRole('button', { name: 'Create plan' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText(
    'overrides L1 10%, L3+ 2% of subs’ commission',
  );
  const plan = await prisma.commissionPlan.findFirstOrThrow({ where: { name } });
  expect(plan.overrides).toEqual({ basis: 'COMMISSION', levels: ['10', null], deeper: '2' });
  await prisma.planAssignment.create({
    data: { planId: plan.id, affiliateId: master.affiliate.id, effectiveFrom: new Date('2026-01-01') },
  });

  // The partner sees their sub link and rates, and makes a one-use invite link
  const partnerContext = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const pp = await partnerContext.newPage();
  expect(
    (await post(pp, '/api/auth/sign-in/email', { email: master.email, password: master.password })).ok(),
  ).toBe(true);
  await pp.goto(`${BASE_URL}/affiliate`);
  await pp.getByRole('button', { name: 'Sub-affiliates' }).click();
  await expect(pp.getByTestId('sub-link')).toContainText(`/register?sub=${masterCode}`);
  await expect(pp.getByTestId('override-rates')).toContainText('Level 1: 10%');
  await expect(pp.getByTestId('override-rates')).toContainText('Level 3 and deeper: 2%');
  await pp.getByRole('button', { name: 'New invite link' }).click();
  await pp.getByLabel('Name (optional)').fill('Webinar');
  await pp.getByLabel('Uses (optional)').fill('1');
  await pp.getByRole('button', { name: 'Make the link' }).click();
  const invite = pp.getByTestId('invite').filter({ hasText: 'Webinar' });
  await expect(invite).toContainText('Working');
  const code = (await prisma.partnerInvite.findFirstOrThrow({ where: { masterId: master.affiliate.id } }))
    .code;

  // Someone joins with it
  const visitor = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const vp = await visitor.newPage();
  await vp.goto(`${BASE_URL}/register?invite=${code}`);
  await expect(vp.getByTestId('join-banner')).toContainText('invited you');
  const email = uniqueEmail(`e2e-sub-${run}`);
  await vp.getByLabel('Full name').fill(`Sid Sub ${run}`);
  await vp.getByLabel('Email address').fill(email);
  await vp.getByLabel('Password', { exact: true }).fill('a-long-password-1');
  await vp.getByLabel('Confirm password').fill('a-long-password-1');
  await pickCountry(vp, 'Country of residence', 'UK', 'United Kingdom');
  await vp.getByRole('checkbox', { name: /accept the Partner Agreement/ }).check();
  await vp.getByRole('button', { name: 'Submit application' }).click();
  await expect(vp.getByText('Application received')).toBeVisible();
  const joined = await prisma.user.findUniqueOrThrow({ where: { email }, include: { affiliates: true } });
  trackUser(joined.id);
  const sub = joined.affiliates[0];
  if (!sub) throw new Error('no sub made');
  expect(sub.masterId).toBe(master.affiliate.id);
  await setPartnerStatus(joined.id, 'ACTIVE');
  await prisma.planAssignment.create({
    data: { planId: plan.id, affiliateId: sub.id, effectiveFrom: new Date('2026-01-01') },
  });
  await pp.reload();
  await expect(pp.getByTestId('sub-row')).toContainText(`Sid Sub ${run}`);
  await expect(invite).toContainText('Used up');
  await visitor.close();
  await partnerContext.close();

  // Staff see the tree on the master's profile, and move the sub off and back
  await page.goto(`${BASE_URL}/admin/partners/${master.affiliate.id}?tab=subs`);
  await expect(page.getByTestId('sub-row')).toContainText(`Sid Sub ${run}`);
  await expect(page.getByTestId('sub-row')).toContainText('invite link');
  await expect(page.getByTestId('invite').filter({ hasText: 'Webinar' })).toContainText('Used up');

  await page.goto(`${BASE_URL}/admin/partners/${sub.id}?tab=subs`);
  await expect(page.getByTestId('master')).toContainText(masterCode);
  const move = page.getByTestId('move-master');
  await move.getByLabel('Reason').fill('Joined the wrong team');
  await move.getByRole('button', { name: 'Remove the master' }).click();
  await expect(page.getByTestId('master')).toContainText('None: at the top of the tree');
  await move.getByLabel('New master’s referral code').fill(masterCode);
  await move.getByLabel('Reason').fill('Back with their team');
  await move.getByRole('button', { name: 'Move under this master' }).click();
  await expect(page.getByTestId('master')).toContainText(masterCode);
  await expect(page.getByRole('row').filter({ hasText: 'Back with their team' })).toBeVisible();
  // The sub cannot go under their own sub-tree: here, under themselves
  await move.getByLabel('New master’s referral code').fill(sub.referralCode);
  await move.getByLabel('Reason').fill('Loop');
  await move.getByRole('button', { name: 'Move under this master' }).click();
  await expect(page.getByText('a partner cannot be their own master')).toBeVisible();

  // The simulator shows the sub's commission and the master's override
  await page.goto(`${BASE_URL}/admin/plans`);
  await page.getByRole('tab', { name: 'Simulator' }).click();
  await page.getByLabel('Partner (referral code or ID)').fill(sub.referralCode);
  await page.getByLabel(/^Net sale/).fill('100');
  await page.getByRole('button', { name: 'Simulate' }).click();
  await expect(page.getByTestId('sim-level-0').getByTestId('sim-total')).toHaveText('$20.00');
  const level1 = page.getByTestId('sim-level-1');
  await expect(level1).toContainText(`Master, level 1: `);
  await expect(level1).toContainText('Override on RevShare');
  await expect(level1.getByTestId('sim-total')).toHaveText('$2.00');
  await expect(page.getByTestId('sim-chain-total')).toContainText('$22.00');
  await expect(page.getByTestId('sim-warning')).toHaveCount(0);
});

test('a partner approves one applicant and declines another; staff can turn it off', async ({
  page,
  browser,
}) => {
  const saved = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { autoApproveAffiliates: true, subApprovalByMaster: true },
  });
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { autoApproveAffiliates: false, subApprovalByMaster: true },
  });
  try {
    const master = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'e2e-subapp' });
    if (!master.affiliate) throw new Error('no affiliate');
    const code = master.affiliate.referralCode;
    // Two people apply through the partner's sub link
    const names = [`Ana Apply ${run}`, `Dan Decline ${run}`];
    for (const n of names) {
      const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
      const email = uniqueEmail(`e2e-subapp-${run}`);
      const r = await ctx.request.post(`${BASE_URL}/api/auth/register`, {
        headers: { origin: BASE_URL },
        data: { name: n, email, password: 'a-long-password-1', sub: code, ...(await signupFields()) },
      });
      expect(r.ok()).toBe(true);
      const u = await prisma.user.findUniqueOrThrow({ where: { email } });
      trackUser(u.id);
      await ctx.close();
    }

    const partnerContext = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
    const pp = await partnerContext.newPage();
    expect(
      (await post(pp, '/api/auth/sign-in/email', { email: master.email, password: master.password })).ok(),
    ).toBe(true);
    await pp.goto(`${BASE_URL}/affiliate/subs`);
    const card = pp.getByTestId('sub-approvals');
    await expect(card).toContainText('Waiting for your decision');
    await expect(pp.getByTestId('pending-sub')).toHaveCount(2);

    for (const width of [800, 375]) {
      await pp.setViewportSize({ width, height: 900 });
      await expect(card).toBeVisible();
      expect(
        await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
    }
    await pp.setViewportSize({ width: 1280, height: 900 });

    await pp
      .getByTestId('pending-sub')
      .filter({ hasText: names[0] })
      .getByRole('button', { name: 'Approve' })
      .click();
    await expect(pp.getByText(`${names[0]} is approved and can sign in now`)).toBeVisible();
    await expect(pp.getByTestId('pending-sub')).toHaveCount(1);

    await pp
      .getByTestId('pending-sub')
      .filter({ hasText: names[1] })
      .getByRole('button', { name: 'Decline' })
      .click();
    const dialog = pp.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Decline' })).toBeDisabled();
    await dialog.getByLabel('Reason').fill('Not active in trading');
    await dialog.getByRole('button', { name: 'Decline' }).click();
    await expect(dialog).toBeHidden();
    await expect(card).toBeHidden();

    const subs = await prisma.affiliate.findMany({
      where: { masterId: master.affiliate.id },
      include: { user: { select: { name: true } } },
    });
    expect(subs.find((s) => s.user.name === names[0])?.status).toBe('ACTIVE');
    expect(subs.find((s) => s.user.name === names[1])).toMatchObject({
      status: 'REJECTED',
      statusReason: 'Not active in trading',
    });

    // Staff turn it off on the Partners page: the partner then only sees who waits
    const staff = await createTestUser({ role: 'ADMIN', staffRole: 'super_admin', prefix: 'e2e-subapp-s' });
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
    const sw = page.getByRole('switch', { name: 'Partners approve their sub-affiliates' });
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(page.getByText('Only staff approve sub-affiliates', { exact: true })).toBeVisible();
    expect(
      (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).subApprovalByMaster,
    ).toBe(false);

    const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
    const email = uniqueEmail(`e2e-subapp-${run}`);
    await ctx.request.post(`${BASE_URL}/api/auth/register`, {
      headers: { origin: BASE_URL },
      data: {
        name: `Sue Staff ${run}`,
        email,
        password: 'a-long-password-1',
        sub: code,
        ...(await signupFields()),
      },
    });
    trackUser((await prisma.user.findUniqueOrThrow({ where: { email } })).id);
    await ctx.close();
    await pp.reload();
    await expect(card).toContainText('Waiting for approval');
    await expect(card.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await partnerContext.close();
  } finally {
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: saved });
  }
});
