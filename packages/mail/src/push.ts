/**
 * Web push (SPEC BEY-16) without a third-party library: VAPID (RFC 8292) signed with node:crypto.
 *
 * Pushes carry no data. The browser's push service only learns "something new"; the service
 * worker (apps/web/public/sw.js) then asks the app for the newest notification and shows it, so no
 * partner or staff data passes through Google, Mozilla, Apple or Microsoft.
 *
 * Keys: VAPID_PUBLIC_KEY (the uncompressed P-256 point, base64url) and VAPID_PRIVATE_KEY (the
 * private scalar, base64url); `generateVapidKeys()` makes a pair. VAPID_SUBJECT is a mailto: or
 * https: contact the push services can use (default: the app's address). Without keys, push is off.
 */
import { createPrivateKey, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import type { PrismaClient } from '@fb/db';
import { isPushEndpoint } from '@fb/shared/notifications';
import { appUrl } from './layout';

export const PUSH_TIMEOUT_MS = 10_000;
/** A subscription that fails this many times in a row is removed */
export const PUSH_MAX_FAILURES = 5;
/** Notifications older than this are not pushed any more (the worker was down) */
const PUSH_MAX_AGE_MS = 24 * 3_600_000;

const b64url = (b: Buffer) => b.toString('base64url');

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function vapidConfig(env: Record<string, string | undefined> = process.env): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: env.VAPID_SUBJECT?.trim() || appUrl(env as NodeJS.ProcessEnv) };
}

/** A new key pair, base64url (put them in the environment; the private one is a secret). */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  const priv = privateKey.export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(pub.x as string, 'base64url'),
    Buffer.from(pub.y as string, 'base64url'),
  ]);
  return { publicKey: b64url(point), privateKey: priv.d as string };
}

function signingKey(cfg: VapidConfig): KeyObject {
  const point = Buffer.from(cfg.publicKey, 'base64url');
  if (point.length !== 65 || point[0] !== 4) throw new Error('VAPID_PUBLIC_KEY is not a P-256 public key');
  return createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: cfg.privateKey,
      x: b64url(point.subarray(1, 33)),
      y: b64url(point.subarray(33, 65)),
    },
  });
}

/** The Authorization header for one push service (RFC 8292): a JWT valid for 12 hours. */
export function vapidAuthorization(endpoint: string, cfg: VapidConfig, now = new Date()): string {
  const aud = new URL(endpoint).origin;
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(
    Buffer.from(JSON.stringify({ aud, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: cfg.subject })),
  );
  const unsigned = `${header}.${claims}`;
  const sig = sign('sha256', Buffer.from(unsigned), { key: signingKey(cfg), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64url(sig)}, k=${cfg.publicKey}`;
}

export interface PushResult {
  ok: boolean;
  /** The subscription no longer exists (404 or 410): remove it */
  gone: boolean;
  status: number | null;
  error: string | null;
}

/** One push with no data to one subscription. */
export async function sendPush(
  endpoint: string,
  cfg: VapidConfig,
  opts: { now?: Date; fetch?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<PushResult> {
  if (!isPushEndpoint(endpoint, opts.env))
    return { ok: false, gone: true, status: null, error: 'not a known push service' };
  try {
    const res = await (opts.fetch ?? fetch)(endpoint, {
      method: 'POST',
      headers: {
        TTL: '86400',
        Urgency: 'normal',
        Authorization: vapidAuthorization(endpoint, cfg, opts.now),
        'Content-Length': '0',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    const ok = res.status >= 200 && res.status < 300;
    return {
      ok,
      gone: res.status === 404 || res.status === 410,
      status: res.status,
      error: ok ? null : `HTTP ${res.status}`,
    };
  } catch (e) {
    return { ok: false, gone: false, status: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The worker: one push to each device of everyone with new notifications marked for push.
 * Several notifications for one person make one push (the device shows the newest).
 */
export async function deliverDuePushes(
  prisma: PrismaClient,
  opts: {
    now?: Date;
    fetch?: typeof fetch;
    env?: Record<string, string | undefined>;
    limit?: number;
    /** Only these people's (tests) */
    userIds?: string[];
  } = {},
): Promise<{ people: number; sent: number; failed: number; removed: number }> {
  const out = { people: 0, sent: 0, failed: 0, removed: 0 };
  const now = opts.now ?? new Date();
  const only = opts.userIds ?? null;
  const claimed = await prisma.$queryRaw<{ user_id: string; created_at: Date }[]>`
    UPDATE notifications SET push_pending = false, pushed_at = ${now}
    WHERE id IN (
      SELECT id FROM notifications WHERE push_pending = true
        AND (${only}::text[] IS NULL OR user_id = ANY(${only}::text[]))
      ORDER BY created_at LIMIT ${opts.limit ?? 500} FOR NO KEY UPDATE SKIP LOCKED)
    RETURNING user_id, created_at`;
  const cfg = vapidConfig(opts.env);
  if (!cfg) return out;
  const fresh = new Set(
    claimed.filter((c) => now.getTime() - c.created_at.getTime() < PUSH_MAX_AGE_MS).map((c) => c.user_id),
  );
  out.people = fresh.size;
  if (!fresh.size) return out;
  const subs = await prisma.pushSubscription.findMany({ where: { userId: { in: [...fresh] } } });
  for (const s of subs) {
    const r = await sendPush(s.endpoint, cfg, { ...opts, now });
    if (r.ok) {
      out.sent++;
      await prisma.pushSubscription.update({ where: { id: s.id }, data: { failures: 0, lastSentAt: now } });
    } else if (r.gone || s.failures + 1 >= PUSH_MAX_FAILURES) {
      out.removed++;
      await prisma.pushSubscription.deleteMany({ where: { id: s.id } });
    } else {
      out.failed++;
      await prisma.pushSubscription.update({ where: { id: s.id }, data: { failures: { increment: 1 } } });
    }
  }
  return out;
}
