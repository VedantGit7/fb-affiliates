/** Match-Trader records → our events. Used for both webhooks and the scheduled sync. */
import { extractAttribution } from '../../attribution';
import type { CanonicalEvent, CanonicalProduct, CanonicalTrade, PromoCodeSpec } from '../../types';
import type {
  MtAccount,
  MtDiscountCode,
  MtOffer,
  MtOrder,
  MtPropAccount,
  MtTrade,
  MtWebhook,
  MtWithdrawal,
} from './records';

/** Where a Match-Trader account may keep our click (see ../../handoff and docs/PROJECT.md). */
export const MT_ATTRIBUTION_FIELDS = [
  'leadDetails.source',
  'body.leadDetails.source',
  'accountInfo.leadDetails.source',
  'body.accountInfo.leadDetails.source',
  'remarks',
];

/** Decimal money → integer cents, without float drift (19.99 → 1999). */
export const toCents = (n: number | null | undefined) => (n == null ? undefined : Math.round(n * 100));
const when = (s: string) => new Date(s);

export function mapOffer(o: MtOffer): CanonicalProduct {
  return {
    externalId: o.uuid,
    name: o.name,
    type: o.type,
    steps: o.phases ?? undefined,
    accountSize: o.initialBalance ?? undefined,
    priceCents: toCents(o.price) ?? 0,
    currency: o.currency.toUpperCase(),
    active: o.active,
  };
}

export function mapAccount(a: MtAccount, fields: readonly string[] = MT_ATTRIBUTION_FIELDS): CanonicalEvent {
  const attribution = extractAttribution(a, fields);
  return {
    type: 'SIGNUP',
    externalId: a.uuid,
    occurredAt: when(a.created),
    trader: { externalId: a.uuid, email: a.email, country: a.addressDetails?.country },
    attribution,
    raw: a,
  };
}

export function mapOrder(o: MtOrder): CanonicalEvent[] {
  const trader = { externalId: o.accountUuid };
  const purchase: CanonicalEvent = {
    type: o.type === 'RESET' ? 'RESET' : 'PURCHASE',
    externalId: o.uuid,
    occurredAt: when(o.created),
    trader,
    attribution: o.discountCode ? { promoCode: o.discountCode } : undefined,
    product: { externalId: o.offerUuid },
    orderId: o.uuid,
    amountCents: toCents(o.amount),
    discountCents: toCents(o.discountAmount),
    taxCents: toCents(o.taxAmount),
    currency: o.currency.toUpperCase(),
    paymentMethod: o.paymentMethod ?? undefined,
    raw: o,
  };
  const reversals = o.refunds.map<CanonicalEvent>((r) => ({
    type: r.chargeback ? 'CHARGEBACK' : 'REFUND',
    externalId: r.uuid,
    occurredAt: when(r.created),
    trader,
    orderId: o.uuid,
    amountCents: toCents(r.amount),
    currency: o.currency.toUpperCase(),
    raw: r,
  }));
  return [purchase, ...reversals];
}

export function mapPropAccount(p: MtPropAccount): CanonicalEvent[] {
  const tradingAccount = {
    externalId: p.uuid,
    stage: p.phase,
    status: p.status,
    productExternalId: p.offerUuid,
    openedAt: when(p.created),
  };
  const base = { trader: { externalId: p.accountUuid }, tradingAccount, orderId: p.orderUuid, raw: p };
  const events: CanonicalEvent[] = [];
  if (p.phase === 'FUNDED') {
    events.push({ ...base, type: 'FUNDED', externalId: `${p.uuid}:FUNDED`, occurredAt: when(p.created) });
  }
  const changed = when(p.statusChanged ?? p.updated);
  const byStatus = {
    PASSED: 'CHALLENGE_PASSED',
    FAILED: 'CHALLENGE_FAILED',
    CLOSED: 'ACCOUNT_CLOSED',
  } as const;
  if (p.status !== 'ACTIVE') {
    events.push({
      ...base,
      type: byStatus[p.status],
      externalId: `${p.uuid}:${p.status}`,
      occurredAt: changed,
    });
  }
  return events;
}

export function mapWithdrawal(w: MtWithdrawal): CanonicalEvent[] {
  if (w.status !== 'PAID') return [];
  return [
    {
      type: 'TRADER_PAYOUT',
      externalId: w.uuid,
      occurredAt: when(w.updated),
      trader: { externalId: w.accountUuid },
      tradingAccount: { externalId: w.tradingAccountUuid },
      amountCents: toCents(w.amount),
      currency: w.currency.toUpperCase(),
      raw: w,
    },
  ];
}

/** A closed position → our trade. Notional = lots × contract size × close price. */
export function mapTrade(t: MtTrade): CanonicalTrade {
  return {
    externalId: t.uuid,
    trader: { externalId: t.accountUuid },
    tradingAccount: { externalId: t.tradingAccountUuid },
    symbol: t.symbol.slice(0, 32),
    side: t.side === 'SELL' ? 'SELL' : 'BUY',
    lots: t.volume,
    notionalCents: Math.round(t.volume * t.contractSize * t.closePrice * 100),
    profitCents: toCents(t.profit) ?? 0,
    // Fees and spread are costs: kept as positive amounts whatever sign the platform uses
    feeCents: t.commission == null ? undefined : Math.abs(toCents(t.commission) ?? 0),
    spreadCents: t.spreadCost == null ? undefined : Math.abs(toCents(t.spreadCost) ?? 0),
    currency: t.currency.toUpperCase(),
    openedAt: when(t.openTime),
    closedAt: when(t.closeTime),
  };
}

/** Our promo code → the platform's discount code body. */
export function toDiscountCode(p: PromoCodeSpec): Omit<MtDiscountCode, 'uuid'> {
  return {
    code: p.code,
    type: p.discountType === 'PERCENTAGE' ? 'PERCENTAGE' : 'AMOUNT',
    value: p.discountType === 'PERCENTAGE' ? p.value : p.value / 100,
    currency: p.currency,
    usageLimit: p.maxUses,
    validFrom: p.startsAt?.toISOString() ?? null,
    validTo: p.expiresAt?.toISOString() ?? null,
    active: p.active,
    partnerRef: p.partnerRef,
  };
}

/** A webhook envelope → events. Message types we do not use (logins, notes...) give none. */
export function mapWebhook(
  payload: unknown,
  fields: readonly string[] = MT_ATTRIBUTION_FIELDS,
): CanonicalEvent[] {
  const w = payload as MtWebhook;
  if (
    !w ||
    typeof w !== 'object' ||
    typeof w.messageType !== 'string' ||
    !w.body ||
    typeof w.body !== 'object'
  ) {
    throw new Error('Not a Match-Trader webhook (expected messageType and body)');
  }
  if (w.eventType === 'DELETED') return [];
  switch (w.messageType) {
    case 'ACCOUNT':
      return [mapAccount(w.body as MtAccount, fields)];
    case 'PROP_ORDER':
      return mapOrder(w.body as MtOrder);
    case 'PROP_ACCOUNT':
      return mapPropAccount(w.body as MtPropAccount);
    case 'WITHDRAWAL':
      return mapWithdrawal(w.body as MtWithdrawal);
    default:
      return [];
  }
}
