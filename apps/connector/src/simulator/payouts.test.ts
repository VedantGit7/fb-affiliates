/** The payout providers (@fb/payouts) against the payout simulator. */
import { PAYOUT_PROVIDERS, type PayoutRequest, type ProviderContext } from '@fb/payouts';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPayoutSimulator, SIM_PAYOUT_CREDENTIALS } from './payouts';

const sim = createPayoutSimulator();
const fetchSim = (async (url: string | URL | Request, init?: RequestInit) =>
  sim.app.fetch(new Request(url, init))) as typeof fetch;
const ctx = (
  provider: keyof typeof SIM_PAYOUT_CREDENTIALS,
  credentials: Record<string, string> = {},
): ProviderContext => ({
  environment: 'SIMULATOR',
  baseUrl: `http://sim/${provider}`,
  credentials: { ...SIM_PAYOUT_CREDENTIALS[provider], ...credentials },
  fetch: fetchSim,
});
const req = (over: Partial<PayoutRequest> = {}): PayoutRequest => ({
  id: 'tr_1',
  methodKey: 'paypal',
  currency: 'USD',
  amountCents: 12_345,
  recipient: { email: 'partner@example.test' },
  note: 'Partner commission payment',
  ...over,
});
const mode = (body: object) =>
  sim.app.fetch(new Request('http://sim/_sim/mode', { method: 'POST', body: JSON.stringify(body) }));

const { paypal, wise, nowpayments } = PAYOUT_PROVIDERS as Required<typeof PAYOUT_PROVIDERS> & {
  paypal: NonNullable<(typeof PAYOUT_PROVIDERS)['paypal']>;
};

beforeEach(() => sim.reset());

describe('PayPal Payouts', () => {
  const def = paypal as NonNullable<typeof paypal>;

  it('checks the credentials', async () => {
    await expect(def.test(ctx('paypal'))).resolves.toBe('Signed in to PayPal');
    await expect(def.test(ctx('paypal', { clientSecret: 'wrong' }))).rejects.toMatchObject({
      retryable: false,
      status: 401,
    });
  });

  it('pays to the email, once per id', async () => {
    const sent = await def.send(ctx('paypal'), req());
    expect(sent).toMatchObject({ state: 'pending', providerStatus: 'PENDING' });
    const again = await def.send(ctx('paypal'), req());
    expect(again.ref).toBe(sent.ref);
    expect(sim.state.transfers.size).toBe(1);
    const t = [...sim.state.transfers.values()][0];
    expect(t).toMatchObject({ amount: '123.45', currency: 'USD', to: 'partner@example.test' });
    const done = await def.check(ctx('paypal'), sent.ref, req());
    expect(done).toMatchObject({ state: 'paid', providerStatus: 'SUCCESS' });
    expect(done.reference).toMatch(/^PPTX/);
  });

  it('reports failures, unclaimed payouts and server errors', async () => {
    await mode({ provider: 'paypal', outcome: 'unclaimed' });
    const a = await def.send(ctx('paypal'), req({ id: 'a' }));
    expect(await def.check(ctx('paypal'), a.ref, req())).toMatchObject({
      state: 'pending',
      providerStatus: 'UNCLAIMED',
    });
    await mode({ provider: 'paypal', outcome: 'failed' });
    const b = await def.send(ctx('paypal'), req({ id: 'b' }));
    expect(await def.check(ctx('paypal'), b.ref, req())).toMatchObject({
      state: 'failed',
      detail: 'Receiver is unregistered',
    });
    await mode({ provider: 'paypal', sendError: 500 });
    await expect(def.send(ctx('paypal'), req({ id: 'c' }))).rejects.toMatchObject({
      retryable: true,
      status: 500,
    });
    await expect(def.send(ctx('paypal'), req({ id: 'd', recipient: {} }))).rejects.toThrow('no PayPal email');
  });
});

describe('Wise', () => {
  const def = wise as NonNullable<typeof wise>;

  it('checks the profile', async () => {
    await expect(def.test(ctx('wise'))).resolves.toBe('Wise profile 1001 (Simulator Ltd)');
    await expect(def.test(ctx('wise', { profileId: '9' }))).rejects.toMatchObject({ status: 404 });
  });

  it('pays a Wise email and a euro IBAN from the balance, once per id', async () => {
    const w = await def.send(
      ctx('wise'),
      req({
        methodKey: 'wise',
        currency: 'GBP',
        recipient: { accountHolder: 'Anna Schmidt', email: 'anna@example.test' },
      }),
    );
    expect(w).toMatchObject({ state: 'pending', providerStatus: 'processing' });
    const again = await def.send(
      ctx('wise'),
      req({
        methodKey: 'wise',
        currency: 'GBP',
        recipient: { accountHolder: 'Anna Schmidt', email: 'anna@example.test' },
      }),
    );
    expect(again.ref).toBe(w.ref);
    expect(await def.check(ctx('wise'), w.ref, req())).toMatchObject({
      state: 'paid',
      reference: `Wise ${w.ref}`,
    });
    const sepa = await def.send(
      ctx('wise'),
      req({
        id: 'tr_2',
        methodKey: 'bank_sepa',
        currency: 'EUR',
        recipient: { accountHolder: 'Anna Schmidt', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' },
      }),
    );
    const t = sim.state.transfers.get(sepa.ref);
    expect(t?.to).toBe('Anna Schmidt <DE89370400440532013000>');
  });

  it('fails when the balance is too low', async () => {
    await mode({ provider: 'wise', balanceCents: 100 });
    const r = await def.send(
      ctx('wise'),
      req({ methodKey: 'wise', recipient: { accountHolder: 'Anna Schmidt', email: 'anna@example.test' } }),
    );
    expect(r).toMatchObject({ state: 'failed', providerStatus: 'REJECTED' });
    expect(r.detail).toContain('balance');
  });
});

describe('NOWPayments', () => {
  const def = nowpayments as NonNullable<typeof nowpayments>;
  const crypto = req({
    methodKey: 'usdt_trc20',
    currency: 'USDT',
    recipient: { address: 'TXYZsimulatoraddress0001' },
  });

  it('checks the credentials', async () => {
    await expect(def.test(ctx('nowpayments'))).resolves.toBe('Signed in to NOWPayments (2 balances)');
    await expect(def.test(ctx('nowpayments', { password: 'wrong' }))).rejects.toMatchObject({ status: 401 });
  });

  it('pays to the wallet and verifies with the 2FA secret', async () => {
    const r = await def.send(ctx('nowpayments'), crypto);
    expect(r).toMatchObject({ state: 'pending', providerStatus: 'VERIFIED' });
    const t = sim.state.transfers.get(r.ref);
    expect(t).toMatchObject({ currency: 'usdttrc20', amount: '123.45', key: 'tr_1', verified: true });
    const done = await def.check(ctx('nowpayments'), r.ref, crypto);
    expect(done.state).toBe('paid');
    expect(done.reference).toMatch(/^0x/);
  });

  it('without the 2FA secret, waits until verified in NOWPayments', async () => {
    const r = await def.send(ctx('nowpayments', { twoFactorSecret: '' }), crypto);
    expect(r).toMatchObject({ state: 'pending', providerStatus: 'WAITING' });
    expect(r.detail).toContain('2FA');
    expect((await def.check(ctx('nowpayments'), r.ref, crypto)).state).toBe('pending');
    await sim.app.fetch(new Request(`http://sim/_sim/nowpayments/${r.ref}/verify`, { method: 'POST' }));
    expect((await def.check(ctx('nowpayments'), r.ref, crypto)).state).toBe('paid');
  });

  it('pays only its coins', async () => {
    await expect(def.send(ctx('nowpayments'), req())).rejects.toThrow('does not pay paypal');
    expect(def.idempotent).toBe(false);
  });
});
