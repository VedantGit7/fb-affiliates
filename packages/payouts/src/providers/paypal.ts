/**
 * PayPal Payouts (REST v1): a batch of one item per payment part, to the partner's PayPal email.
 * Our part id is the batch's sender_batch_id and the PayPal-Request-Id, so sending again returns
 * the same batch. Built from PayPal's public API reference; check it against the sandbox first.
 *
 *   POST /v1/oauth2/token              client credentials → access token
 *   POST /v1/payments/payouts          the batch → payout_batch_id
 *   GET  /v1/payments/payouts/{id}     the item's transaction_status
 */
import { minorToDecimal } from '@fb/shared/currencies';
import { baseUrl, call, need } from '../http';
import type { PayoutProviderDefinition, ProviderContext, TransferResult } from '../types';

const LABEL = 'PayPal';

async function token(ctx: ProviderContext): Promise<string> {
  const [id, secret] = need(ctx, LABEL, 'clientId', 'clientSecret');
  const r = await call<{ access_token?: string }>(
    ctx,
    LABEL,
    'POST',
    `${baseUrl(paypal, ctx)}/v1/oauth2/token`,
    {
      headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` },
      form: { grant_type: 'client_credentials' },
    },
  );
  if (!r.access_token) throw new Error('PayPal gave no access token');
  return r.access_token;
}

interface Batch {
  batch_header?: { payout_batch_id?: string; batch_status?: string };
  items?: {
    transaction_id?: string;
    transaction_status?: string;
    errors?: { name?: string; message?: string };
  }[];
}

const PAID = new Set(['SUCCESS']);
const FAILED = new Set(['FAILED', 'RETURNED', 'BLOCKED', 'REFUNDED', 'REVERSED', 'DENIED']);

function result(ref: string, b: Batch): TransferResult {
  const item = b.items?.[0];
  const batch = b.batch_header?.batch_status ?? 'PENDING';
  const status = item?.transaction_status ?? batch;
  if (PAID.has(status))
    return { ref, state: 'paid', providerStatus: status, reference: item?.transaction_id ?? ref };
  if (FAILED.has(status) || batch === 'DENIED' || batch === 'CANCELED')
    return {
      ref,
      state: 'failed',
      providerStatus: status,
      detail: item?.errors?.message ?? `PayPal: ${status}`,
    };
  return {
    ref,
    state: 'pending',
    providerStatus: status,
    detail:
      status === 'UNCLAIMED' ? 'the email has no PayPal account yet; PayPal returns it after 30 days' : null,
  };
}

export const paypal: PayoutProviderDefinition = {
  key: 'paypal',
  label: LABEL,
  description: 'PayPal Payouts: pays to the partner’s PayPal email.',
  methods: { paypal: [] },
  credentialFields: [
    { key: 'clientId', label: 'Client ID', secret: false, required: true },
    { key: 'clientSecret', label: 'Secret', secret: true, required: true },
  ],
  baseUrls: { SANDBOX: 'https://api-m.sandbox.paypal.com', LIVE: 'https://api-m.paypal.com' },
  idempotent: true,
  async test(ctx) {
    await token(ctx);
    return 'Signed in to PayPal';
  },
  async send(ctx, req) {
    const email = req.recipient.email?.trim();
    if (!email) throw new Error('The payout account has no PayPal email');
    const t = await token(ctx);
    const b = await call<Batch>(ctx, LABEL, 'POST', `${baseUrl(paypal, ctx)}/v1/payments/payouts`, {
      headers: { authorization: `Bearer ${t}`, 'paypal-request-id': req.id },
      json: {
        sender_batch_header: {
          sender_batch_id: req.id,
          email_subject: 'You have a payment',
          email_message: req.note,
        },
        items: [
          {
            recipient_type: 'EMAIL',
            amount: { value: minorToDecimal(req.amountCents, req.currency), currency: req.currency },
            receiver: email,
            note: req.note,
            sender_item_id: req.id,
          },
        ],
      },
    });
    const ref = b.batch_header?.payout_batch_id;
    if (!ref) throw new Error('PayPal gave no batch id');
    return result(ref, b);
  },
  async check(ctx, ref) {
    const t = await token(ctx);
    const b = await call<Batch>(
      ctx,
      LABEL,
      'GET',
      `${baseUrl(paypal, ctx)}/v1/payments/payouts/${encodeURIComponent(ref)}`,
      {
        headers: { authorization: `Bearer ${t}` },
      },
    );
    return result(ref, b);
  },
};
