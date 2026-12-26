/**
 * The payment cycle through the running app (SPEC FIN-1..5, FIN-10): a partner saves payout
 * methods (a second one is held), staff run an ad hoc cycle, hold, adjust and approve the payment,
 * export the batch CSV and upload the result; the ledger, statements and balance follow.
 * Also the payment settings and permissions.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { matureCommissions } from '@fb/engine';
import { ingestEvent } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let finance: Staff;
let analyst: Staff;
let marketing: Staff;
const partner = new TestClient();
let affiliate: { id: string; referralCode: string };
const run = randomBytes(3).toString('hex');
const source = `fin_${run}`;
const address = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
let cycleDayBefore = 1;

beforeAll(async () => {
  [admin, finance, analyst, marketing] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('finance'),
    signInStaff('analyst'),
    signInStaff('marketing'),
  ]);
  const made = await createTestUser({ role: 'AFFILIATE', prefix: 'fin' });
  if (!made.affiliate) throw new Error('no affiliate');
  affiliate = made.affiliate;
  expect((await partner.signIn(made.email, made.password)).status).toBe(200);
  cycleDayBefore = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } }))
    .paymentCycleDay;
});

afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { paymentCycleDay: cycleDayBefore } });
  // The ledger refers to the commissions, which the events cascade to
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliateId: affiliate.id } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
});

describe('payout methods (portal)', () => {
  it('lists methods, validates details, holds a second account and changes the default', async () => {
    const methods = await partner.request('/api/affiliate/payout-methods');
    expect(methods.status).toBe(200);
    expect(methods.body.methods.map((m: { methodKey: string }) => m.methodKey)).toEqual(
      expect.arrayContaining(['usdt_trc20', 'paypal', 'bank_swift']),
    );
    expect(methods.body.methods[0].fields.length).toBeGreaterThan(0);

    const bad = await partner.request('/api/affiliate/payout-accounts', {
      json: { methodKey: 'usdt_trc20', details: { address: 'not-an-address' } },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.fields).toHaveProperty('address');

    const first = await partner.request('/api/affiliate/payout-accounts', {
      json: { methodKey: 'usdt_trc20', details: { address }, label: 'Main wallet' },
    });
    expect(first.status).toBe(201);
    expect(first.body.account).toMatchObject({
      isDefault: true,
      heldUntil: null,
      preview: 'USDT (TRC-20) · TR…Lj6t',
    });
    expect(JSON.stringify(first.body)).not.toContain(address);

    const second = await partner.request('/api/affiliate/payout-accounts', {
      json: { methodKey: 'paypal', details: { email: `fin.${run}@example.com` } },
    });
    expect(second.status).toBe(201);
    expect(second.body.account.isDefault).toBe(false);
    expect(new Date(second.body.account.heldUntil).getTime()).toBeGreaterThan(Date.now() + 71 * 3_600_000);

    const list = await partner.request('/api/affiliate/payout-accounts');
    expect(
      list.body.accounts.map((a: { label: string | null; isDefault: boolean }) => [a.label, a.isDefault]),
    ).toEqual([
      ['Main wallet', true],
      [null, false],
    ]);
    // Another partner's account cannot be touched
    const other = await createTestUser({ role: 'AFFILIATE', prefix: 'fin2' });
    const otherClient = new TestClient();
    await otherClient.signIn(other.email, other.password);
    expect(
      (
        await otherClient.request(`/api/affiliate/payout-accounts/${second.body.account.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(404);
  });
});

describe('a payment cycle (admin)', () => {
  it('collects, holds, adjusts, approves, exports, uploads results and updates the ledger', async () => {
    // A purchase 30 days ago: 15% of 600.00 on the default plan, out of its 14-day hold
    const at = new Date(Date.now() - 30 * 86_400_000);
    const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
    const trader = { externalId: `tr-${run}` };
    await ingestEvent(
      prisma,
      {
        type: 'SIGNUP',
        externalId: `su-${run}`,
        occurredAt: at,
        trader,
        attribution: { referralCode: affiliate.referralCode },
        raw: {},
      },
      ctx,
    );
    const p = await ingestEvent(
      prisma,
      {
        type: 'PURCHASE',
        externalId: `ord-${run}`,
        occurredAt: at,
        trader,
        amountCents: 60_000,
        currency: 'USD',
        raw: {},
      },
      ctx,
      { now: new Date(at.getTime() + 3_600_000) },
    );
    expect(p.status).toBe('PROCESSED');
    await matureCommissions(prisma);

    // Run an ad hoc cycle for this partner
    const cycleBody = { kind: 'adhoc', affiliates: [affiliate.referralCode.toLowerCase()] };
    expect((await analyst.client.request('/api/admin/payment-cycles', { json: cycleBody })).status).toBe(403);
    expect(
      (
        await finance.client.request('/api/admin/payment-cycles', {
          json: { kind: 'adhoc', affiliates: ['NOPE'] },
        })
      ).status,
    ).toBe(400);
    const made = await finance.client.request('/api/admin/payment-cycles', { json: cycleBody });
    expect(made.status).toBe(201);
    expect(made.body.cycles).toEqual([expect.objectContaining({ created: true, payments: 1 })]);
    const cycleId = made.body.cycles[0].cycleId;

    const cycles = await analyst.client.request('/api/admin/payment-cycles');
    expect(cycles.body.cycles.find((c: { id: string }) => c.id === cycleId)).toMatchObject({
      frequency: 'ADHOC',
      status: 'OPEN',
      byStatus: { IN_APPROVAL: { count: 1, commissionCents: 9_000 } },
    });
    const listed = await analyst.client.request(`/api/admin/payments?cycleId=${cycleId}`);
    expect(listed.status).toBe(200);
    const [payment] = listed.body.payments;
    expect(payment).toMatchObject({
      status: 'IN_APPROVAL',
      commissionCents: 9_000,
      affiliate: { referralCode: affiliate.referralCode },
      preview: { payableCents: 9_000, carry: null, heldUntil: null, account: { methodKey: 'usdt_trc20' } },
    });
    const act = (who: Staff, body: Record<string, unknown>) =>
      who.client.request(`/api/admin/payments/${payment.id}`, { json: body });

    // The partner switches to the held PayPal account: approval puts the payment on hold
    const accounts = (await partner.request('/api/affiliate/payout-accounts')).body.accounts;
    const [usdt, paypal] = accounts;
    expect(
      (
        await partner.request(`/api/affiliate/payout-accounts/${paypal.id}`, {
          method: 'PATCH',
          json: { makeDefault: true },
        })
      ).status,
    ).toBe(200);
    expect((await act(analyst, { action: 'approve' })).status).toBe(403);
    const held = await act(finance, { action: 'approve' });
    expect(held.status).toBe(200);
    expect(held.body.payment).toMatchObject({
      status: 'ON_HOLD',
      holdReason: expect.stringMatching(/new payout account/),
    });
    expect((await act(finance, { action: 'approve' })).status).toBe(409);
    expect((await act(finance, { action: 'hold', reason: 'x' })).status).toBe(400);
    expect((await act(finance, { action: 'release' })).body.payment.status).toBe('IN_APPROVAL');
    await partner.request(`/api/affiliate/payout-accounts/${usdt.id}`, {
      method: 'PATCH',
      json: { makeDefault: true },
    });

    // A bonus, then approval: the commission and the adjustment go to the ledger
    const liabilities = async () =>
      (await analyst.client.request('/api/admin/payments/summary')).body.liabilities;
    const before = await liabilities();
    const adjusted = await act(finance, { action: 'adjust', amountCents: 1_000, reason: 'Launch bonus' });
    expect(adjusted.status).toBe(200);
    expect(adjusted.body.payment.adjustmentCents).toBe(1_000);
    // The adjustment is in the ledger at once, so "in approval" must not count it a second time
    const after = await liabilities();
    expect(after.owedCents - before.owedCents).toBe(1_000);
    expect(after.inApproval.cents).toBe(before.inApproval.cents);
    const approved = await act(finance, { action: 'approve' });
    expect(approved.body).toMatchObject({
      status: 'APPROVED',
      amountCents: 10_000,
      payment: {
        status: 'APPROVED',
        amountBaseCents: 10_000,
        amountPayoutCents: 10_000,
        methodKey: 'usdt_trc20',
      },
    });
    // An account a payment is about to be sent to cannot be removed
    expect(
      (await partner.request(`/api/affiliate/payout-accounts/${usdt.id}`, { method: 'DELETE' })).status,
    ).toBe(409);

    // Export: full details for the bank or wallet, audit-logged; analysts cannot
    expect((await analyst.client.request(`/api/admin/payments/export?cycleId=${cycleId}`)).status).toBe(403);
    const csv = await finance.client.request(`/api/admin/payments/export?cycleId=${cycleId}`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const [head, row] = String(csv.body).trim().split('\r\n');
    // One row per transfer (part), in its payout currency (P2 step 2.7)
    expect(head).toBe(
      'payment_id,part_id,cycle,affiliate,name,email,method,currency,amount,rate,fee,fee_paid_by,balance_amount,account,detail_address,status,reference',
    );
    expect(row).toContain(payment.id);
    expect(row).toContain(address);
    expect(row).toContain(',usdt_trc20,USDT,100.00,1,0.00,company,100.00,');
    expect(
      await prisma.auditLog.count({ where: { action: 'payment.export', actorId: finance.user.id } }),
    ).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).exportedAt).not.toBeNull();

    // Upload the results: paid with a reference; unknown rows are reported, not fatal
    const upload = await finance.client.request('/api/admin/payments/import', {
      json: { csv: `payment_id,status,reference\n${payment.id},paid,TX-${run}\nnope,paid,x\nskip-me,,\n` },
    });
    expect(upload.status).toBe(200);
    expect(upload.body).toMatchObject({ paid: 1, failed: 0 });
    expect(upload.body.results).toEqual([
      { row: 2, paymentId: payment.id, result: 'paid' },
      { row: 3, paymentId: 'nope', result: 'error: payment not found' },
    ]);
    expect(
      (
        await finance.client.request(`/api/admin/payments/${payment.id}/execution`, {
          json: { action: 'mark_paid' },
        })
      ).status,
    ).toBe(409);

    // The statement and balances follow the ledger
    const statement = await analyst.client.request(
      `/api/admin/payments/statement?affiliate=${affiliate.referralCode}`,
    );
    expect(statement.status).toBe(200);
    expect(
      statement.body.entries
        .map((e: { type: string; amountCents: number }) => [e.type, e.amountCents])
        .sort(),
    ).toEqual([
      ['ADJUSTMENT', 1_000],
      ['COMMISSION', 9_000],
      ['PAYMENT', -10_000],
    ]);
    expect(statement.body.closingCents).toBe(0);
    expect(
      (
        await analyst.client.request(
          `/api/admin/payments/statement?affiliate=${affiliate.referralCode}&format=csv`,
        )
      ).headers.get('content-type'),
    ).toContain('text/csv');

    const balance = await partner.request('/api/affiliate/balance');
    expect(balance.status).toBe(200);
    expect(balance.body.summary).toMatchObject({ balanceCents: 0, paidCents: 10_000, frequency: 'MONTHLY' });
    expect(balance.body.payments[0]).toMatchObject({
      status: 'PAID',
      reference: `TX-${run}`,
      amountCents: 10_000,
    });
    expect(balance.body.defaultAccount).toMatchObject({ methodKey: 'usdt_trc20' });
    const mine = await partner.request('/api/affiliate/statement');
    expect(mine.body.entries).toHaveLength(3);
    expect(JSON.stringify(mine.body)).not.toContain(finance.user.id);

    const summary = await analyst.client.request('/api/admin/payments/summary');
    expect(summary.status).toBe(200);
    expect(summary.body.liabilities).toMatchObject({
      owedCents: expect.any(Number),
      approved: expect.objectContaining({ count: expect.any(Number) }),
    });
    expect(
      summary.body.paidByMethod.find((m: { methodKey: string }) => m.methodKey === 'usdt_trc20')?.paidCents,
    ).toBeGreaterThanOrEqual(10_000);
    expect((await prisma.paymentCycle.findUniqueOrThrow({ where: { id: cycleId } })).status).toBe('CLOSED');

    // Bounced: mark failed puts the money back
    const failed = await finance.client.request(`/api/admin/payments/${payment.id}/execution`, {
      json: { action: 'mark_failed', reason: 'wallet rejected it' },
    });
    expect(failed.body.payment.status).toBe('FAILED');
    expect((await partner.request('/api/affiliate/balance')).body.summary.balanceCents).toBe(10_000);
  });
});

describe('settings and permissions', () => {
  it('changes payment settings and payment frequency', async () => {
    const s = await analyst.client.request('/api/admin/payment-settings');
    expect(s.status === 200 || s.status === 403).toBe(true);
    const got = await admin.client.request('/api/admin/payment-settings');
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      payoutAccountHoldHours: expect.any(Number),
      methods: expect.any(Array),
    });
    expect(got.body.methods.find((m: { methodKey: string }) => m.methodKey === 'usdt_trc20')).toMatchObject({
      enabled: true,
      feeRule: { paidBy: 'company', fixedCents: 0, percent: 0 },
    });
    const patch = (who: Staff, json: unknown) =>
      who.client.request('/api/admin/payment-settings', { method: 'PATCH', json });
    expect((await patch(finance, { paymentCycleDay: 2 })).status).toBe(403);
    expect((await patch(admin, { paymentCycleDay: 29 })).status).toBe(400);
    expect((await patch(admin, { methods: [{ methodKey: 'nope', enabled: false }] })).status).toBe(400);
    const ok = await patch(admin, { paymentCycleDay: 2 });
    expect(ok.status).toBe(200);
    expect(ok.body.paymentCycleDay).toBe(2);

    const freq = (json: unknown) =>
      finance.client.request('/api/admin/payments/frequency', { method: 'PATCH', json });
    expect((await freq({ affiliateId: affiliate.id, frequency: 'DAILY' })).status).toBe(400);
    expect((await freq({ affiliateId: affiliate.id, frequency: 'WEEKLY' })).body.frequency).toBe('WEEKLY');
    const balance = await partner.request('/api/affiliate/balance');
    expect(balance.body.summary.frequency).toBe('WEEKLY');
    expect(new Date(balance.body.summary.nextPaymentDate).getTime()).toBeGreaterThan(Date.now());
  });

  it("retires Refferq's payout endpoints, which bypassed the ledger", async () => {
    for (const [path, method] of [
      ['/api/admin/payouts', 'POST'],
      ['/api/admin/payouts', 'PUT'],
      ['/api/admin/payouts', 'DELETE'],
      ['/api/admin/payouts/auto', 'POST'],
    ] as const) {
      const res = await admin.client.request(path, { method, json: { affiliateId: affiliate.id } });
      expect(res.status, `${method} ${path}`).toBe(410);
      expect(res.body.code).toBe('GONE');
    }
    expect((await analyst.client.request('/api/admin/payouts', { json: {} })).status).toBe(403);
    // Reading it is retired too (step 2.1): payments are listed at /api/admin/payments
    const read = await admin.client.request('/api/admin/payouts');
    expect(read.status).toBe(410);
    expect(read.body.code).toBe('GONE');
  });

  it('shows one partner with platform totals, the plan in force and the balance', async () => {
    const res = await analyst.client.request(`/api/admin/affiliates/${affiliate.id}`);
    expect(res.status).toBe(200);
    expect(res.body.partner).toMatchObject({ id: affiliate.id, referralCode: affiliate.referralCode });
    expect(res.body.stats).toMatchObject({ leads: 1, customers: 1, revenueCents: 60_000 });
    expect(res.body.plan?.headline).toMatch(/^Earn /);
    expect(res.body.balance).toMatchObject({ currency: 'USD' });
    expect(JSON.stringify(res.body.payoutAccounts)).not.toContain(address);
    const list = await analyst.client.request(`/api/admin/affiliates?q=${affiliate.referralCode}`);
    const row = list.body.rows.find((a: { id: string }) => a.id === affiliate.id);
    expect(row.stats).toMatchObject({ leads: 1, customers: 1, revenueCents: 60_000 });
    expect((await marketing.client.request(`/api/admin/affiliates/${affiliate.id}`)).status).not.toBe(500);
    expect((await admin.client.request('/api/admin/affiliates/nope')).status).toBe(404);
  });

  it('keeps staff and partner APIs apart', async () => {
    // Marketing sees payments to sign them off (FIN-3 stages) but cannot approve or run cycles
    expect((await marketing.client.request('/api/admin/payments')).status).toBe(200);
    expect((await marketing.client.request('/api/admin/payments', { json: { ids: ['x'] } })).status).toBe(
      403,
    );
    expect(
      (
        await marketing.client.request('/api/admin/payment-cycles', {
          json: { kind: 'adhoc', affiliates: ['x'] },
        })
      ).status,
    ).toBe(403);
    expect((await partner.request('/api/admin/payments')).status).toBeGreaterThanOrEqual(300);
    expect((await admin.client.request('/api/affiliate/balance')).status).toBe(403);
    expect((await new TestClient().request('/api/affiliate/balance')).status).toBe(401);
  });
});
