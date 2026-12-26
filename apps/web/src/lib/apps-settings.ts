/**
 * Third-party apps’ settings (APP-1): read and kept for a while, saved with their encrypted
 * secrets, and the content security policy they add. Small on purpose: the proxy uses it on
 * every page.
 */
import type { PrismaClient } from '@fb/db';
import { type AppsSettings, appsCsp, appsSettings, type CspExtra, isBlockedPage } from '@fb/shared/apps';
import { decryptSecret, encryptSecret } from '@fb/shared/secret-box';

type Db = PrismaClient;

// ─── Live or simulator ────────────────────────────────────────────────

export const appsLive = (env: NodeJS.ProcessEnv = process.env) => env.APPS_ALLOW_LIVE === 'true';
export const APPS_LIVE_OFF =
  'Live apps are switched off on this server (APPS_ALLOW_LIVE): the chat, the tag manager and the CRM use the local simulator';

const isLocal = (url: string) => {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** The simulator’s base address; it must be on this machine, so a typo sends nothing anywhere */
export function appsSimulatorUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = (env.APPS_SIMULATOR_URL || 'http://127.0.0.1:4010/apps').replace(/\/+$/, '');
  return isLocal(url) ? url : 'http://127.0.0.1:4010/apps';
}
export const appsSimulatorOrigin = () => new URL(appsSimulatorUrl()).origin;

// ─── Settings and secrets ─────────────────────────────────────────────

interface Secrets {
  intercomSecret?: string;
  hubspotToken?: string;
}
export type SecretKey = keyof Secrets;
const SECRET_CONTEXT: Record<SecretKey, string> = {
  intercomSecret: 'apps:intercom',
  hubspotToken: 'apps:hubspot',
};

// Every page asks for the policy, so the settings are kept for a while in each process. On
// globalThis: Next loads this file separately for the proxy, pages and routes; saving clears it.
const KEEP_MS = 15_000;
const cache = globalThis as { fbApps?: Map<string, { at: number; s: AppsSettings; secrets: Secrets }> };

async function read(db: Db, brandId: string) {
  cache.fbApps ??= new Map();
  const kept = cache.fbApps.get(brandId);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept;
  const row = await db.appSettings.findUnique({ where: { brandId } });
  const fresh = { at: Date.now(), s: appsSettings(row?.settings), secrets: (row?.secrets ?? {}) as Secrets };
  cache.fbApps.set(brandId, fresh);
  return fresh;
}
export const forgetApps = () => cache.fbApps?.clear();

export async function apps(db: Db, brandId: string): Promise<AppsSettings> {
  const s = (await read(db, brandId)).s;
  return {
    ...s,
    chat: { ...s.chat, hasSecret: !!(await read(db, brandId)).secrets.intercomSecret },
    crm: { ...s.crm, hasToken: !!(await read(db, brandId)).secrets.hubspotToken },
  };
}

export async function secret(db: Db, brandId: string, key: SecretKey): Promise<string | null> {
  const enc = (await read(db, brandId)).secrets[key];
  if (!enc) return null;
  try {
    return decryptSecret(enc, SECRET_CONTEXT[key]);
  } catch {
    return null;
  }
}

/** Saves one app’s settings; a secret is replaced when given and removed when null */
export async function saveApp(
  db: Db,
  brandId: string,
  userId: string | null,
  app: keyof AppsSettings,
  value: unknown,
  secretChange?: { key: SecretKey; value: string | null },
) {
  const before = await apps(db, brandId);
  const row = await db.appSettings.findUnique({ where: { brandId } });
  const settings = { ...((row?.settings as object) ?? {}), [app]: value };
  const secrets: Secrets = { ...((row?.secrets as Secrets) ?? {}) };
  if (secretChange) {
    if (secretChange.value === null) delete secrets[secretChange.key];
    else secrets[secretChange.key] = encryptSecret(secretChange.value, SECRET_CONTEXT[secretChange.key]);
  }
  await db.appSettings.upsert({
    where: { brandId },
    create: { brandId, settings: settings as object, secrets: secrets as object, updatedById: userId },
    update: { settings: settings as object, secrets: secrets as object, updatedById: userId },
  });
  forgetApps();
  return { before, after: await apps(db, brandId) };
}

/** What the content security policy adds on a page */
export async function appsCspFor(db: Db, brandId: string, path: string): Promise<CspExtra> {
  if (isBlockedPage(path)) return {};
  try {
    return appsCsp((await read(db, brandId)).s, path, appsLive(), appsSimulatorOrigin());
  } catch {
    return {};
  }
}
