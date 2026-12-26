/**
 * Compliance end to end (SPEC ONB-2, ONB-4, ONB-7, PRT-14, ADM-3): a partner accepts the
 * agreement before using the portal and uploads their tax form; a reviewer rejects it with a
 * reason, then approves the new one, which ends the payment hold; staff publish a new version of
 * an agreement that partners must accept again at their next visit.
 */
import { randomBytes } from 'node:crypto';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL, testIp } from '../helpers/env';
import { secretFromOtpauthUri, totp } from '../helpers/totp';

const run = randomBytes(3).toString('hex');
let profileId: string | null = null;
let agreementTitle = '';

test.afterAll(async () => {
  await cleanup();
  if (profileId) await prisma.complianceProfile.deleteMany({ where: { id: profileId } });
  if (agreementTitle) await prisma.agreement.deleteMany({ where: { title: agreementTitle } });
});

const post = (page: Page, path: string, data: unknown) =>
  page.request.post(`${BASE_URL}${path}`, { data, headers: { origin: BASE_URL } });

async function signedIn(browser: Browser, user: { email: string; password: string }, staff = false) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': testIp() } });
  const page = await context.newPage();
  expect(
    (await post(page, '/api/auth/sign-in/email', { email: user.email, password: user.password })).ok(),
  ).toBe(true);
  if (staff) {
    const enable = await (
      await post(page, '/api/auth/two-factor/enable', { password: user.password })
    ).json();
    const code = totp(secretFromOtpauthUri(enable.totpURI));
    expect((await post(page, '/api/auth/two-factor/verify-totp', { code })).ok()).toBe(true);
  }
  return page;
}

const pdf = (text: string) => ({
  name: 'w8ben.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`),
});

test('a partner accepts the agreement and sends a tax form; a reviewer rejects it, then approves the new one', async ({
  browser,
}) => {
  const partner = await createTestUser({ role: 'AFFILIATE', compliance: 'none', prefix: `e2e-comp-${run}` });
  const affiliateId = partner.affiliate?.id as string;
  await prisma.affiliate.update({ where: { id: affiliateId }, data: { country: 'DE' } });
  await prisma.user.update({ where: { id: partner.user.id }, data: { name: `Cora Compliance ${run}` } });

  // The portal starts with the agreement
  const p = await signedIn(browser, partner);
  await p.goto(`${BASE_URL}/affiliate`);
  const gate = p.getByTestId('agreement-gate');
  await expect(gate).toContainText('Please accept the partner agreement');
  await expect(gate.getByTestId('agreement-text')).toContainText('DRAFT FOR LEGAL REVIEW');
  await expect(p.getByRole('button', { name: 'Accept and continue' })).toBeDisabled();
  await p.getByRole('checkbox', { name: /accept the Partner Agreement/ }).check();
  await p.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(gate).toBeHidden();
  await expect(p.getByRole('button', { name: 'Compliance', exact: true })).toBeVisible();

  // The tax form, from the Compliance page
  await p.getByRole('button', { name: 'Compliance', exact: true }).click();
  await expect(p.getByTestId('payments-held')).toContainText('Tax form (W-8BEN): missing');
  const taxItem = p.getByTestId('compliance-item').filter({ hasText: 'W-8BEN' });
  await taxItem.getByRole('button', { name: 'Upload' }).click();
  await p.getByLabel('File').setInputFiles(pdf('first try'));
  await p.getByRole('dialog').getByRole('button', { name: 'Upload' }).click();
  await expect(taxItem.getByTestId('item-status')).toHaveText('In review');

  // A reviewer (risk team) rejects it with a reason
  const reviewer = await createTestUser({ role: 'ADMIN', staffRole: 'risk', prefix: `e2e-comp-${run}` });
  const s = await signedIn(browser, reviewer, true);
  await s.goto(`${BASE_URL}/admin/compliance`);
  const card = s.getByTestId('document').filter({ hasText: `Cora Compliance ${run}` });
  await expect(card).toContainText('w8ben.pdf');
  await card.getByRole('button', { name: 'Reject' }).click();
  await expect(s.getByRole('dialog').getByRole('button', { name: 'Reject' })).toBeDisabled();
  await s.getByLabel('Why').fill('The form is not signed');
  await s.getByRole('dialog').getByRole('button', { name: 'Reject' }).click();
  await expect(card).toBeHidden();

  // The partner reads why and sends a new one
  await p.reload();
  await expect(taxItem.getByTestId('item-status')).toHaveText('Rejected');
  await expect(taxItem).toContainText('The form is not signed');
  await taxItem.getByRole('button', { name: 'Upload new' }).click();
  await p.getByLabel('File').setInputFiles(pdf('signed'));
  await p.getByRole('dialog').getByRole('button', { name: 'Upload' }).click();
  await expect(taxItem.getByTestId('item-status')).toHaveText('In review');

  // Approved, valid to the end of the third year after signing
  await s.reload();
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(s.getByLabel('Valid until')).toHaveValue(`${new Date().getUTCFullYear() + 3}-12-31`);
  await s.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(card).toBeHidden();

  await p.reload();
  await expect(p.getByText('All done')).toBeVisible();
  await expect(p.getByTestId('payments-held')).toBeHidden();
  await expect(p.getByTestId('compliance-badge')).toHaveText('Complete');

  // Staff see it all on the partner's Compliance tab
  await s.goto(`${BASE_URL}/admin/partners/${affiliateId}?tab=compliance`);
  const tab = s.getByTestId('compliance-tab');
  await expect(tab.getByTestId('compliance-badge')).toHaveText('Complete');
  await expect(tab.getByTestId('partner-acceptances')).toContainText('Partner Agreement, version 1');
  await expect(tab.getByTestId('partner-documents')).toContainText('The form is not signed');
});

test('staff publish a new version of an agreement, and partners accept it at their next visit', async ({
  browser,
}) => {
  agreementTitle = `Marketing rules ${run}`;
  const staff = await createTestUser({ role: 'ADMIN', staffRole: 'risk', prefix: `e2e-comp-${run}` });
  const s = await signedIn(browser, staff, true);

  // A new agreement, written and published from the Agreements tab
  await s.goto(`${BASE_URL}/admin/compliance?view=agreements`);
  await s.getByRole('button', { name: 'New agreement' }).click();
  await s.getByLabel('Title').fill(agreementTitle);
  await s
    .getByLabel('Text')
    .fill('1. Partners do not promise profits.\n\n2. Partners show the risk warning.');
  await s.getByRole('button', { name: 'Save draft' }).click();
  const card = s.getByTestId('agreement').filter({ hasText: agreementTitle });
  await expect(card).toContainText('Not published');
  await card.getByRole('button', { name: 'Publish version 1' }).click();
  await s.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(card).toContainText('Version 1 in use');

  // Partners in Liechtenstein are asked for it
  const agreement = await prisma.agreement.findFirstOrThrow({ where: { title: agreementTitle } });
  const profile = await prisma.complianceProfile.create({
    data: {
      name: `Liechtenstein ${run}`,
      countries: ['LI'],
      requirements: {
        create: [
          { type: 'AGREEMENT', agreementId: 'agr_partner', label: 'Partner Agreement', sortOrder: 0 },
          { type: 'AGREEMENT', agreementId: agreement.id, label: agreementTitle, sortOrder: 1 },
        ],
      },
    },
  });
  profileId = profile.id;
  const partner = await createTestUser({ role: 'AFFILIATE', prefix: `e2e-comp-${run}` });
  await prisma.affiliate.update({ where: { id: partner.affiliate?.id as string }, data: { country: 'LI' } });
  const { markCompliant } = await import('@fb/engine');
  await markCompliant(prisma, partner.affiliate?.id as string);
  const p = await signedIn(browser, partner);
  await p.goto(`${BASE_URL}/affiliate`);
  await expect(p.getByRole('button', { name: 'Compliance', exact: true })).toBeVisible();

  // Version 2, which everyone must accept again
  await s.reload();
  await card.getByRole('button', { name: 'Write a new version' }).click();
  await s.getByLabel('What changed (partners see this)').fill('Adds rule 3 on social media');
  await s
    .getByLabel('Text')
    .fill(
      '1. Partners do not promise profits.\n\n2. Partners show the risk warning.\n\n3. Partners label paid posts.',
    );
  await s.getByRole('button', { name: 'Save draft' }).click();
  await card.getByRole('button', { name: 'Publish version 2' }).click();
  await expect(s.getByLabel(/Partners must accept it again/)).toBeChecked();
  await s.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(card).toContainText('Version 2 in use');

  await p.reload();
  const gate = p.getByTestId('agreement-gate');
  await expect(gate).toContainText('Our partner agreement has changed');
  await expect(gate).toContainText('What changed: Adds rule 3 on social media');
  await expect(gate).toContainText('3. Partners label paid posts.');
  await p.getByRole('checkbox', { name: new RegExp(`accept the ${agreementTitle}`) }).check();
  await p.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(gate).toBeHidden();
  await expect(p.getByRole('button', { name: 'Compliance', exact: true })).toBeVisible();

  await s.reload();
  await expect(card.getByTestId('agreement-versions')).toContainText('1 acceptance');
});
