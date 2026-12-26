/**
 * Match-Trader record shapes, as our simulator serves them (MTR-10).
 *
 * Where Match-Trade documents a name, it is used: `uuid`, `created`, `updated`, `email`,
 * `personalDetails`, `addressDetails`, `leadDetails.source`, `accountConfiguration`, the webhook
 * envelope `messageType` / `eventType` / `body` / `id` / `timestamp`, and `/v1/offers`.
 * Prop orders, prop trading accounts, withdrawals, their paths and the webhook signature header
 * are OUR ASSUMPTION: the public docs do not show them. They live only in this folder, so when the
 * sandbox arrives (MTR-9) the differences are fixed here and nowhere else.
 */

export interface MtPage<T> {
  content: T[];
  page: number;
  size: number;
  last: boolean;
}

export interface MtOffer {
  uuid: string;
  name: string;
  type: 'CHALLENGE' | 'RESET' | 'ADDON';
  phases: number | null;
  initialBalance: number | null;
  price: number;
  currency: string;
  active: boolean;
}

export interface MtAccount {
  uuid: string;
  email: string;
  created: string;
  updated: string;
  personalDetails?: { firstname?: string; lastname?: string };
  addressDetails?: { country?: string };
  leadDetails?: { source?: string | null; statusUuid?: string | null };
  accountConfiguration?: { partnerId?: string };
}

export interface MtRefund {
  uuid: string;
  amount: number;
  chargeback: boolean;
  created: string;
}

/** A challenge, reset or add-on bought by a trader. */
export interface MtOrder {
  uuid: string;
  accountUuid: string;
  offerUuid: string;
  type: 'CHALLENGE' | 'RESET' | 'ADDON';
  status: 'PAID' | 'REFUNDED' | 'PARTIALLY_REFUNDED' | 'CHARGEBACK';
  amount: number;
  discountAmount: number;
  taxAmount: number;
  currency: string;
  discountCode: string | null;
  paymentMethod: string | null;
  created: string;
  updated: string;
  refunds: MtRefund[];
}

/** One trading account per stage (phase 1, phase 2, funded). */
export interface MtPropAccount {
  uuid: string;
  login: number;
  accountUuid: string;
  orderUuid: string;
  offerUuid: string;
  phase: 'PHASE_1' | 'PHASE_2' | 'FUNDED';
  status: 'ACTIVE' | 'PASSED' | 'FAILED' | 'CLOSED';
  created: string;
  updated: string;
  statusChanged: string | null;
}

/** A payout to a funded trader. */
export interface MtWithdrawal {
  uuid: string;
  accountUuid: string;
  tradingAccountUuid: string;
  amount: number;
  currency: string;
  status: 'PAID' | 'PENDING' | 'REJECTED';
  created: string;
  updated: string;
}

/**
 * A closed position on a trading account (MTR-4). OUR ASSUMPTION, like the prop records above:
 * path /v1/prop/trades, filtered by `updatedFrom` / `updatedTo` on the close time.
 */
export interface MtTrade {
  uuid: string;
  accountUuid: string;
  tradingAccountUuid: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number; // lots
  openPrice: number;
  closePrice: number;
  contractSize: number;
  profit: number;
  /** OUR ASSUMPTION: the trading fee charged, usually negative; absent when there is none */
  commission?: number;
  /** OUR ASSUMPTION: the spread cost in the account currency, when the platform reports it */
  spreadCost?: number;
  currency: string;
  openTime: string;
  closeTime: string;
}

/** A discount code traders can use at checkout (MTR-6). OUR ASSUMPTION: /v1/prop/discount-codes. */
export interface MtDiscountCode {
  uuid: string;
  code: string;
  type: 'PERCENTAGE' | 'AMOUNT';
  value: number; // percent, or an amount in `currency`
  currency: string;
  usageLimit: number | null;
  validFrom: string | null;
  validTo: string | null;
  active: boolean;
  partnerRef: string | null;
}

export type MtMessageType = 'ACCOUNT' | 'PROP_ORDER' | 'PROP_ACCOUNT' | 'WITHDRAWAL';

export interface MtWebhook {
  id: string;
  timestamp: string;
  messageType: MtMessageType | string;
  eventType: 'CREATED' | 'UPDATED' | 'DELETED' | string;
  body: unknown;
}

/** Our assumption: HMAC-SHA256 of the raw body with the webhook secret, hex, "sha256=" prefix. */
export const SIGNATURE_HEADER = 'x-signature';
