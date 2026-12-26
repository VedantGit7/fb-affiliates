/**
 * TradeLocker Brand API records, as its reference describes them (spec 1.7.0, read 2026-12-12 at
 * brand-docs.tradelocker.com). Only the fields we use. Numbers in reports come as strings.
 */

export interface TlPage<T> {
  data: T[];
  hasMore: boolean;
}

export interface TlUser {
  id: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  /** ISO 3166-1 alpha-2 */
  country?: string | null;
  /** Free text ("Any useful information."), set when the user is created: our click goes here */
  comment?: string | null;
  createdDateTime: string;
}

export interface TlAccount {
  accountId: string;
  accountName: string;
  userId: string;
  userGroupId: string;
  type: TlAccountType;
  status: 'ACTIVE' | 'RESTRICTED' | 'SUSPENDED';
  /** Free text a client can set when it creates the account */
  externalId?: string | null;
  createdDateTime: string;
}

export type TlAccountType = 'LIVE' | 'DEMO';

/** One row of reports/closed-positions-history-report */
export interface TlClosedPosition {
  instrument: string;
  /** Units per lot, e.g. "100000" */
  lotSize: string;
  accountId: string;
  positionId: string;
  closeTradeId: string;
  side: 'BUY' | 'SELL';
  /** The docs give no unit; their P&L formula (amount × lotSize × price difference) means lots */
  amount: string;
  openPrice: string;
  closePrice: string;
  openDateTime: string;
  closeDateTime: string;
  profit: string;
  netProfit: string;
  commission: string;
  swap: string;
  currency: string;
  /** Quote currency → `currency` when the position closed (our reading: the docs do not say) */
  closeTradeCrossPrice: string;
}
