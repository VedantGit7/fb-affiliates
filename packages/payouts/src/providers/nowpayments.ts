/**
 * NOWPayments mass payouts (crypto): one withdrawal per payment part to the partner's wallet,
 * from the NOWPayments custody balance. A payout needs a JWT (email and password) and is then
 * verified with the account's 2FA code: with the 2FA secret saved it is verified at once,
 * otherwise it waits until someone verifies it in NOWPayments. NOWPayments keeps no idempotency
 * key, so a send whose answer was lost is not sent again; staff check NOWPayments first. Built
 * from NOWPayments' public API reference; check it against the sandbox.
 *
 *   POST /v1/auth                        email and password → token
 *   GET  /v1/balance                     the credentials (x-api-key)
 *   POST /v1/payout                      the withdrawal → batch id
 *   POST /v1/payout/{batch}/verify       the 2FA code
 *   GET  /v1/payout/{batch}              the withdrawal's status and hash
 */
import { minorToDecimal } from '@fb/shared/currencies';
import { baseUrl, call, need } from '../http';
import { totpCode } from '../totp';
import type { PayoutProviderDefinition, ProviderContext, TransferResult } from '../types';

const LABEL = 'NOWPayments';

/** Our crypto payout methods and the coin codes NOWPayments uses for them */
export const NOWPAYMENTS_COINS: Readonly<Record<string, string>> = {
  usdt_trc20: 'usdttrc20',
  usdt_erc20: 'usdterc20',
  usdc_erc20: 'usdcerc20',
  btc: 'btc',
  eth: 'eth',
};

async function jwt(ctx: ProviderContext): Promise<string> {
  const [email, password] = need(ctx, LABEL, 'email', 'password');
  const r = await call<{ token?: string }>(ctx, LABEL, 'POST', `${baseUrl(nowpayments, ctx)}/v1/auth`, {
    json: { email, password },
  });
  if (!r.token) throw new Error('NOWPayments gave no token');
  return r.token;
}

interface Withdrawal {
  id?: string;
  status?: string;
  hash?: string | null;
  error?: string | null;
  unique_external_id?: string | null;
}

const FAILED = new Set(['FAILED', 'REJECTED']);

function result(ref: string, w: Withdrawal | undefined, waitingFor2fa = false): TransferResult {
  const status = (w?.status ?? 'WAITING').toUpperCase();
  if (status === 'FINISHED') return { ref, state: 'paid', providerStatus: status, reference: w?.hash ?? ref };
  if (FAILED.has(status))
    return { ref, state: 'failed', providerStatus: status, detail: w?.error ?? `NOWPayments: ${status}` };
  return {
    ref,
    state: 'pending',
    providerStatus: status,
    detail: waitingFor2fa ? 'waiting to be verified with the 2FA code in NOWPayments' : null,
  };
}

export const nowpayments: PayoutProviderDefinition = {
  key: 'nowpayments',
  label: LABEL,
  description:
    'NOWPayments: pays crypto to the partner’s wallet (USDT, USDC, BTC, ETH) from your custody balance.',
  methods: Object.fromEntries(Object.keys(NOWPAYMENTS_COINS).map((k) => [k, []])),
  credentialFields: [
    { key: 'apiKey', label: 'API key', secret: true, required: true },
    { key: 'email', label: 'Account email', secret: false, required: true },
    { key: 'password', label: 'Account password', secret: true, required: true },
    {
      key: 'twoFactorSecret',
      label: '2FA secret',
      secret: true,
      required: false,
      help: 'The authenticator secret for verifying payouts. Without it, verify each payout in NOWPayments.',
    },
  ],
  baseUrls: { SANDBOX: 'https://api-sandbox.nowpayments.io', LIVE: 'https://api.nowpayments.io' },
  idempotent: false,
  async test(ctx) {
    const [key] = need(ctx, LABEL, 'apiKey');
    await jwt(ctx);
    const b = await call<Record<string, { amount?: number }>>(
      ctx,
      LABEL,
      'GET',
      `${baseUrl(nowpayments, ctx)}/v1/balance`,
      {
        headers: { 'x-api-key': key as string },
      },
    );
    const coins = Object.keys(b ?? {}).length;
    return `Signed in to NOWPayments (${coins} ${coins === 1 ? 'balance' : 'balances'})`;
  },
  async send(ctx, req) {
    const [key] = need(ctx, LABEL, 'apiKey');
    const coin = NOWPAYMENTS_COINS[req.methodKey];
    if (!coin) throw new Error(`NOWPayments does not pay ${req.methodKey}`);
    const address = req.recipient.address?.trim();
    if (!address) throw new Error('The payout account has no wallet address');
    const t = await jwt(ctx);
    const base = baseUrl(nowpayments, ctx);
    const headers = { 'x-api-key': key as string, authorization: `Bearer ${t}` };
    const batch = await call<{ id?: string; withdrawals?: Withdrawal[] }>(
      ctx,
      LABEL,
      'POST',
      `${base}/v1/payout`,
      {
        headers,
        json: {
          withdrawals: [
            {
              address,
              currency: coin,
              amount: Number(minorToDecimal(req.amountCents, req.currency)),
              unique_external_id: req.id,
            },
          ],
        },
      },
    );
    const ref = batch.id;
    if (!ref) throw new Error('NOWPayments gave no payout id');
    const secret = ctx.credentials.twoFactorSecret?.trim();
    if (!secret) return result(ref, batch.withdrawals?.[0], true);
    await call(ctx, LABEL, 'POST', `${base}/v1/payout/${encodeURIComponent(ref)}/verify`, {
      headers,
      json: { verification_code: totpCode(secret, ctx.now?.() ?? new Date()) },
    });
    // Verified: NOWPayments sends it now; check says when it is done
    return { ref, state: 'pending', providerStatus: 'VERIFIED' };
  },
  async check(ctx, ref) {
    const [key] = need(ctx, LABEL, 'apiKey');
    const r = await call<Withdrawal[] | { withdrawals?: Withdrawal[] }>(
      ctx,
      LABEL,
      'GET',
      `${baseUrl(nowpayments, ctx)}/v1/payout/${encodeURIComponent(ref)}`,
      { headers: { 'x-api-key': key as string } },
    );
    const list = Array.isArray(r) ? r : (r.withdrawals ?? []);
    return result(ref, list[0]);
  },
};
