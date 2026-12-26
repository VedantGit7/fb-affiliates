/**
 * Connectors in the admin (SPEC MTR-7, EVT-10): validation and how a connector is shown.
 * Credentials are write-only: the admin sees which are set, never their values. The Events API
 * signing secret is generated here and shown once.
 */
import { randomBytes } from 'node:crypto';
import type { Connector, Prisma, SyncRun } from '@fb/db';
import { credentialNames } from '@fb/ingest';
import { findPlatform, handoffSchema, isTraderPlatform, listPlatforms } from '@fb/platforms';
import { z } from 'zod';

/** The Events API's public address: API_URL at run time (one image for every environment) */
export const API_PUBLIC_URL = (
  process.env.API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  'http://localhost:3300'
).replace(/\/+$/, '');

export const newSigningSecret = () => `fbsk_${randomBytes(32).toString('base64url')}`;

const baseUrl = z
  .url({ protocol: /^https?$/ })
  .max(500)
  .refine((u) => !new URL(u).username && !new URL(u).password, 'No user name or password in the URL');

export const settingsSchema = z
  .object({
    registration: handoffSchema.nullable().optional(),
    // Events API and payment providers: whose IDs the sent trader IDs are (e.g. "match_trader")
    traderPlatform: z.string().refine(isTraderPlatform, 'Unknown platform').optional(),
    // Stripe: which of its objects is a purchase (only one, or a checkout would count twice)
    purchaseFrom: z.enum(['checkout', 'payment_intent']).optional(),
    // Platforms with several kinds of trading account: which ones count
    accountTypes: z
      .array(z.enum(['LIVE', 'DEMO']))
      .min(1)
      .max(2)
      .optional(),
    syncIntervalMinutes: z.number().int().min(1).max(1440).optional(),
    // Where the platform's records keep the click or partner code (field mapping, MTR-7); null = the platform's
    attributionFields: z
      .array(
        z
          .string()
          .regex(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/, 'Use dot paths like leadDetails.source')
          .max(100),
      )
      .min(1)
      .max(10)
      .nullable()
      .optional(),
  })
  .strict();

export const createSchema = z.object({
  platform: z.string().refine((k) => !!findPlatform(k), 'Unknown platform'),
  name: z.string().trim().min(1).max(80),
  environment: z.enum(['SIMULATOR', 'SANDBOX', 'LIVE']),
  baseUrl: baseUrl.nullable().optional(),
  settings: settingsSchema.optional(),
});

export const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    environment: z.enum(['SIMULATOR', 'SANDBOX', 'LIVE']).optional(),
    baseUrl: baseUrl.nullable().optional(),
    status: z.enum(['ACTIVE', 'PAUSED', 'DISABLED']).optional(),
    settings: settingsSchema.optional(),
    // Only the given names change; an empty string removes one
    credentials: z.record(z.string().max(64), z.string().max(4096)).optional(),
    rotateSigningSecret: z.literal(true).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

/** Settings kept from the stored value that the admin form does not edit (e.g. client tuning). */
export function mergeSettings(
  stored: unknown,
  incoming: z.infer<typeof settingsSchema>,
): Prisma.InputJsonObject {
  const base = stored && typeof stored === 'object' ? { ...(stored as Record<string, unknown>) } : {};
  for (const [k, v] of Object.entries(incoming)) {
    if (v === null) delete base[k];
    else if (v !== undefined) base[k] = v;
  }
  return base as Prisma.InputJsonObject;
}

export function platformsForAdmin() {
  return listPlatforms().map((p) => ({
    key: p.key,
    name: p.name,
    description: p.description,
    kind: p.kind,
    ingestion: p.ingestion,
    verified: p.verified,
    credentialFields: p.credentialFields,
    defaultHandoff: p.defaultHandoff,
    accountTypes: p.accountTypes ?? null,
    hasSync: !!p.createSync,
    hasWebhooks: !!p.verifyWebhook,
  }));
}

export function presentConnector(c: Connector & { syncRuns?: SyncRun[] }) {
  const p = findPlatform(c.platform);
  let credentialsSet: string[] = [];
  let credentialsError: string | null = null;
  try {
    credentialsSet = credentialNames(c);
  } catch {
    credentialsError = 'Stored credentials cannot be decrypted (was DATA_ENCRYPTION_KEYS changed?)';
  }
  const lastRun = c.syncRuns?.[0];
  return {
    id: c.id,
    platform: c.platform,
    platformName: p?.name ?? c.platform,
    name: c.name,
    environment: c.environment,
    baseUrl: c.baseUrl,
    status: c.status,
    settings: c.settings,
    credentialFields: p?.credentialFields ?? [],
    credentialsSet,
    credentialsError,
    lastSyncAt: c.lastSyncAt,
    lastError: c.lastError,
    lastRun: lastRun
      ? {
          id: lastRun.id,
          kind: lastRun.kind,
          status: lastRun.status,
          startedAt: lastRun.startedAt,
          finishedAt: lastRun.finishedAt,
        }
      : null,
    hasSync: !!p?.createSync,
    webhookUrl: p?.verifyWebhook ? `${API_PUBLIC_URL}/webhooks/${c.platform}/${c.id}` : null,
    // What to switch on at the platform, when it lets you choose
    webhookEvents: p?.webhookEvents?.(c.settings) ?? null,
    eventsUrl: c.platform === 'events_api' ? `${API_PUBLIC_URL}/v1/events` : null,
    createdAt: c.createdAt,
  };
}

export type ConnectorView = ReturnType<typeof presentConnector>;
