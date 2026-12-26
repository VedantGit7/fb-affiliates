/**
 * Finance depth through the running app (P2 step 2.7): a partner adds a second payout method in
 * euros and confirms it from the email, splits payments across both, and asks to be paid; the
 * payment needs a Risk sign-off before finance can approve it, waits for a euro rate, is exported
 * one row per transfer and settled part by part; the self-billing invoice is issued and both sides
 * can download it. The brand's settings and any rate the test replaced are put back afterwards.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type Prisma } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';
import { linkFromEmail, waitForEmail } from '../helpers/mailpit';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let finance: Staff;
let risk: Staff;
let marketing: Staff;
const partner = new TestClient();
const other = new TestClient();
let affiliate: { id: string; referralCode: string };
let partnerEmail = '';
const run = randomBytes(3).toString('hex');
const address = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const iban = 'DE89370400440532013000';
const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);

let brandBefore: Prisma.BrandGetPayload<{
  select: { approvalSettings: true; paymentRequests: true; splitPayments: true; invoiceSettings: true };
}>;
let eurBefore: { usdPerUnit: Prisma.Decimal; source: string } | null = null;

beforeAll(async () => {
  [admin, finance, risk, marketing] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('finance'),
    signInStaff('risk'),
    signInStaff('marketing'),
  ]);
  const made = await createTestUser({ role: 'AFFILIATE', prefix: 'fdep' });
  if (!made.affiliate) throw new Error('no affiliate');
  affiliate = made.affiliate;
  partnerEmail = made.email;
  expect((await partner.signIn(made.email, made.password)).status).toBe(200);
  const second = await createTestUser({ role: 'AFFILIATE', prefix: 'fdep2' });
  expect((await other.signIn(second.email, second.password)).status).toBe(200);
  brandBefore = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { approvalSettings: true, paymentRequests: true, splitPayments: true, invoiceSettings: true },
  });
  eurBefore = await prisma.fxRate.findUnique({
    where: { currency_rateDate: { currency: 'EUR', rateDate: today } },
    select: { usdPerUnit: true, source: true },
  });
});

afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: {
      approvalSettings: brandBefore.approvalSettings ?? {},
      paymentRequests: brandBefore.paymentRequests,
      splitPayments: brandBefore.splitPayments,
      invoiceSettings: brandBefore.invoiceSettings ?? {},
    },
  });
  const key = { currency_rateDate: { currency: 'EUR', rateDate: today } };
  if (eurBefore)
    await prisma.fxRate.update({
      where: key,
      data: { usdPerUnit: eurBefore.usdPerUnit, source: eurBefore.source, createdById: null },
    });
  else await prisma.fxRate.deleteMany({ where: { currency: 'EUR', rateDate: today } });
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: affiliate.id } }),
  ]);
  await cleanup();
});

describe('finance depth', () => {
  let usdtId = '';
  let sepaId = '';
  let paymentId = '';

  it('confirms a new payout method from the email and splits payments across methods', async () => {
    const methods = await partner.request('/api/affiliate/payout-methods');
    const sepa = methods.body.methods.find((m: { methodKey: string }) => m.methodKey === 'bank_sepa');
    expect(sepa).toMatchObject({ currencies: ['EUR'], defaultCurrency: 'EUR' });

    const first = await partner.request('/api/affiliate/payout-accounts', {
      json: { methodKey: 'usdt_trc20', details: { address } },
    });
    expect(first.body.account).toMatchObject({ currency: 'USDT', confirmed: true });
    usdtId = first.body.account.id;

    const wrong = await partner.request('/api/affiliate/payout-accounts', {
      json: { methodKey: 'bank_sepa', details: { accountHolder: 'Fin Test', iban }, currency: 'USD' },
    });
    expect(wrong.status).toBe(400);
    const since = new Date(Date.now() - 1000);
    const second = await partner.request('/api/affiliate/payout-accounts', {
      json: { methodKey: 'bank_sepa', details: { accountHolder: 'Fin Test', iban } },
    });
    expect(second.status).toBe(201);
    expect(second.body.account).toMatchObject({ currency: 'EUR', confirmed: false });
    sepaId = second.body.account.id;
    // Held for its first days, as before; cleared here so the split can be paid now
    await prisma.affiliatePayoutAccount.update({ where: { id: sepaId }, data: { holdUntil: null } });

    const email = await waitForEmail(partnerEmail, since);
    expect(email.Subject).toMatch(/Confirm the payout method/);
    const link = new URL(await linkFromEmail(email, '/affiliate/payouts?confirm='));
    const token = link.searchParams.get('confirm') ?? '';
    expect(
      (await partner.request('/api/affiliate/payout-accounts/confirm', { json: { token: `${token}x` } }))
        .status,
    ).toBe(400);
    // Another partner cannot use the link
    expect((await other.request('/api/affiliate/payout-accounts/confirm', { json: { token } })).status).toBe(
      400,
    );
    const ok = await partner.request('/api/affiliate/payout-accounts/confirm', { json: { token } });
    expect(ok.status).toBe(200);
    expect(
      (await partner.request(`/api/affiliate/payout-accounts/${sepaId}/resend`, { json: {} })).status,
    ).toBe(409);

    // Splitting needs the brand to allow it
    const split = {
      splits: [
        { accountId: usdtId, percent: 60 },
        { accountId: sepaId, percent: 40 },
      ],
    };
    expect(
      (await partner.request('/api/affiliate/payout-accounts/split', { method: 'PUT', json: split })).status,
    ).toBe(403);
    // Approval stages, splitting and requests are payment settings (settings.manage)
    expect(
      (
        await finance.client.request('/api/admin/payment-settings', {
          method: 'PATCH',
          json: { splitPayments: true },
        })
      ).status,
    ).toBe(403);
    const settings = await admin.client.request('/api/admin/payment-settings', {
      method: 'PATCH',
      json: {
        splitPayments: true,
        paymentRequests: true,
        approvalSettings: {
          risk: { enabled: true, riskLevels: [] },
          marketing: { enabled: false, riskLevels: [] },
          separateStaff: true,
        },
      },
    });
    expect(settings.status).toBe(200);
    expect(settings.body).toMatchObject({
      splitPayments: true,
      approvalSettings: { risk: { enabled: true } },
    });
    const bad = {
      splits: [
        { accountId: usdtId, percent: 60 },
        { accountId: sepaId, percent: 30 },
      ],
    };
    expect(
      (await partner.request('/api/affiliate/payout-accounts/split', { method: 'PUT', json: bad })).status,
    ).toBe(400);
    expect(
      (await partner.request('/api/affiliate/payout-accounts/split', { method: 'PUT', json: split })).status,
    ).toBe(200);
    const list = await partner.request('/api/affiliate/payout-accounts');
    expect(list.body.accounts.map((a: { splitPercent: number | null }) => a.splitPercent)).toEqual([60, 40]);
  });

  it('lets the partner ask to be paid, needs a Risk sign-off, and waits for a euro rate', async () => {
    const before = await partner.request('/api/affiliate/payment-request');
    expect(before.body).toMatchObject({
      enabled: true,
      canRequest: false,
      reason: expect.stringMatching(/Nothing/),
    });
    await prisma.commission.create({
      data: {
        brandId: DEFAULT_BRAND_ID,
        affiliateId: affiliate.id,
        amountCents: 50_000,
        rate: 0,
        status: 'READY',
        maturesAt: new Date(Date.now() - 86_400_000),
      },
    });
    expect((await partner.request('/api/affiliate/payment-request')).body).toMatchObject({
      availableCents: 50_000,
      canRequest: true,
    });
    const asked = await partner.request('/api/affiliate/payment-request', { json: {} });
    expect(asked.status).toBe(201);
    paymentId = asked.body.paymentId;
    expect((await partner.request('/api/affiliate/payment-request', { json: {} })).status).toBe(409);

    const atRisk = await risk.client.request('/api/admin/payments?stage=risk&requested=1');
    expect(atRisk.status).toBe(200);
    expect(atRisk.body.payments.map((p: { id: string }) => p.id)).toContain(paymentId);
    const row = atRisk.body.payments.find((p: { id: string }) => p.id === paymentId);
    expect(row.approval).toEqual({ required: ['risk'], next: 'risk' });
    expect(row.preview.parts.map((x: { currency: string }) => x.currency)).toEqual(['USDT', 'EUR']);
    expect(atRisk.body.stageCounts.risk).toBeGreaterThanOrEqual(1);

    const act = (who: Staff, body: Record<string, unknown>) =>
      who.client.request(`/api/admin/payments/${paymentId}`, { json: body });
    const early = await act(finance, { action: 'approve' });
    expect(early.status).toBe(409);
    expect(early.body.error).toMatch(/Risk sign-off/);
    expect((await act(marketing, { action: 'signoff', stage: 'risk' })).status).toBe(403);
    const signed = await act(risk, { action: 'signoff', stage: 'risk', note: 'Traffic looks fine' });
    expect(signed.status).toBe(200);
    expect(signed.body.payment.signOffs).toEqual([
      expect.objectContaining({ stage: 'risk', note: 'Traffic looks fine' }),
    ]);

    // Finance enters today's euro rate (the engine tests cover approving without one)
    expect(
      (
        await marketing.client.request('/api/admin/exchange-rates', {
          json: { currency: 'EUR', unitsPerUsd: 0.8 },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await finance.client.request('/api/admin/exchange-rates', {
          json: { currency: 'XYZ', unitsPerUsd: 1 },
        })
      ).status,
    ).toBe(400);
    const rate = await finance.client.request('/api/admin/exchange-rates', {
      json: { currency: 'EUR', unitsPerUsd: 0.8 },
    });
    expect(rate.status).toBe(201);
    expect(rate.body.usdPerUnit).toBe(1.25);
    const rates = await finance.client.request('/api/admin/exchange-rates');
    expect(rates.body.currencies.find((c: { code: string }) => c.code === 'EUR')).toMatchObject({
      rate: { usdPerUnit: 1.25, source: 'manual', ageDays: 0 },
    });

    const approved = await act(finance, { action: 'approve' });
    expect(approved.status).toBe(200);
    expect(approved.body.payment).toMatchObject({
      status: 'APPROVED',
      methodKey: 'split',
      requestedAt: expect.any(String),
    });
    expect(
      approved.body.payment.parts.map(
        (x: { payoutCurrency: string; amountBaseCents: number; amountPayoutCents: number }) => [
          x.payoutCurrency,
          x.amountBaseCents,
          x.amountPayoutCents,
        ],
      ),
    ).toEqual([
      ['USDT', 30_000, 30_000],
      ['EUR', 20_000, 16_000],
    ]);
  });

  it('exports one row per transfer, settles part by part, and issues the invoice', async () => {
    const cycleId = (await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).cycleId;
    const csv = await finance.client.request(`/api/admin/payments/export?cycleId=${cycleId}`);
    expect(csv.status).toBe(200);
    const [header, ...rows] = String(csv.body).trim().split(/\r?\n/);
    expect(header).toMatch(/^payment_id,part_id,cycle,/);
    expect(rows).toHaveLength(2);
    // Grouped by method for the bank and the wallet
    const eur = rows.find((r) => r.includes(',bank_sepa,')) ?? '';
    expect(eur).toContain(',EUR,160.00,1.25,0.00,company,200.00,');
    expect(eur).toContain(iban);
    const parts = (await finance.client.request(`/api/admin/payments/${paymentId}`)).body.payment.parts;

    // The USDT transfer comes back from the CSV upload; the payment waits for the euro one
    const upload = `payment_id,part_id,status,reference\n${paymentId},${parts[0].id},paid,0xabc${run}\n`;
    const imported = await finance.client.request('/api/admin/payments/import', { json: { csv: upload } });
    expect(imported.body).toMatchObject({ paid: 1, failed: 0 });
    expect((await finance.client.request(`/api/admin/payments/${paymentId}`)).body.payment.status).toBe(
      'APPROVED',
    );

    const since = new Date(Date.now() - 1000);
    const sent = await finance.client.request(`/api/admin/payments/${paymentId}/execution`, {
      json: { action: 'mark_paid', partId: parts[1].id, reference: `SEPA-${run}` },
    });
    expect(sent.status).toBe(200);
    const after = (await finance.client.request(`/api/admin/payments/${paymentId}`)).body.payment;
    expect(after.status).toBe('PAID');
    expect(after.invoice?.number).toMatch(/^SB-\d{4}-\d{6}$/);
    expect((await waitForEmail(partnerEmail, since)).Subject).toMatch(/We sent you/);

    // Invoices: staff list and download; the partner downloads their own only
    const listed = await finance.client.request(`/api/admin/invoices?q=${affiliate.referralCode}`);
    expect(listed.body.invoices).toEqual([
      expect.objectContaining({ number: after.invoice.number, status: 'ISSUED', amountCents: 50_000 }),
    ]);
    const pdf = await finance.client.request(`/api/admin/invoices/${after.invoice.id}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(String(pdf.body).startsWith('%PDF-')).toBe(true);
    const mine = await partner.request('/api/affiliate/invoices');
    expect(mine.body.invoices.map((i: { id: string }) => i.id)).toEqual([after.invoice.id]);
    expect(
      (await partner.request(`/api/affiliate/invoices/${after.invoice.id}`)).headers.get('content-type'),
    ).toBe('application/pdf');
    expect((await other.request(`/api/affiliate/invoices/${after.invoice.id}`)).status).toBe(404);
    expect((await partner.request(`/api/admin/invoices/${after.invoice.id}`)).status).toBeGreaterThanOrEqual(
      300,
    );

    // The company details printed on invoices
    const company = {
      legalName: 'Funded Beyond Test Ltd',
      address: '1 Test Street',
      registrationNumber: 'C-12345',
      taxId: '',
      email: '',
      note: '',
    };
    expect(
      (await marketing.client.request('/api/admin/invoices/settings', { method: 'PUT', json: company }))
        .status,
    ).toBe(403);
    const saved = await finance.client.request('/api/admin/invoices/settings', {
      method: 'PUT',
      json: company,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ company: { legalName: 'Funded Beyond Test Ltd' }, missing: [] });
  });
});
