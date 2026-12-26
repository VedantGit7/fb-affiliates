/**
 * Funded Beyond's accounts with payout providers (SPEC FIN-9), set up by staff. Credentials are
 * encrypted at rest and never sent back: the API says only which ones are set. An account starts
 * paused; staff test it, then switch it on. Live accounts work only with PAYOUTS_ALLOW_LIVE=true.
 */
import type { PayoutProviderAccount } from '@fb/db';
import { liveAllowed, providerCredentialsContext } from '@fb/engine';
import { PAYOUT_PROVIDERS, type PayoutProviderDefinition, payoutProvider } from '@fb/payouts';
import { decryptJson, encryptJson } from '@fb/shared/secret-box';
import { z } from 'zod';

export const MAX_PROVIDER_ACCOUNTS = 20;

/** Where the local simulator serves each provider (development and tests) */
export function simulatorUrl(provider: string): string {
  const base = (process.env.PAYOUT_SIMULATOR_URL || 'http://127.0.0.1:4010/payouts').replace(/\/+$/, '');
  return `${base}/${provider}`;
}

const environment = z.enum(['SIMULATOR', 'SANDBOX', 'LIVE']);
const credentials = z.record(z.string().min(1).max(64), z.string().max(4000));
const baseUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === '' || /^https?:\/\/[^\s]+$/i.test(v), 'Use an http(s) address')
  .nullable()
  .optional();

export const providerAccountCreate = z
  .object({
    provider: z.string().refine((k) => payoutProvider(k) !== null, 'Choose a provider'),
    name: z.string().trim().min(2).max(100),
    environment,
    baseUrl,
    credentials: credentials.default({}),
  })
  .strict();

export const providerAccountUpdate = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    environment: environment.optional(),
    baseUrl,
    // Only the fields sent change; an empty value clears that field
    credentials: credentials.optional(),
    status: z.enum(['ACTIVE', 'PAUSED']).optional(),
  })
  .strict();

export class ProviderSetupError extends Error {}

export function readCredentials(
  a: Pick<PayoutProviderAccount, 'id' | 'credentialsEncrypted'>,
): Record<string, string> {
  return a.credentialsEncrypted
    ? decryptJson<Record<string, string>>(a.credentialsEncrypted, providerCredentialsContext(a.id))
    : {};
}

/** Merges new credential values (only the provider's own fields) and encrypts them. */
export function mergeCredentials(
  def: PayoutProviderDefinition,
  id: string,
  current: Record<string, string>,
  changes: Record<string, string>,
): string | null {
  const known = new Set(def.credentialFields.map((f) => f.key));
  const next = { ...current };
  for (const [k, v] of Object.entries(changes)) {
    if (!known.has(k)) throw new ProviderSetupError(`${def.label} has no field ${k}`);
    if (v.trim()) next[k] = v.trim();
    else delete next[k];
  }
  return Object.keys(next).length ? encryptJson(next, providerCredentialsContext(id)) : null;
}

/** What stops the account from being switched on, or null. */
export function activationProblem(
  a: Pick<PayoutProviderAccount, 'provider' | 'environment' | 'baseUrl'>,
  creds: Record<string, string>,
): string | null {
  const def = payoutProvider(a.provider);
  if (!def) return 'Unknown provider';
  if (a.environment === 'LIVE' && !liveAllowed())
    return 'Live payouts are switched off on this server (PAYOUTS_ALLOW_LIVE)';
  if (a.environment === 'SIMULATOR' && !a.baseUrl) return 'The simulator needs its address';
  const missing = def.credentialFields.filter((f) => f.required && !creds[f.key]).map((f) => f.label);
  return missing.length ? `Fill in ${missing.join(', ')}` : null;
}

export function presentProviderAccount(
  a: PayoutProviderAccount & { methods: { methodKey: string }[]; _count: { transfers: number } },
) {
  const def = payoutProvider(a.provider);
  const creds = readCredentials(a);
  return {
    id: a.id,
    provider: a.provider,
    label: def?.label ?? a.provider,
    name: a.name,
    environment: a.environment,
    baseUrl: a.baseUrl,
    status: a.status,
    lastCheckedAt: a.lastCheckedAt,
    lastError: a.lastError,
    // Which credentials are filled in, never their values
    credentialsSet: Object.keys(creds),
    methods: a.methods.map((m) => m.methodKey),
    transfers: a._count.transfers,
    activationProblem: activationProblem(a, creds),
    createdAt: a.createdAt,
  };
}

export function providerDefinitions() {
  return Object.values(PAYOUT_PROVIDERS).map((d) => ({
    key: d.key,
    label: d.label,
    description: d.description,
    methods: Object.entries(d.methods).map(([methodKey, currencies]) => ({
      methodKey,
      currencies: [...currencies],
    })),
    credentialFields: d.credentialFields,
    idempotent: d.idempotent,
    simulatorUrl: simulatorUrl(d.key),
  }));
}

export const providerAccountInclude = {
  methods: { select: { methodKey: true } },
  _count: { select: { transfers: true } },
} as const;
