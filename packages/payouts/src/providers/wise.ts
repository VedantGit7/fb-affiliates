/**
 * Wise (Platform API): a quote, a recipient, a transfer and its funding from the Wise balance. The
 * transfer's customerTransactionId is a UUID made from our part id, so creating it again returns
 * the same transfer. Pays the `wise` method (to the partner's Wise email) and SEPA bank accounts
 * in euros (to the IBAN). Built from Wise's public API reference; check it against the sandbox.
 *
 *   GET  /v1/profiles/{profile}                          the credentials
 *   POST /v3/profiles/{profile}/quotes                   quote → id
 *   POST /v1/accounts                                    recipient → id
 *   POST /v1/transfers                                   transfer → id
 *   POST /v3/profiles/{profile}/transfers/{id}/payments  fund it from the balance
 *   GET  /v1/transfers/{id}                              its status
 */
import { createHash } from 'node:crypto';
import { minorToDecimal } from '@fb/shared/currencies';
import { baseUrl, call, need } from '../http';
import type { PayoutProviderDefinition, ProviderContext, TransferResult } from '../types';

const LABEL = 'Wise';

/** A stable UUID (version 5 layout) for our id. */
export function uuidFor(id: string): string {
  const h = createHash('sha1').update(`fb-payout:${id}`).digest();
  h[6] = ((h[6] as number) & 0x0f) | 0x50;
  h[8] = ((h[8] as number) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

function auth(ctx: ProviderContext) {
  const [tokenValue, profile] = need(ctx, LABEL, 'apiToken', 'profileId');
  return { headers: { authorization: `Bearer ${tokenValue}` }, profile: profile as string };
}

const FAILED = new Set(['cancelled', 'funds_refunded', 'bounced_back', 'charged_back']);

function result(ref: string, status: string): TransferResult {
  if (status === 'outgoing_payment_sent')
    return { ref, state: 'paid', providerStatus: status, reference: `Wise ${ref}` };
  if (FAILED.has(status))
    return { ref, state: 'failed', providerStatus: status, detail: `Wise: ${status.replace(/_/g, ' ')}` };
  return { ref, state: 'pending', providerStatus: status };
}

export const wise: PayoutProviderDefinition = {
  key: 'wise',
  label: LABEL,
  description: 'Wise: pays to the partner’s Wise email, or to a euro IBAN (SEPA), from your Wise balance.',
  methods: { wise: [], bank_sepa: ['EUR'] },
  credentialFields: [
    { key: 'apiToken', label: 'API token', secret: true, required: true },
    { key: 'profileId', label: 'Business profile ID', secret: false, required: true },
  ],
  baseUrls: { SANDBOX: 'https://api.sandbox.transferwise.tech', LIVE: 'https://api.wise.com' },
  idempotent: true,
  async test(ctx) {
    const a = auth(ctx);
    const p = await call<{ id?: number; type?: string; details?: { name?: string } }>(
      ctx,
      LABEL,
      'GET',
      `${baseUrl(wise, ctx)}/v1/profiles/${encodeURIComponent(a.profile)}`,
      { headers: a.headers },
    );
    return `Wise profile ${p.id ?? a.profile}${p.details?.name ? ` (${p.details.name})` : ''}`;
  },
  async send(ctx, req) {
    const a = auth(ctx);
    const base = baseUrl(wise, ctx);
    const sepa = req.methodKey === 'bank_sepa';
    const holder = req.recipient.accountHolder?.trim();
    if (!holder) throw new Error('The payout account has no account holder name');
    if (sepa ? !req.recipient.iban : !req.recipient.email)
      throw new Error('The payout account has no Wise email or IBAN');
    const amount = Number(minorToDecimal(req.amountCents, req.currency));
    const quote = await call<{ id: string }>(ctx, LABEL, 'POST', `${base}/v3/profiles/${a.profile}/quotes`, {
      headers: a.headers,
      json: {
        sourceCurrency: req.currency,
        targetCurrency: req.currency,
        targetAmount: amount,
        payOut: 'BALANCE',
      },
    });
    const account = await call<{ id: number }>(ctx, LABEL, 'POST', `${base}/v1/accounts`, {
      headers: a.headers,
      json: {
        currency: req.currency,
        type: sepa ? 'iban' : 'email',
        profile: Number(a.profile),
        accountHolderName: holder,
        details: sepa ? { legalType: 'PRIVATE', iban: req.recipient.iban } : { email: req.recipient.email },
      },
    });
    const transfer = await call<{ id: number; status: string }>(ctx, LABEL, 'POST', `${base}/v1/transfers`, {
      headers: a.headers,
      json: {
        targetAccount: account.id,
        quoteUuid: quote.id,
        customerTransactionId: uuidFor(req.id),
        details: { reference: req.note.slice(0, 35) },
      },
    });
    const ref = String(transfer.id);
    if (transfer.status === 'incoming_payment_waiting') {
      const paid = await call<{ status: string; errorCode?: string | null }>(
        ctx,
        LABEL,
        'POST',
        `${base}/v3/profiles/${a.profile}/transfers/${ref}/payments`,
        { headers: a.headers, json: { type: 'BALANCE' } },
      );
      if (paid.status !== 'COMPLETED')
        return {
          ref,
          state: 'failed',
          providerStatus: paid.status,
          detail: `Wise did not fund it from the balance${paid.errorCode ? ` (${paid.errorCode})` : ''}`,
        };
      return { ref, state: 'pending', providerStatus: 'processing' };
    }
    return result(ref, transfer.status);
  },
  async check(ctx, ref) {
    const a = auth(ctx);
    const t = await call<{ status: string }>(
      ctx,
      LABEL,
      'GET',
      `${baseUrl(wise, ctx)}/v1/transfers/${encodeURIComponent(ref)}`,
      {
        headers: a.headers,
      },
    );
    return result(ref, t.status);
  },
};
