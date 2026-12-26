/**
 * The payout-provider interface (SPEC FIN-9). A provider pays one payment part at a time: `send`
 * hands it over (our part id is the idempotency key where the provider has one), `check` asks how
 * it went. Amounts are minor units of the part's payout currency (@fb/shared/currencies).
 */

export type ProviderEnvironment = 'SIMULATOR' | 'SANDBOX' | 'LIVE';

/** What the app knows about its account with the provider. Credentials are decrypted. */
export interface ProviderContext {
  environment: ProviderEnvironment;
  /** Null: the provider's own address for the environment (a simulator always has one) */
  baseUrl: string | null;
  credentials: Record<string, string>;
  /** For tests; defaults to the global fetch */
  fetch?: typeof fetch;
  /** For tests; defaults to now */
  now?: () => Date;
}

export interface PayoutRequest {
  /** Our id for it (the payment part) */
  id: string;
  methodKey: string;
  /** ISO 4217 code or coin (USDT, BTC, …) */
  currency: string;
  /** Minor units of `currency` */
  amountCents: number;
  /** The partner's payout details (decrypted), as the method's form has them */
  recipient: Record<string, string>;
  /** Shown to the partner where the provider allows it */
  note: string;
}

export type TransferState = 'pending' | 'paid' | 'failed';

export interface TransferResult {
  /** The provider's id for the transfer (batch, transfer, withdrawal) */
  ref: string;
  state: TransferState;
  /** The provider's own word for it, for staff */
  providerStatus: string;
  /** Written on the part when paid: a transaction id or blockchain hash */
  reference?: string | null;
  /** Why it failed, or what it waits for */
  detail?: string | null;
}

/**
 * A provider refused or could not be reached. `retryable` errors (no answer, 429, 5xx) can be
 * sent again; others need staff.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface CredentialField {
  key: string;
  label: string;
  /** Never shown again once saved */
  secret: boolean;
  required: boolean;
  help?: string;
}

export interface PayoutProviderDefinition {
  key: string;
  label: string;
  description: string;
  /** Payout methods (@fb/shared/payout-methods) it can pay, and in which currencies (empty: any) */
  methods: Readonly<Record<string, readonly string[]>>;
  credentialFields: readonly CredentialField[];
  baseUrls: Readonly<Record<'SANDBOX' | 'LIVE', string>>;
  /**
   * Whether sending the same part again can never pay twice (the provider keeps our id). If not,
   * a send whose answer was lost waits for staff instead of being sent again.
   */
  idempotent: boolean;
  /** Checks the credentials; says what it found (e.g. the profile or balance) */
  test(ctx: ProviderContext): Promise<string>;
  send(ctx: ProviderContext, req: PayoutRequest): Promise<TransferResult>;
  check(ctx: ProviderContext, ref: string, req: PayoutRequest): Promise<TransferResult>;
}
