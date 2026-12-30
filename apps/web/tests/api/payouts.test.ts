/**
 * Payouts straight from the system (SPEC FIN-8, FIN-9; step 3.5) through the running app and the
 * payout simulator (MT simulator on 4010, under /payouts): staff set up provider accounts, link a
 * payout method, and send approved payments; the provider's answer settles each part. Also the
 * payee lock: a verified name that payout account holders must match.
 * Run with the worker stopped, so only these requests talk to the simulator.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { matureCommissions, queueTransfers, runPayoutTransfers } from '@fb/engine';
import { ingestEvent } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let finance: Staff;
const run = randomBytes(3).toString('hex');
const source = `pay_${run}`;
const SIM = process.env.PAYOUT_SIMULATOR_URL || 'http://127.0.0.1:4010/payouts';
const created: string[] = [];
let methodsBefore: { methodKey: string; providerId: string | null }[] = [];

// Simulator-only test values (apps/connector/src/simulator/payouts.ts)
const SIM_CREDENTIALS = {
  paypal: { clientId: 'sim-paypal-client', clientSecret: 'sim-paypal-secret' },
  wise: { apiToken: 'sim-wise-token', profileId: '1001' },
  nowpayments: { apiKey: 'sim-np-key', email: 'payouts@simulator.test', password: 'sim-np-password' },
};

const sim = (path: string, body?: object) =>
  fetch(`${SIM}/_sim/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json());

async function partner(prefix: string, account: { methodKey: string; details: Record<string, string> }) {
  const made = await createTestUser({ role: 'AFFILIATE', prefix });
  if (!made.affiliate) throw new Error('no affiliate');
  const client = new TestClient();
  expect((await client.signIn(made.email, made.password)).status).toBe(200);
  const r = await client.request('/api/affiliate/payout-accounts', { json: account });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { client, affiliate: made.affiliate, accountId: r.body.account.id as string };
}

/** A matured 90.00 commission and an approved payment for it */
async function approvedPayment(affiliate: { id: string; referralCode: string }, approve = true) {
  const at = new Date(Date.now() - 30 * 86_400_000);
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${affiliate.id}` };
  await ingestEvent(
    prisma,
    {
      type: 'SIGNUP',
      externalId: `su-${affiliate.id}`,
      occurredAt: at,
      trader,
      attribution: { referralCode: affiliate.referralCode },
      raw: {},
    },
    ctx,
  );
  await ingestEvent(
    prisma,
    {
      type: 'PURCHASE',
      externalId: `ord-${affiliate.id}`,
      occurredAt: at,
      trader,
      amountCents: 60_000,
      currency: 'USD',
      raw: {},
    },
    ctx,
    { now: new Date(at.getTime() + 3_600_000) },
  );
  await matureCommissions(prisma);
  const made = await finance.client.request('/api/admin/payment-cycles', {
    json: { kind: 'adhoc', affiliates: [affiliate.referralCode] },
  });
  expect(made.status).toBe(201);
  const payment = await prisma.payment.findFirstOrThrow({
    where: { affiliateId: affiliate.id, status: 'IN_APPROVAL' },
  });
  if (!approve) return payment.id;
  const ok = await finance.client.request(`/api/admin/payments/${payment.id}`, {
    json: { action: 'approve' },
  });
  expect(ok.body.payment?.status ?? ok.body).toBe('APPROVED');
  return payment.id;
}

const transfers = (who: Staff, action: 'send' | 'check', id: string, partId?: string) =>
  who.client.request('/api/admin/payments/transfers', {
    json: { action, payments: [{ id, ...(partId && { partId }) }] },
  });
const partOf = async (paymentId: string) =>
  (await finance.client.request('/api/admin/payments?status=APPROVED&limit=200')).body.payments.find(
    (p: { id: string }) => p.id === paymentId,
  )?.parts[0];

async function addProvider(provider: keyof typeof SIM_CREDENTIALS, extra: Record<string, string> = {}) {
  const r = await admin.client.request('/api/admin/payout-providers', {
    json: {
      provider,
      name: `${provider} sim ${run}`,
      environment: 'SIMULATOR',
      baseUrl: `${SIM}/${provider}`,
      credentials: { ...SIM_CREDENTIALS[provider], ...extra },
    },
  });
  expect(r.status).toBe(201);
  created.push(r.body.account.id);
  expect(
    (await admin.client.request(`/api/admin/payout-providers/${r.body.account.id}/test`, { json: {} })).body
      .ok,
  ).toBe(true);
  const on = await admin.client.request(`/api/admin/payout-providers/${r.body.account.id}`, {
    method: 'PUT',
    json: { status: 'ACTIVE' },
  });
  expect(on.status).toBe(200);
  return r.body.account.id as string;
}

const link = (methodKey: string, providerId: string | null) =>
  admin.client.request('/api/admin/payment-settings', {
    method: 'PATCH',
    json: { methods: [{ methodKey, providerId }] },
  });

beforeAll(async () => {
  [admin, finance] = await Promise.all([signInStaff('super_admin'), signInStaff('finance')]);
  methodsBefore = await prisma.payoutMethodSetting.findMany({
    where: { brandId: DEFAULT_BRAND_ID },
    select: { methodKey: true, providerId: true },
  });
  await sim('reset', {});
});

afterAll(async () => {
  for (const m of methodsBefore)
    await prisma.payoutMethodSetting.update({
      where: { brandId_methodKey: { brandId: DEFAULT_BRAND_ID, methodKey: m.methodKey } },
      data: { providerId: m.providerId },
    });
  await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('fb.ledger_maintenance', 'on', true)`,
    prisma.ledgerEntry.deleteMany({ where: { affiliate: { user: { email: { contains: `${run}` } } } } }),
  ]);
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
  await prisma.payoutTransfer.deleteMany({ where: { providerId: { in: created } } });
  await prisma.payoutProviderAccount.deleteMany({ where: { id: { in: created } } });
});

describe('payout provider accounts', () => {
  it('keeps credentials write-only, tests them and switches on only when complete', async () => {
    const defs = await admin.client.request('/api/admin/payout-providers');
    expect(defs.status).toBe(200);
    expect(defs.body.providers.map((p: { key: string }) => p.key)).toEqual(['paypal', 'wise', 'nowpayments']);
    expect(defs.body.liveAllowed).toBe(false);
    // Finance sends payouts but does not set up providers
    expect((await finance.client.request('/api/admin/payout-providers')).status).toBe(403);

    const live = await admin.client.request('/api/admin/payout-providers', {
      json: { provider: 'paypal', name: 'Live', environment: 'LIVE', credentials: {} },
    });
    expect(live.status).toBe(400);
    expect(live.body.error).toMatch(/Live payouts are switched off/);

    const made = await admin.client.request('/api/admin/payout-providers', {
      json: {
        provider: 'paypal',
        name: `PayPal ${run}`,
        environment: 'SIMULATOR',
        baseUrl: `${SIM}/paypal`,
        credentials: { clientId: SIM_CREDENTIALS.paypal.clientId, clientSecret: 'wrong-secret' },
      },
    });
    expect(made.status).toBe(201);
    const id = made.body.account.id;
    created.push(id);
    expect(made.body.account).toMatchObject({
      status: 'PAUSED',
      credentialsSet: ['clientId', 'clientSecret'],
    });
    expect(JSON.stringify(made.body)).not.toContain('wrong-secret');
    const row = await prisma.payoutProviderAccount.findUniqueOrThrow({ where: { id } });
    expect(row.credentialsEncrypted).not.toContain('wrong-secret');

    const bad = await admin.client.request(`/api/admin/payout-providers/${id}/test`, { json: {} });
    expect(bad.body).toMatchObject({ ok: false, message: expect.stringContaining('401') });
    expect(bad.body.account.lastError).toContain('401');

    // Clearing a required field keeps it off
    const cleared = await admin.client.request(`/api/admin/payout-providers/${id}`, {
      method: 'PUT',
      json: { credentials: { clientSecret: '' }, status: 'ACTIVE' },
    });
    expect(cleared.status).toBe(400);
    expect(cleared.body.error).toBe('Fill in Secret');
    const fixed = await admin.client.request(`/api/admin/payout-providers/${id}`, {
      method: 'PUT',
      json: { credentials: { clientSecret: SIM_CREDENTIALS.paypal.clientSecret } },
    });
    expect(fixed.body.account.lastError).toBeNull();
    expect(
      (await admin.client.request(`/api/admin/payout-providers/${id}/test`, { json: {} })).body,
    ).toMatchObject({
      ok: true,
      message: 'Signed in to PayPal',
    });
    const on = await admin.client.request(`/api/admin/payout-providers/${id}`, {
      method: 'PUT',
      json: { status: 'ACTIVE' },
    });
    expect(on.body.account.status).toBe('ACTIVE');
    // A new address switches it off until tested again
    const moved = await admin.client.request(`/api/admin/payout-providers/${id}`, {
      method: 'PUT',
      json: { baseUrl: `${SIM}/paypal/` },
    });
    expect(moved.body.account.status).toBe('PAUSED');

    // A provider is linked only to methods it pays
    expect((await link('usdt_trc20', id)).status).toBe(400);
    const audit = await prisma.auditLog.findFirst({
      where: { objectId: id, action: 'payout_provider.created' },
      select: { payload: true },
    });
    expect(JSON.stringify(audit?.payload)).not.toContain('wrong-secret');
    // Never paid: it can be removed
    expect(
      (await admin.client.request(`/api/admin/payout-providers/${id}`, { method: 'DELETE' })).status,
    ).toBe(204);
    created.splice(created.indexOf(id), 1);
  });
});

describe('sending through a provider', () => {
  it('pays a PayPal part: sent, checked, paid, with the ledger and the partner email', async () => {
    const paypal = await addProvider('paypal');
    expect((await link('paypal', paypal)).status).toBe(200);
    const p = await partner(`pp${run}`, {
      methodKey: 'paypal',
      details: { email: `pp.${run}@example.test` },
    });
    const paymentId = await approvedPayment(p.affiliate);

    const listed = await finance.client.request('/api/admin/payments?status=APPROVED&limit=200');
    expect(listed.body.routes.paypal).toMatchObject({
      id: paypal,
      label: 'PayPal',
      environment: 'SIMULATOR',
    });

    const sent = await transfers(finance, 'send', paymentId);
    expect(sent.status).toBe(200);
    expect(sent.body.results[0]).toMatchObject({ sent: 1, waiting: 1, paid: 0, problems: [] });
    const part = await partOf(paymentId);
    expect(part.transfer).toMatchObject({
      state: 'waiting',
      providerLabel: 'PayPal',
      providerStatus: 'PENDING',
    });
    const state = await sim('state');
    expect(state.transfers).toEqual([
      expect.objectContaining({
        provider: 'paypal',
        amount: '90.00',
        currency: 'USD',
        to: `pp.${run}@example.test`,
      }),
    ]);

    // While PayPal has it, it is not settled by hand nor sent twice
    const byHand = await finance.client.request(`/api/admin/payments/${paymentId}/execution`, {
      json: { action: 'mark_paid', reference: 'x' },
    });
    expect(byHand.status).toBe(409);
    expect(byHand.body.error).toMatch(/being paid through PayPal/);
    expect((await transfers(finance, 'send', paymentId, part.id)).body.results[0].error).toBe(
      'this part is already being sent',
    );

    const checked = await transfers(finance, 'check', paymentId);
    expect(checked.body.results[0]).toMatchObject({ paid: 1 });
    const paid = await prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { parts: true },
    });
    expect(paid.status).toBe('PAID');
    expect(paid.parts[0]?.reference).toMatch(/^PPTX/);
    const entry = await prisma.ledgerEntry.findFirst({ where: { paymentId, type: 'PAYMENT' } });
    expect(entry?.amountBaseCents).toBe(-9_000);
    expect(
      await prisma.emailMessage.count({ where: { affiliateId: p.affiliate.id, kind: 'payment_sent' } }),
    ).toBe(1);
    expect(
      await prisma.auditLog.count({ where: { objectId: paymentId, action: 'payment.sent_to_provider' } }),
    ).toBe(1);
  });

  it('sends on approval when switched on, for someone who may send (6.69)', async () => {
    const before = await prisma.brand.findUniqueOrThrow({
      where: { id: DEFAULT_BRAND_ID },
      select: { approvalSettings: true },
    });
    // Made through the app, so its role cache knows it at once
    const role = { key: `approver_${run}` };
    const made = await admin.client.request('/api/admin/team/roles', {
      json: {
        key: role.key,
        label: `Approver ${run}`,
        permissions: ['account.self', 'payouts.view', 'payouts.approve'],
        includes: [],
        excludes: [],
      },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    try {
      const settings = (approvalSettings: Record<string, unknown>) =>
        admin.client.request('/api/admin/payment-settings', { method: 'PATCH', json: { approvalSettings } });
      const stages = {
        risk: { enabled: false, riskLevels: [] },
        marketing: { enabled: false, riskLevels: [] },
      };
      expect((await settings({ ...stages, separateStaff: false, autoSend: true })).status).toBe(200);
      // Left out next time: kept, with the confirmation still on by default
      expect((await settings({ ...stages, separateStaff: false })).status).toBe(200);
      const read = (await admin.client.request('/api/admin/payment-settings')).body.approvalSettings;
      expect(read).toMatchObject({ autoSend: true, confirmApprove: true });
      expect((await finance.client.request('/api/admin/payments?limit=1')).body).toMatchObject({
        confirmApprove: true,
        sendsOnApproval: true,
      });

      const p = await partner(`pa${run}`, {
        methodKey: 'paypal',
        details: { email: `pa.${run}@example.test` },
      });
      const paymentId = await approvedPayment(p.affiliate, false);
      const ok = await finance.client.request(`/api/admin/payments/${paymentId}`, {
        json: { action: 'approve' },
      });
      expect(ok.status).toBe(200);
      expect(ok.body.sent).toMatchObject({ queued: 1, problems: [] });
      expect((await partOf(paymentId)).transfer).toMatchObject({ providerLabel: 'PayPal' });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { objectId: paymentId, action: 'payment.sent_to_provider' },
      });
      expect(audit.payload).toMatchObject({ onApproval: true });

      // Someone who may approve but not send: approving does not send
      const approver = await signInStaff(role.key);
      expect((await approver.client.request('/api/admin/payments?limit=1')).body.sendsOnApproval).toBe(false);
      const q = await partner(`pb${run}`, {
        methodKey: 'paypal',
        details: { email: `pb.${run}@example.test` },
      });
      const second = await approvedPayment(q.affiliate, false);
      const bulk = await approver.client.request('/api/admin/payments', { json: { ids: [second] } });
      expect(bulk.body.results[0]).toEqual({ id: second, status: 'APPROVED' });
      expect(await prisma.payoutTransfer.count({ where: { paymentId: second } })).toBe(0);
    } finally {
      await prisma.brand.update({
        where: { id: DEFAULT_BRAND_ID },
        data: { approvalSettings: (before.approvalSettings ?? {}) as object },
      });
      await prisma.staffRole.deleteMany({ where: { key: role.key } });
    }
  });

  it('a refused send moves no money and can be sent again; a bounce fails the part', async () => {
    const p = await partner(`pr${run}`, {
      methodKey: 'paypal',
      details: { email: `pr.${run}@example.test` },
    });
    const paymentId = await approvedPayment(p.affiliate);
    await sim('mode', { provider: 'paypal', sendError: 400 });
    const refused = await transfers(finance, 'send', paymentId);
    expect(refused.body.results[0].problems[0]).toMatch(/PayPal said 400/);
    let part = await partOf(paymentId);
    expect(part).toMatchObject({ status: 'TO_SEND', transfer: { state: 'failed' } });

    // Sent again (a new transfer), then PayPal returns it: the part and the payment fail
    await sim('mode', { provider: 'paypal', outcome: 'failed' });
    expect((await transfers(finance, 'send', paymentId)).body.results[0]).toMatchObject({
      sent: 1,
      waiting: 1,
    });
    await transfers(finance, 'check', paymentId);
    await sim('mode', { provider: 'paypal', outcome: 'paid' });
    const failed = await prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { parts: true },
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.parts[0]?.note).toContain('Receiver is unregistered');
    expect(await prisma.payoutTransfer.count({ where: { paymentId } })).toBe(2);
    part = await prisma.payoutTransfer.findFirst({
      where: { paymentId, status: 'FAILED', providerStatus: 'FAILED' },
    });
    expect(part).not.toBeNull();
    expect(
      await prisma.emailMessage.count({ where: { affiliateId: p.affiliate.id, kind: 'payment_failed' } }),
    ).toBe(1);
  });

  it('a crypto payout whose answer is lost waits for staff, who settle it by hand', async () => {
    const np = await addProvider('nowpayments', { twoFactorSecret: 'JBSWY3DPEHPK3PXP' });
    expect((await link('usdt_trc20', np)).status).toBe(200);
    const p = await partner(`np${run}`, {
      methodKey: 'usdt_trc20',
      details: { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' },
    });
    const paymentId = await approvedPayment(p.affiliate);
    await sim('mode', { provider: 'nowpayments', sendError: 500 });
    const lost = await transfers(finance, 'send', paymentId);
    expect(lost.body.results[0].problems[0]).toMatch(/NOWPayments may have taken it/);
    const part = await partOf(paymentId);
    expect(part.transfer.state).toBe('needs_staff');
    // Not sent again by the worker: no idempotency key at NOWPayments
    const t = await prisma.payoutTransfer.findFirstOrThrow({ where: { paymentId } });
    expect(t).toMatchObject({ status: 'QUEUED', nextCheckAt: null, providerStatus: 'unknown' });

    const byHand = await finance.client.request(`/api/admin/payments/${paymentId}/execution`, {
      json: { action: 'mark_paid', reference: '0xchecked' },
    });
    expect(byHand.status).toBe(200);
    expect(await prisma.payoutTransfer.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({
      status: 'CANCELLED',
      error: 'Settled by hand',
    });

    // And one that goes through: verified with the 2FA code, paid with the chain hash
    const q = await partner(`nq${run}`, {
      methodKey: 'usdt_trc20',
      details: { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' },
    });
    const second = await approvedPayment(q.affiliate);
    expect((await transfers(finance, 'send', second)).body.results[0]).toMatchObject({ sent: 1, waiting: 1 });
    expect((await transfers(finance, 'check', second)).body.results[0].paid).toBe(1);
    const done = await prisma.paymentPart.findFirstOrThrow({ where: { paymentId: second } });
    expect(done.reference).toMatch(/^0x/);
  });

  it('pays Wise from the balance; a method without a provider is skipped for CSV', async () => {
    const wise = await addProvider('wise');
    expect((await link('wise', wise)).status).toBe(200);
    const p = await partner(`wi${run}`, {
      methodKey: 'wise',
      details: { accountHolder: 'Wise Tester', email: `wi.${run}@example.test` },
    });
    const paymentId = await approvedPayment(p.affiliate);
    expect((await transfers(finance, 'send', paymentId)).body.results[0]).toMatchObject({ sent: 1 });
    expect((await transfers(finance, 'check', paymentId)).body.results[0].paid).toBe(1);
    expect((await prisma.paymentPart.findFirstOrThrow({ where: { paymentId } })).reference).toMatch(
      /^Wise \d+/,
    );

    const s = await partner(`sk${run}`, {
      methodKey: 'skrill',
      details: { email: `sk.${run}@example.test` },
    });
    const csvOnly = await approvedPayment(s.affiliate);
    const r = await transfers(finance, 'send', csvOnly);
    expect(r.body.results[0]).toMatchObject({ sent: 0, skipped: ['no payout provider for this method'] });
  });
});

describe('the worker job', () => {
  it('sends queued transfers and checks sent ones when they are due', async () => {
    const p = await partner(`wk${run}`, {
      methodKey: 'paypal',
      details: { email: `wk.${run}@example.test` },
    });
    const paymentId = await approvedPayment(p.affiliate);
    const q = await queueTransfers(prisma, paymentId, { by: finance.user.id });
    expect(q.queued).toHaveLength(1);
    const mine = (r: Awaited<ReturnType<typeof runPayoutTransfers>>) =>
      r.filter((x) => x.paymentId === paymentId).map((x) => x.outcome);
    // Sent on the next tick; PayPal says pending
    expect(mine(await runPayoutTransfers(prisma))).toEqual(['pending']);
    // Not asked again until it is due (PAYOUT_CHECK_SECONDS, 5 minutes by default)
    expect(mine(await runPayoutTransfers(prisma))).toEqual([]);
    const later = await runPayoutTransfers(prisma, { now: new Date(Date.now() + 6 * 60_000) });
    expect(later.find((x) => x.paymentId === paymentId)).toMatchObject({
      outcome: 'paid',
      paymentSettled: true,
    });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe('PAID');
  });
});

// Only with the real worker running (WITH_WORKER=1, PAYOUT_CHECK_SECONDS=20), on its own: -t "real worker"
describe.runIf(process.env.WITH_WORKER === '1')('with the real worker running', () => {
  it('the worker sends a queued transfer and settles the payment', { timeout: 150_000 }, async () => {
    const providerId = await addProvider('paypal');
    expect((await link('paypal', providerId)).status).toBe(200);
    const p = await partner(`rw${run}`, {
      methodKey: 'paypal',
      details: { email: `rw.${run}@example.test` },
    });
    const paymentId = await approvedPayment(p.affiliate);
    expect((await queueTransfers(prisma, paymentId, { by: finance.user.id })).queued).toHaveLength(1);
    let status = '';
    for (let i = 0; i < 70 && status !== 'PAID'; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      status = (await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status;
    }
    expect(status).toBe('PAID');
    const t = await prisma.payoutTransfer.findFirstOrThrow({ where: { paymentId } });
    expect(t).toMatchObject({ status: 'PAID', provider: 'paypal', providerStatus: 'SUCCESS' });
  });
});

describe('payee lock', () => {
  it('refuses accounts in another name and holds payments to existing ones', async () => {
    // Wise has a holder name (and a 50.00 minimum, under the commission)
    const p = await partner(`pl${run}`, {
      methodKey: 'wise',
      details: { accountHolder: 'Anna Maria Schmidt', email: `pl0.${run}@example.test` },
    });
    const url = `/api/admin/affiliates/${p.affiliate.id}/compliance`;
    const set = await admin.client.request(url, { method: 'PUT', json: { verifiedName: 'Anna Schmidt' } });
    expect(set.status).toBe(200);
    expect(set.body.accounts).toEqual([expect.objectContaining({ payeeMatch: true })]);
    const view = await admin.client.request(url);
    expect(view.body.payee).toMatchObject({ verifiedName: 'Anna Schmidt', source: 'staff' });

    // The partner sees the name, and an account in another name is refused
    expect((await p.client.request('/api/affiliate/payout-accounts')).body.verifiedName).toBe('Anna Schmidt');
    const other = await p.client.request('/api/affiliate/payout-accounts', {
      json: {
        methodKey: 'bank_swift',
        details: {
          accountHolder: 'Peter Schmidt',
          bankName: 'Test Bank',
          swift: 'DEUTDEFF',
          accountNumber: '12345678',
          bankCountry: 'DE',
        },
      },
    });
    expect(other.status).toBe(400);
    expect(other.body.fields.accountHolder).toBe('Use the name on your verified ID: Anna Schmidt');
    // An email-only method has no holder name to check
    expect(
      (
        await p.client.request('/api/affiliate/payout-accounts', {
          json: { methodKey: 'paypal', details: { email: `pl2.${run}@example.test` } },
        })
      ).status,
    ).toBe(201);

    // Staff correct the verified name: the bank account no longer matches, so its payment is held
    const changed = await admin.client.request(url, { method: 'PUT', json: { verifiedName: 'Maria Lopez' } });
    expect(changed.body.accounts.find((a: { id: string }) => a.id === p.accountId).payeeMatch).toBe(false);
    const paymentId = await approvedPayment(p.affiliate, false);
    const held = await finance.client.request(`/api/admin/payments/${paymentId}`, {
      json: { action: 'approve' },
    });
    expect(held.body.payment, JSON.stringify(held.body.payment?.holdReason ?? held.body)).toMatchObject({
      status: 'ON_HOLD',
      holdReason: expect.stringMatching(/^payee lock/),
    });
    const mine = await p.client.request('/api/affiliate/payout-accounts');
    expect(mine.body.accounts.find((a: { id: string }) => a.id === p.accountId).payeeMatch).toBe(false);

    // Cleared: nothing is compared any more
    const cleared = await admin.client.request(url, { method: 'PUT', json: { verifiedName: null } });
    expect(cleared.body.accounts.every((a: { payeeMatch: boolean | null }) => a.payeeMatch === null)).toBe(
      true,
    );
    expect((await finance.client.request(url, { method: 'PUT', json: { verifiedName: 'X Y' } })).status).toBe(
      403,
    );
  });
});
