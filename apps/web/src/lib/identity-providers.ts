/**
 * Funded Beyond's accounts with identity check providers (SPEC ONB-5), set up by staff like the
 * payout providers: credentials encrypted at rest and never sent back, an account starts paused,
 * staff test it, then switch it on. Live accounts work only with IDENTITY_ALLOW_LIVE=true.
 */
import type { IdentityProviderAccount } from '@fb/db';
import { identityCredentialsContext, identityLiveAllowed } from '@fb/engine';
import { IDENTITY_PROVIDERS, type IdentityProviderDefinition, identityProvider } from '@fb/identity';
import { decryptJson, encryptJson } from '@fb/shared/secret-box';
import { z } from 'zod';
import { appUrl } from './brand';

export const MAX_IDENTITY_ACCOUNTS = 10;
/** Made by test and seed data only; not shown to staff */
export const PLACEHOLDER_ACCOUNT = 'Placeholder for seed data or tests';
export const LIVE_OFF = 'Live identity checks are switched off on this server (IDENTITY_ALLOW_LIVE)';

export function identitySimulatorUrl(provider: string): string {
  const base = (process.env.IDENTITY_SIMULATOR_URL || 'http://127.0.0.1:4010/identity').replace(/\/+$/, '');
  return `${base}/${provider}`;
}

/** Where the provider sends its webhooks */
export function identityWebhookUrl(provider: string): string {
  return `${appUrl()}/api/webhook/identity/${provider}`;
}

const environment = z.enum(['SIMULATOR', 'SANDBOX', 'LIVE']);
const credentials = z.record(z.string().min(1).max(64), z.string().max(4000));
const levels = z
  .object({
    levelIndividual: z.string().trim().max(100).optional(),
    levelCompany: z.string().trim().max(100).optional(),
  })
  .strict();
const baseUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === '' || /^https?:\/\/[^\s]+$/i.test(v), 'Use an http(s) address')
  .nullable()
  .optional();

export const identityAccountCreate = z
  .object({
    provider: z.string().refine((k) => identityProvider(k) !== null, 'Choose a provider'),
    name: z.string().trim().min(2).max(100),
    environment,
    baseUrl,
    credentials: credentials.default({}),
    settings: levels.default({}),
  })
  .strict();

export const identityAccountUpdate = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    environment: environment.optional(),
    baseUrl,
    credentials: credentials.optional(),
    settings: levels.optional(),
    status: z.enum(['ACTIVE', 'PAUSED']).optional(),
  })
  .strict();

export class IdentitySetupError extends Error {}

export function readIdentityCredentials(
  a: Pick<IdentityProviderAccount, 'id' | 'credentialsEncrypted'>,
): Record<string, string> {
  return a.credentialsEncrypted
    ? decryptJson<Record<string, string>>(a.credentialsEncrypted, identityCredentialsContext(a.id))
    : {};
}

export function mergeIdentityCredentials(
  def: IdentityProviderDefinition,
  id: string,
  current: Record<string, string>,
  changes: Record<string, string>,
): string | null {
  const known = new Set(def.credentialFields.map((f) => f.key));
  const next = { ...current };
  for (const [k, v] of Object.entries(changes)) {
    if (!known.has(k)) throw new IdentitySetupError(`${def.label} has no field ${k}`);
    if (v.trim()) next[k] = v.trim();
    else delete next[k];
  }
  return Object.keys(next).length ? encryptJson(next, identityCredentialsContext(id)) : null;
}

/** Level names kept: only the provider's own, empty ones dropped (the default is used). */
export function cleanLevels(def: IdentityProviderDefinition, s: Record<string, string | undefined>) {
  const out: Record<string, string> = {};
  for (const f of def.levelFields) {
    const v = s[f.key]?.trim();
    if (v) out[f.key] = v;
  }
  return out;
}

export function identityActivationProblem(
  a: Pick<IdentityProviderAccount, 'provider' | 'environment' | 'baseUrl'>,
  creds: Record<string, string>,
): string | null {
  const def = identityProvider(a.provider);
  if (!def) return 'Unknown provider';
  if (a.environment === 'LIVE' && !identityLiveAllowed()) return LIVE_OFF;
  if (a.environment === 'SIMULATOR' && !a.baseUrl) return 'The simulator needs its address';
  const missing = def.credentialFields.filter((f) => !creds[f.key]).map((f) => f.label);
  return missing.length ? `Fill in ${missing.join(', ')}` : null;
}

export function presentIdentityAccount(a: IdentityProviderAccount & { _count: { checks: number } }) {
  const def = identityProvider(a.provider);
  const creds = readIdentityCredentials(a);
  const settings = (a.settings ?? {}) as Record<string, string>;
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
    credentialsSet: Object.keys(creds),
    levels: Object.fromEntries(
      (def?.levelFields ?? []).map((f) => [f.key, { value: settings[f.key] ?? null, default: f.default }]),
    ),
    checks: a._count.checks,
    webhookUrl: identityWebhookUrl(a.provider),
    activationProblem: identityActivationProblem(a, creds),
    createdAt: a.createdAt,
  };
}

export function identityDefinitions() {
  return Object.values(IDENTITY_PROVIDERS).map((d) => ({
    key: d.key,
    label: d.label,
    description: d.description,
    credentialFields: d.credentialFields,
    levelFields: d.levelFields,
    simulatorUrl: identitySimulatorUrl(d.key),
    webhookUrl: identityWebhookUrl(d.key),
  }));
}

export const identityAccountInclude = { _count: { select: { checks: true } } } as const;
