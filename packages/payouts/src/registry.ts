/** The payout providers the app can use (FIN-9). Rise and Payoneer come later. */
import { nowpayments } from './providers/nowpayments';
import { paypal } from './providers/paypal';
import { wise } from './providers/wise';
import type { PayoutProviderDefinition } from './types';

export const PAYOUT_PROVIDERS: Readonly<Record<string, PayoutProviderDefinition>> = {
  paypal,
  wise,
  nowpayments,
};
export const PAYOUT_PROVIDER_KEYS = Object.keys(PAYOUT_PROVIDERS);

export function payoutProvider(key: string): PayoutProviderDefinition | null {
  return Object.hasOwn(PAYOUT_PROVIDERS, key) ? (PAYOUT_PROVIDERS[key] as PayoutProviderDefinition) : null;
}

/** Whether the provider can pay this method in this currency. */
export function providerPays(def: PayoutProviderDefinition, methodKey: string, currency: string): boolean {
  const currencies = def.methods[methodKey];
  return !!currencies && (currencies.length === 0 || currencies.includes(currency));
}
