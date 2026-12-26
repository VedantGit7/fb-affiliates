/**
 * Every supported trading platform. To add one: write src/adapters/<name>.ts implementing
 * PlatformAdapter, and add it to the list below. Nothing else (no migration) is needed.
 */
import { eventsApi } from './adapters/events-api';
import { matchTrader } from './adapters/match-trader/index';
import { stripe } from './adapters/stripe/index';
import { tradeLocker } from './adapters/tradelocker/index';
import type { PlatformAdapter, PlatformKey } from './types';

const ADAPTERS: PlatformAdapter[] = [matchTrader, tradeLocker, stripe, eventsApi];

/** Event sources that are not platforms. */
export const OTHER_EVENT_SOURCES = ['manual', 'import'] as const;

export const isPlatformKeyFormat = (key: string) => /^[a-z][a-z0-9_]{1,31}$/.test(key);

const byKey = new Map<PlatformKey, PlatformAdapter>();
for (const a of ADAPTERS) {
  if (!isPlatformKeyFormat(a.key)) throw new Error(`Bad platform key "${a.key}"`);
  if (byKey.has(a.key)) throw new Error(`Duplicate platform key "${a.key}"`);
  byKey.set(a.key, a);
}

export function listPlatforms(): readonly PlatformAdapter[] {
  return ADAPTERS;
}

export function findPlatform(key: string): PlatformAdapter | undefined {
  return byKey.get(key);
}

export function getPlatform(key: string): PlatformAdapter {
  const a = byKey.get(key);
  if (!a) throw new Error(`Unknown platform "${key}". Known: ${[...byKey.keys()].join(', ')}`);
  return a;
}

/**
 * Platforms whose trader IDs an event or an import can carry: every one except the payment
 * providers, which have no traders of their own.
 */
export function listTraderPlatforms(): readonly PlatformAdapter[] {
  return ADAPTERS.filter((a) => a.kind !== 'payment_provider');
}

export function isTraderPlatform(key: string): boolean {
  return listTraderPlatforms().some((a) => a.key === key);
}

export function isEventSource(key: string): boolean {
  return byKey.has(key) || (OTHER_EVENT_SOURCES as readonly string[]).includes(key);
}
