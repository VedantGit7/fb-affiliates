/**
 * The contract every trading platform implements. Match-Trader is the first; another platform
 * (cTrader, DXtrade, TradeLocker, a custom checkout...) is one new adapter file plus one line
 * in registry.ts. No database migration: platforms are stored by key.
 */

/** A platform key: lower-case letters, digits and "_", 2–32 characters, e.g. "match_trader". */
export type PlatformKey = string;

/** The event types the commission engine understands (mirrors the EventType enum in @fb/db). */
export const EVENT_TYPES = [
  'SIGNUP',
  'PURCHASE',
  'REFUND',
  'CHARGEBACK',
  'RESET',
  'CHALLENGE_PASSED',
  'CHALLENGE_FAILED',
  'FUNDED',
  'TRADER_PAYOUT',
  'ACCOUNT_CLOSED',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** What a platform tells us about who sent the trader. */
export interface Attribution {
  clickId?: string;
  referralCode?: string;
  promoCode?: string;
  /** Refer a friend: the signed `fbp_friend` value from the trader's link (RAF-2) */
  friendToken?: string;
  /** A trader's refer-a-friend code the buyer typed, when it is not sent as the promo code */
  friendCode?: string;
}

/** One platform event in our own shape, ready for the events table (SPEC EVT). */
export interface CanonicalEvent {
  type: EventType;
  /** The platform's ID for this event; with the platform and type it makes the idempotency key. */
  externalId: string;
  occurredAt: Date;
  /**
   * The name is only compared (hashed) with the partner's, for self-referral (FRD-2). A refund or
   * chargeback may leave `externalId` empty (payment providers do not know the trader): the
   * purchase it reverses says whose it is.
   */
  trader: { externalId: string; email?: string; country?: string; name?: string };
  attribution?: Attribution;
  /** What the site or platform saw of the buyer, for the fraud rules; hashed on arrival */
  client?: EventClient;
  product?: { externalId?: string; name?: string };
  /** Network mode: the offer and goal an advertiser's result is for (NET-2, NET-5) */
  offer?: { id?: string; goal?: string };
  tradingAccount?: {
    externalId: string;
    stage?: 'PHASE_1' | 'PHASE_2' | 'FUNDED';
    status?: 'ACTIVE' | 'PASSED' | 'FAILED' | 'CLOSED';
    productExternalId?: string;
    openedAt?: Date;
  };
  /** For a refund or chargeback: the purchase it reverses. */
  orderId?: string;
  amountCents?: number;
  discountCents?: number;
  taxCents?: number;
  /** The payment processor's fee on a purchase, if known (a plan can take it off RevShare) */
  feeCents?: number;
  currency?: string;
  paymentMethod?: string;
  raw: unknown;
}

/** The buyer as the site or payment provider saw them (FRD-2). Never stored as sent. */
export interface EventClient {
  ip?: string;
  userAgent?: string;
  /** A device ID from the site, e.g. a browser fingerprint or an app install ID */
  deviceId?: string;
  /** Country of the payment (card issuer or billing address), ISO 3166-1 alpha-2 */
  country?: string;
  /** The card fingerprint, wallet address or payer email the money came from */
  paymentFingerprint?: string;
  /** The source found a VPN or proxy */
  proxy?: boolean;
}

/** A product (challenge, reset, add-on) from the platform's catalogue (MTR-5). */
export interface CanonicalProduct {
  externalId: string;
  name: string;
  type: 'CHALLENGE' | 'RESET' | 'ADDON' | 'OTHER';
  steps?: number;
  accountSize?: number;
  priceCents: number;
  currency: string;
  active: boolean;
}

/** What a connector knows about itself, given to the adapter. Credentials are decrypted. */
export interface ConnectorContext {
  connectorId: string;
  environment: 'SIMULATOR' | 'SANDBOX' | 'LIVE';
  baseUrl: string | null;
  credentials: Record<string, string>;
  settings: unknown;
  /** For tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** One closed trade (position) on a trading account (MTR-4). */
export interface CanonicalTrade {
  externalId: string;
  trader: { externalId: string };
  tradingAccount: { externalId: string };
  symbol: string;
  side: 'BUY' | 'SELL';
  /** Lots, e.g. 0.5 */
  lots: number;
  /** Notional value of the position in `currency`, in cents */
  notionalCents: number;
  /** The trader's profit (negative for a loss) in `currency`, in cents */
  profitCents: number;
  /** The platform's trading fee (commission) the trader paid, in `currency`, in cents (IB-2) */
  feeCents?: number;
  /** The spread the trader paid, in `currency`, in cents, when the platform reports it (IB-2) */
  spreadCents?: number;
  currency: string;
  openedAt: Date;
  closedAt: Date;
}

/** Pulling data from the platform (MTR-3 scheduled sync, MTR-5 products). */
export interface PlatformSync {
  products(): Promise<CanonicalProduct[]>;
  /** Everything created or changed in the range, page by page. `from` null = everything. */
  changes(range: { from: Date | null; to: Date }): AsyncIterable<CanonicalEvent[]>;
  /** Trades closed in the range (MTR-4), page by page. Platforms without trading data leave it out. */
  trades?(range: { from: Date | null; to: Date }): AsyncIterable<CanonicalTrade[]>;
}

/** A promo code as it should exist on the platform (MTR-6). */
export interface PromoCodeSpec {
  code: string;
  /** PERCENTAGE: `value` is the percent; FIXED: `value` is an amount in `currency`, in cents */
  discountType: 'PERCENTAGE' | 'FIXED';
  value: number;
  currency: string;
  maxUses: number | null;
  startsAt: Date | null;
  expiresAt: Date | null;
  active: boolean;
  /** The partner's referral code, so the platform's records can show whose code it is */
  partnerRef: string | null;
}

/** Creating and updating promo codes on the platform (MTR-6). */
export interface PlatformPromoCodes {
  /** Creates the code, or updates the one with `platformId`. Returns the platform's ID for it. */
  upsert(spec: PromoCodeSpec, platformId: string | null): Promise<{ id: string }>;
}

export interface WebhookRequest {
  headers: { get(name: string): string | null };
  rawBody: string;
}

/**
 * How the click reaches the platform's registration (Track360 calls this the product URL
 * pattern). Links to `hosts` get `params`; each value is a template with {macros}.
 */
export interface RegistrationHandoff {
  /** Registration hosts; subdomains included. */
  hosts: string[];
  /** Query parameter name → template, e.g. { "cid": "{click_id}", "utm_source": "partners" }. */
  params: Record<string, string>;
}

/** How events arrive from the platform. */
export type IngestionMode = 'webhook' | 'stream' | 'poll' | 'push_api';

/** Something in a webhook that staff must know, and that no event can say. */
export interface PlatformAttention {
  /** The same key is told once */
  key: string;
  message: string;
  /** A mistake in the set-up: also shown on the connector until a payment comes in properly */
  setup?: boolean;
  /** Refuse the webhook, so the platform sends it again once the set-up is corrected */
  retry?: boolean;
}

/**
 * trading_platform: has its own traders. payment_provider: names traders by another platform's
 * IDs (the connector's `traderPlatform`). own_system: Funded Beyond's website or checkout.
 */
export type PlatformKind = 'trading_platform' | 'payment_provider' | 'own_system';

export interface PlatformAdapter {
  key: PlatformKey;
  name: string;
  description: string;
  kind: PlatformKind;
  ingestion: IngestionMode[];
  /** Used when a connector of this platform has no registration settings of its own. */
  defaultHandoff: RegistrationHandoff;
  /**
   * Where this platform's records may carry the click ID or partner code (dot paths, checked in
   * order), e.g. "leadDetails.source". Values are read with parseAttributionValue().
   */
  attributionFields: string[];
  /** Is this what we know about the platform confirmed by its documentation or a test account? */
  verified: boolean;
  /**
   * Turns one pushed payload (webhook body or stream message) into events. Platforms get this
   * when their connector is built (Match-Trader: P1 step 1.4, against the simulator first).
   */
  normalize?(payload: unknown, ctx?: ConnectorContext): CanonicalEvent[];
  /** Checks a webhook really came from the platform (MTR-2). Required to accept webhooks. */
  verifyWebhook?(req: WebhookRequest, ctx: ConnectorContext): boolean;
  /** What staff should hear about a (verified) webhook, or null. */
  attention?(payload: unknown, ctx: ConnectorContext): PlatformAttention | null;
  /** The event types to switch on at the platform for this connector's settings. */
  webhookEvents?(settings: unknown): string[];
  /** Scheduled sync. Platforms without it are push-only. */
  createSync?(ctx: ConnectorContext): PlatformSync;
  /** Pushing our promo codes to the platform, so traders can use them at checkout (MTR-6). */
  createPromoCodes?(ctx: ConnectorContext): PlatformPromoCodes;
  /** Kinds of trading account staff can choose from (settings.accountTypes); the first is the default. */
  accountTypes?: readonly string[];
  /** Credential names the connector needs (write-only in the admin), e.g. ["apiToken"]. */
  credentialFields: string[];
}
