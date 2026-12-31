/**
 * One rate limiter for the app, the API and the tracker (SPEC SEC-6), kept in Postgres so every
 * instance shares it: a counter per key and fixed window in rate_limit_entries, raised with a
 * single atomic upsert (no read-then-write race).
 *
 * Keys must not be raw IP addresses (SEC-7): hash them first (`ipRateKey` in @fb/shared/ip).
 * Old windows are removed by `pruneRateLimits` (the connector worker, every tick).
 */

import { randomUUID } from 'node:crypto';
import { logger } from '@fb/telemetry/log';
import type { Prisma, PrismaClient } from './generated/prisma/client';

const log = logger('rate-limit');

type Db = PrismaClient | Prisma.TransactionClient;

export interface RateLimitRule {
  /** Requests allowed per window */
  max: number;
  /** Window length in seconds */
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  /** Requests left in this window */
  remaining: number;
  /** Seconds until the window ends (when not allowed: until a request is allowed again) */
  retryAfter: number;
  resetAt: Date;
}

/**
 * Counts one request for `bucket` (e.g. "register") and `key` (e.g. a hashed IP) and says whether
 * it is within the rule. Fails open on a database error: a broken limiter must not take sign-in
 * or tracking down (the error is logged).
 */
export async function hitRateLimit(
  db: Db,
  bucket: string,
  key: string,
  rule: RateLimitRule,
  now = new Date(),
): Promise<RateLimitResult> {
  const windowMs = rule.windowSeconds * 1000;
  const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const resetAt = new Date(start.getTime() + windowMs);
  const retryAfter = Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000));
  try {
    const [row] = await db.$queryRaw<{ n: number }[]>`
      INSERT INTO rate_limit_entries (id, identifier, endpoint, window_start, request_count, created_at)
      VALUES (${randomUUID()}, ${key.slice(0, 200)}, ${bucket.slice(0, 100)}, ${start}, 1, ${now})
      ON CONFLICT (identifier, endpoint, window_start)
      DO UPDATE SET request_count = rate_limit_entries.request_count + 1
      RETURNING request_count AS n`;
    const n = Number(row?.n ?? 1);
    return {
      allowed: n <= rule.max,
      limit: rule.max,
      remaining: Math.max(0, rule.max - n),
      retryAfter,
      resetAt,
    };
  } catch (e) {
    log.error(`${bucket}: could not count, letting the request through`, e);
    return { allowed: true, limit: rule.max, remaining: rule.max, retryAfter, resetAt };
  }
}

/**
 * Removes sign-in record lines (6.71) older than their brand's signInKeepDays; lines tied to no
 * account keep the longest any brand keeps.
 */
export async function pruneSignInEvents(db: Db, now = new Date()): Promise<number> {
  return db.$executeRaw`
    DELETE FROM sign_in_events e
     WHERE e.created_at < ${now}::timestamp - make_interval(days => COALESCE(
       (SELECT b.sign_in_keep_days FROM users u JOIN brands b ON b.id = u.brand_id WHERE u.id = e.user_id),
       (SELECT MAX(sign_in_keep_days) FROM brands),
       90))`;
}

/** Removes windows that ended more than `keepSeconds` ago (default a day). */
export async function pruneRateLimits(db: Db, now = new Date(), keepSeconds = 86_400): Promise<number> {
  return db.rateLimitEntry
    .deleteMany({
      where: { windowStart: { lt: new Date(now.getTime() - keepSeconds * 1000) } },
    })
    .then((r) => r.count);
}

/**
 * Whether `key` is still within the rule in the current window, without counting a request. Used
 * to turn away callers that already failed too often (counted with hitRateLimit on failure).
 */
export async function peekRateLimit(
  db: Db,
  bucket: string,
  key: string,
  rule: RateLimitRule,
  now = new Date(),
): Promise<Pick<RateLimitResult, 'allowed' | 'retryAfter'>> {
  const windowMs = rule.windowSeconds * 1000;
  const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const retryAfter = Math.max(1, Math.ceil((start.getTime() + windowMs - now.getTime()) / 1000));
  try {
    const [row] = await db.$queryRaw<{ n: number }[]>`
      SELECT request_count AS n FROM rate_limit_entries
      WHERE identifier = ${key.slice(0, 200)} AND endpoint = ${bucket.slice(0, 100)} AND window_start = ${start}`;
    return { allowed: Number(row?.n ?? 0) < rule.max, retryAfter };
  } catch {
    return { allowed: true, retryAfter };
  }
}
