/**
 * Finance depth (P2 step 2.7) against the real database, on a brand of its own so its settings
 * never touch other tests: approval stages routed by risk level and signed in order (FIN-3),
 * payments split across payout accounts in their own currencies at the approval date's rate
 * (FIN-4b, payout currency), parts paid and failed one by one, self-billing invoices issued,
 * cancelled and replaced (FIN-7), unconfirmed accounts held, and partner payment requests (FIN-6).
 *
 * Rates are dated 2031 so they never meet real ECB rates; they are removed afterwards.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, type Prisma } from '@fb/db';
import {
  approvalState,
  approvePayment,
  closeCycle,
  markCompliant,
  markFailed,
  markPaid,
  PaymentError,
  paymentRequestStatus,
  previewPayment,
  requestPayment,
  signOffPayment,
} from '@fb/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const brandId = `fin_${run}`;
const users: string[] = [];
const affiliates: string[] = [];
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
const NOW = new Date('2031-03-05T10:00:00Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const RATE_DAY = new Date('2031-03-04T00:00:00Z');

async function makeUser(role: 'ADMIN' | 'AFFILIATE') {
  const u = await prisma.user.create({
    data: { email: `${uid('fin')}@fb.test`, name: `Finance ${role}`, role, status: 'ACTIVE', brandId },
  });
  users.push(u.id);
  return u;
}

async function makeAffiliate(extra: Partial<Prisma.AffiliateUncheckedCreateInput> = {}) {
  const user = await makeUser('AFFILIATE');
  const a = await prisma.affiliate.create({
    data: {
      status: user.status,
      userId: user.id,
      brandId,
      referralCode: `FIN${randomBytes(4).toString('hex').toUpperCase()}`,
      ...extra,
    },
  });
  await markCompliant(prisma, a.id);
  affiliates.push(a.id);
  return a;
}

async function account(
  affiliateId: string,
  methodKey: string,
  o: { currency?: string; isDefault?: boolean; split?: number; confirmed?: boolean } = {},
) {
  const method = await prisma.payoutMethodSetting.findUniqueOrThrow({
    where: { brandId_methodKey: { brandId, methodKey } },
  });
  return prisma.affiliatePayoutAccount.create({
    data: {
      affiliateId,
      methodId: method.id,
      detailsEncrypted: 'test-not-encrypted',
      preview: `${methodKey} ····${run.slice(0, 4)}`,
      currency: o.currency ?? 'USD',
      isDefault: o.isDefault ?? false,
      splitPercent: o.split ?? null,
      verifiedAt: o.confirmed === false ? null : NOW,
    },
  });
}

/** A commission whose hold is over, ready for the next cycle. */
const credit = (affiliateId: string, amountCents: number) =>
  prisma.commission.create({
    data: {
      brandId,
      affiliateId,
      amountCents,
      rate: 0,
      status: 'READY',
      maturesAt: new Date('2031-03-01T00:00:00Z'),
    },
  });

async function payFor(affiliateId: string, at = NOW) {
  const r = await closeCycle(prisma, {
    brandId,
    frequency: 'ADHOC',
    label: uid('adhoc'),
    cutoff: at,
    affiliateIds: [affiliateId],
    now: at,
  });
  return prisma.payment.findUniqueOrThrow({
    where: { cycleId_affiliateId: { cycleId: r.cycleId, affiliateId } },
  });
}

const rate = (currency: string, usdPerUnit: number) =>
  prisma.fxRate.upsert({
    where: { currency_rateDate: { currency, rateDate: RATE_DAY } },
    create: { currency, rateDate: RATE_DAY, usdPerUnit: usdPerUnit.toFixed(10), source: 'manual' },
    update: { usdPerUnit: usdPerUnit.toFixed(10), source: 'manual' },
  });

const balance = async (affiliateId: string) =>
  (await prisma.ledgerEntry.aggregate({ where: { affiliateId }, _sum: { amountBaseCents: true } }))._sum
    .amountBaseCents ?? 0;

const parts = (paymentId: string) =>
  prisma.paymentPart.findMany({ where: { paymentId }, orderBy: { position: 'asc' } });

const setBrand = (data: Prisma.BrandUpdateInput) => prisma.brand.update({ where: { id: brandId }, data });

async function rejects(p: Promise<unknown>, code: string, message: RegExp) {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(PaymentError);
  expect((e as PaymentError).code).toBe(code);
  expect((e as PaymentError).message).toMatch(message);
}

beforeAll(async () => {
  await prisma.brand.create({
    data: {
      id: brandId,
      name: `Finance test ${run}`,
      invoiceSettings: { legalName: 'FB Test Ltd', address: '1 Test Street', registrationNumber: 'C-1' },
    },
  });
  await prisma.payoutMethodSetting.createMany({
    data: [
      { brandId, methodKey: 'usdt_trc20', currencies: ['USDT'], minAmountCents: 5_000 },
      {
        brandId,
        methodKey: 'bank_sepa',
        currencies: ['EUR'],
        minAmountCents: 10_000,
        feeRule: { paidBy: 'affiliate', fixedCents: 500 },
      },
      { brandId, methodKey: 'btc', currencies: ['BTC'], minAmountCents: 0 },
    ],
  });
});

afterAll(async () => {
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: { in: affiliates } } }),
  ]);
  await prisma.invoice.deleteMany({ where: { brandId } });
  await prisma.invoiceSequence.deleteMany({ where: { brandId } });
  await prisma.paymentPart.deleteMany({ where: { payment: { brandId } } });
  await prisma.commission.deleteMany({ where: { brandId } });
  await prisma.payment.deleteMany({ where: { brandId } });
  await prisma.paymentCycle.deleteMany({ where: { brandId } });
  await prisma.affiliatePayoutAccount.deleteMany({ where: { affiliateId: { in: affiliates } } });
  await prisma.payoutMethodSetting.deleteMany({ where: { brandId } });
  await prisma.fxRate.deleteMany({ where: { rateDate: RATE_DAY, source: 'manual' } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  // The worker's integrity check may have looked at the brand meanwhile
  await prisma.integrityCheck.deleteMany({ where: { brandId } });
  await prisma.brand.deleteMany({ where: { id: brandId } });
  await prisma.$disconnect();
});

describe('approval stages (FIN-3)', () => {
  it('routes by risk level, signs off in order, and keeps each stage to a different person', async () => {
    await setBrand({
      approvalSettings: {
        risk: { enabled: true, riskLevels: ['MEDIUM', 'HIGH'] },
        marketing: { enabled: true, riskLevels: [] },
        separateStaff: true,
      },
    });
    const [riskStaff, marketingStaff, financeStaff] = [
      await makeUser('ADMIN'),
      await makeUser('ADMIN'),
      await makeUser('ADMIN'),
    ];
    const low = await makeAffiliate();
    const medium = await makeAffiliate({ riskLevel: 'MEDIUM' });
    for (const a of [low, medium]) {
      await account(a.id, 'usdt_trc20', { currency: 'USDT', isDefault: true });
      await credit(a.id, 10_000);
    }
    const pLow = await payFor(low.id);
    const pMed = await payFor(medium.id);

    expect((await approvalState(prisma, pLow.id)).required).toEqual(['marketing']);
    const state = await approvalState(prisma, pMed.id);
    expect([state.required, state.next]).toEqual([['risk', 'marketing'], 'risk']);

    await rejects(approvePayment(prisma, pMed.id, { by: financeStaff.id }), 'conflict', /Risk sign-off/);
    await rejects(
      signOffPayment(prisma, pMed.id, 'marketing', { by: marketingStaff.id }),
      'conflict',
      /Risk/,
    );
    await rejects(signOffPayment(prisma, pLow.id, 'risk', { by: riskStaff.id }), 'invalid', /does not go/);

    await signOffPayment(prisma, pMed.id, 'risk', { by: riskStaff.id, note: 'Traffic checked' });
    await rejects(signOffPayment(prisma, pMed.id, 'risk', { by: riskStaff.id }), 'conflict', /already/);
    await rejects(
      signOffPayment(prisma, pMed.id, 'marketing', { by: riskStaff.id }),
      'conflict',
      /someone else/,
    );
    const signed = await signOffPayment(prisma, pMed.id, 'marketing', { by: marketingStaff.id });
    expect(signed.next).toBe('finance');
    expect(signed.signed.map((x) => [x.stage, x.by, x.note])).toEqual([
      ['risk', riskStaff.id, 'Traffic checked'],
      ['marketing', marketingStaff.id, null],
    ]);
    await rejects(approvePayment(prisma, pMed.id, { by: marketingStaff.id }), 'conflict', /someone else/);

    const r = await approvePayment(prisma, pMed.id, { by: financeStaff.id, now: NOW });
    expect(r.status).toBe('APPROVED');
    const [part] = await parts(pMed.id);
    expect(part).toMatchObject({ methodKey: 'usdt_trc20', payoutCurrency: 'USDT', amountBaseCents: 10_000 });
    expect(part.amountPayoutCents).toBe(10_000); // USDT is worth one dollar
    await setBrand({ approvalSettings: {} });
  });
});

describe('split payments in their own currencies (FIN-4b, payout currency)', () => {
  it('waits for a rate, pays parts one by one, and invoices what was paid', async () => {
    await setBrand({ splitPayments: true });
    const a = await makeAffiliate({
      companyName: 'Partner Media LLC',
      partnerType: 'COMPANY',
      country: 'DE',
    });
    const usdt = await account(a.id, 'usdt_trc20', { currency: 'USDT', isDefault: true, split: 70 });
    const sepa = await account(a.id, 'bank_sepa', { currency: 'EUR', split: 30 });
    await credit(a.id, 100_000);
    const p = await payFor(a.id);

    // No euro rate for the day: the preview says so and approval changes nothing
    const preview = await previewPayment(prisma, p, NOW);
    expect(preview.parts.map((x) => [x.methodKey, x.amountCents, x.currency])).toEqual([
      ['usdt_trc20', 70_000, 'USDT'],
      ['bank_sepa', 30_000, 'EUR'],
    ]);
    expect(preview.missingRates).toEqual(['EUR']);
    await rejects(approvePayment(prisma, p.id, { now: NOW }), 'conflict', /No exchange rate for EUR/);
    expect(await prisma.ledgerEntry.count({ where: { affiliateId: a.id } })).toBe(0);

    await rate('EUR', 1.25);
    expect((await approvePayment(prisma, p.id, { now: NOW })).status).toBe('APPROVED');
    const approved = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect(approved).toMatchObject({
      methodKey: 'split',
      accountPreview: '2 payout methods',
      payoutCurrency: null,
      amountPayoutCents: null,
      amountBaseCents: 100_000,
      feeCents: 500,
    });
    const [pUsdt, pEur] = await parts(p.id);
    expect(pUsdt).toMatchObject({
      payoutAccountId: usdt.id,
      amountBaseCents: 70_000,
      amountPayoutCents: 70_000,
    });
    // $300 less the $5 fee the partner pays = $295 = €236.00 at $1.25
    expect(pEur).toMatchObject({
      payoutAccountId: sepa.id,
      amountBaseCents: 30_000,
      feeCents: 500,
      feePaidBy: 'affiliate',
      payoutCurrency: 'EUR',
      amountPayoutCents: 23_600,
    });
    expect(Number(pEur.fxRate)).toBe(1.25);

    // The USDT part is sent; the payment waits for the euro part
    await markPaid(prisma, p.id, { partId: pUsdt.id, reference: '0xabc', now: later(10) });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('APPROVED');
    const sent = await prisma.ledgerEntry.findFirstOrThrow({ where: { paymentPartId: pUsdt.id } });
    expect(sent).toMatchObject({
      type: 'PAYMENT',
      amountBaseCents: -70_000,
      payoutCurrency: 'USDT',
      amountPayoutCents: -70_000,
    });
    expect(await prisma.invoice.count({ where: { paymentId: p.id } })).toBe(0);
    await rejects(markPaid(prisma, p.id, { partId: pUsdt.id }), 'conflict', /already/);

    // The bank refuses the euro part: the payment fails, the invoice covers the USDT part only
    await markFailed(prisma, p.id, 'IBAN closed', { partId: pEur.id, now: later(20) });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('FAILED');
    expect(await balance(a.id)).toBe(30_000);
    const [inv] = await prisma.invoice.findMany({ where: { paymentId: p.id } });
    expect(inv).toMatchObject({ status: 'ISSUED', amountBaseCents: 70_000, feeCents: 0, currency: 'USD' });
    expect(inv.number).toMatch(/^SB-2031-\d{6}$/);
    expect((inv.lines as { label: string }[])[0].label).toMatch(/^Part of the payment/);
    expect(inv.supplier).toMatchObject({ name: 'Partner Media LLC', country: 'Germany (DE)' });
    expect(inv.customer).toMatchObject({ legalName: 'FB Test Ltd', registrationNumber: 'C-1' });

    // The next payment collects the $300; 30% of it is under the SEPA minimum, so it all goes to USDT
    const next = await payFor(a.id, later(60));
    const nextPreview = await previewPayment(prisma, next, later(60));
    expect(nextPreview.splitSkipped).toMatch(/SEPA.*minimum/);
    expect(nextPreview.parts.map((x) => [x.methodKey, x.amountCents])).toEqual([['usdt_trc20', 30_000]]);
    await approvePayment(prisma, next.id, { now: later(61) });
    await markPaid(prisma, next.id, { reference: '0xdef', now: later(62) });
    const paid = await prisma.payment.findUniqueOrThrow({ where: { id: next.id } });
    expect(paid).toMatchObject({ status: 'PAID', reference: '0xdef', payoutCurrency: 'USDT' });
    expect(await balance(a.id)).toBe(0);
    // The first payment's commission is paid with this one
    expect(await prisma.commission.count({ where: { affiliateId: a.id, status: { not: 'PAID' } } })).toBe(0);
    const inv2 = await prisma.invoice.findFirstOrThrow({ where: { paymentId: next.id } });
    expect(inv2.lines).toEqual([{ label: 'Balance from earlier periods', amountCents: 30_000 }]);
    expect(Number(inv2.number.slice(-6))).toBe(Number(inv.number.slice(-6)) + 1);
  });

  it('cancels the invoice when a paid part bounces and issues one for what stays paid', async () => {
    const a = await makeAffiliate();
    await account(a.id, 'usdt_trc20', { currency: 'USDT', isDefault: true, split: 60 });
    await account(a.id, 'btc', { currency: 'BTC', split: 40 });
    await rate('BTC', 100_000);
    await credit(a.id, 50_000);
    const p = await payFor(a.id);
    await approvePayment(prisma, p.id, { now: NOW });
    const [, pBtc] = await parts(p.id);
    // $200 at $100,000 a bitcoin = 0.002 BTC = 200,000 satoshi
    expect(pBtc).toMatchObject({
      payoutCurrency: 'BTC',
      amountBaseCents: 20_000,
      amountPayoutCents: 200_000,
    });

    await markPaid(prisma, p.id, { now: later(5) });
    const first = await prisma.invoice.findFirstOrThrow({ where: { paymentId: p.id } });
    expect(first.amountBaseCents).toBe(50_000);
    expect(first.lines).toEqual([{ label: 'Commissions', amountCents: 50_000 }]);
    expect(await balance(a.id)).toBe(0);

    await markFailed(prisma, p.id, 'Wallet rejected the transfer', { partId: pBtc.id, now: later(30) });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('FAILED');
    expect(await balance(a.id)).toBe(20_000);
    const cancelled = await prisma.ledgerEntry.findFirstOrThrow({
      where: { paymentPartId: pBtc.id, type: 'PAYMENT_CANCELLED' },
    });
    expect(cancelled).toMatchObject({
      amountBaseCents: 20_000,
      payoutCurrency: 'BTC',
      amountPayoutCents: 200_000,
    });
    const invoices = await prisma.invoice.findMany({
      where: { paymentId: p.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(invoices.map((i) => [i.status, i.amountBaseCents])).toEqual([
      ['CANCELLED', 50_000],
      ['ISSUED', 30_000],
    ]);
    expect(await prisma.commission.count({ where: { affiliateId: a.id, status: 'APPROVED' } })).toBe(1);
    await setBrand({ splitPayments: false });
  });
});

describe('payout accounts not confirmed by email (FIN-4b)', () => {
  it('holds the payment until the partner confirms the account', async () => {
    const a = await makeAffiliate();
    await account(a.id, 'usdt_trc20', { currency: 'USDT', isDefault: true, confirmed: false });
    await credit(a.id, 9_000);
    const p = await payFor(a.id);
    const r = await approvePayment(prisma, p.id, { now: NOW });
    expect(r.status).toBe('ON_HOLD');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).holdReason).toMatch(
      /not confirmed/,
    );
    expect(await prisma.ledgerEntry.count({ where: { affiliateId: a.id } })).toBe(0);
  });
});

describe('payment requests (FIN-6)', () => {
  it('lets a partner ask to be paid when allowed, over the minimum, once at a time', async () => {
    const a = await makeAffiliate();
    const status = () => paymentRequestStatus(prisma, a.id, NOW);
    expect(await status()).toMatchObject({ enabled: false, canRequest: false, reason: /not open/ });
    await rejects(requestPayment(prisma, a.id, { now: NOW }), 'invalid', /not open/);

    await setBrand({ paymentRequests: true });
    expect((await status()).reason).toMatch(/Add a payout method/);
    const acct = await account(a.id, 'usdt_trc20', { currency: 'USDT', isDefault: true, confirmed: false });
    expect((await status()).reason).toMatch(/Confirm your payout method/);
    await prisma.affiliatePayoutAccount.update({ where: { id: acct.id }, data: { verifiedAt: NOW } });
    expect((await status()).reason).toMatch(/Nothing is ready/);
    await credit(a.id, 3_000);
    expect(await status()).toMatchObject({ availableCents: 3_000, minimumCents: 5_000, reason: /minimum/ });
    await credit(a.id, 4_000);
    expect(await status()).toMatchObject({ availableCents: 7_000, canRequest: true, reason: null });

    const r = await requestPayment(prisma, a.id, { now: NOW });
    const p = await prisma.payment.findUniqueOrThrow({
      where: { id: r.paymentId },
      include: { cycle: true },
    });
    expect(p).toMatchObject({ status: 'IN_APPROVAL', commissionCents: 7_000, requestedAt: NOW });
    expect(p.cycle).toMatchObject({ frequency: 'ADHOC', cutoff: NOW });
    expect(p.cycle.label).toMatch(/^req-FIN/);
    expect((await status()).reason).toMatch(/in progress/);
    await rejects(requestPayment(prisma, a.id, { now: later(1) }), 'invalid', /in progress/);
    await setBrand({ paymentRequests: false });
  });
});
