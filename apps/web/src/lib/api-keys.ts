/**
 * API keys (SPEC API-1) for the public API under /api/v1: making them, checking them on every
 * call, and the usage log. Only a SHA-256 of the key is stored (the key is 32 random bytes, so a
 * plain hash is enough); the key itself is shown once.
 *
 * A key acts as the person who made it. On every call we look that person up again: a suspended
 * partner, a staff member who lost a role or turned off two-step sign-in, loses the key's access
 * at the same moment.
 */

import { createHash, randomBytes } from 'node:crypto';
import { hitRateLimit, type PrismaClient, peekRateLimit } from '@fb/db';
import {
  API_KEY_LIMITS,
  API_KEY_PATTERN,
  API_KEY_PREFIX_LENGTH,
  type ApiAudience,
  grantableScopes,
  scopePermissions,
} from '@fb/shared/api-scopes';
import { inAnyCidr, ipPrefix, ipRateKey, parseCidr } from '@fb/shared/ip';
import { memberPermissions, ownerPermissions } from '@fb/shared/permissions';
import { logger } from '@fb/telemetry/log';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { staffPermissions } from './access';
import { staff2faRequired } from './auth';
import { requestIp } from './client-ip';
import { prisma } from './prisma';
import { staffMayUse } from './staff-access';

const log = logger('api');

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export const apiKeyInput = z.object({
  name: z.string().trim().min(1, 'Give the key a name').max(80),
  scopes: z.array(z.string().max(40)).min(1, 'Choose at least one scope').max(20),
  allowedIps: z
    .array(z.string().trim().min(1).max(64))
    .max(API_KEY_LIMITS.allowedIps, `At most ${API_KEY_LIMITS.allowedIps} addresses`)
    .superRefine((list, ctx) => {
      for (const ip of list) {
        const c = parseCidr(ip);
        if (!c) ctx.addIssue({ code: 'custom', message: `Not an IP address or range: ${ip}` });
        else if (c.bits === 0)
          ctx.addIssue({ code: 'custom', message: `${ip} is every address: leave the list empty instead` });
      }
    })
    .default([]),
  rateLimit: z.number().int().min(1).max(API_KEY_LIMITS.staffPerMinute).optional(),
  /** Days until it stops working; null: no end */
  expiresInDays: z.number().int().min(1).max(730).nullable().default(365),
});
export type ApiKeyInput = z.infer<typeof apiKeyInput>;

/** What a person may do now, or null when they may not use the API at all. */
/** `brandId`: a partner's key works for their account in one brand (ROL-4). */
export async function heldPermissions(userId: string, audience: ApiAudience, brandId: string = brandNow()) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: true,
      status: true,
      staffRole: true,
      twoFactorEnabled: true,
      _count: { select: { passkeys: true } },
      affiliates: { where: { brandId, status: 'ACTIVE' }, select: { id: true, referralCode: true } },
      membership: {
        select: {
          permissions: true,
          allCampaigns: true,
          affiliate: { select: { id: true, referralCode: true, brandId: true, status: true } },
        },
      },
    },
  });
  if (u?.status !== 'ACTIVE') return null;
  if (audience === 'STAFF') {
    if (u.role !== 'ADMIN' || !u.staffRole) return null;
    if (staff2faRequired() && !u.twoFactorEnabled && !u._count.passkeys) return null;
    const permissions: Set<string> = await staffPermissions(u.staffRole);
    return permissions.size ? { permissions, staffRole: u.staffRole, partner: null } : null;
  }
  if (u.role !== 'AFFILIATE') return null;
  const own = u.affiliates[0];
  const theirs = u.membership?.affiliate;
  const partner =
    own ??
    (theirs?.brandId === brandId && theirs.status === 'ACTIVE'
      ? { id: theirs.id, referralCode: theirs.referralCode }
      : null);
  if (!partner) return null;
  const permissions: Set<string> = own
    ? ownerPermissions()
    : memberPermissions(u.membership?.permissions ?? [], !!u.membership?.allCampaigns);
  return { permissions, staffRole: null, partner };
}

export async function scopesFor(userId: string, audience: ApiAudience) {
  const held = await heldPermissions(userId, audience);
  return grantableScopes(audience, held?.permissions ?? new Set());
}

const KEY_SELECT = {
  id: true,
  name: true,
  prefix: true,
  audience: true,
  scopes: true,
  allowedIps: true,
  rateLimit: true,
  isActive: true,
  revokedAt: true,
  lastUsedAt: true,
  expiresAt: true,
  createdAt: true,
  userId: true,
  user: { select: { name: true } },
} as const;

export type KeyState = 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'REVOKED';

/** Keys for a screen, newest first, with their calls of the last 30 days. Never the key or its hash. */
export async function listKeys(where: { userId?: string }, now = new Date()) {
  const keys = await prisma.apiKey.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 500,
    select: KEY_SELECT,
  });
  const calls = await prisma.apiUsageLog.groupBy({
    by: ['apiKeyId'],
    where: {
      apiKeyId: { in: keys.map((k) => k.id) },
      createdAt: { gte: new Date(now.getTime() - 30 * 86_400_000) },
    },
    _count: { _all: true },
  });
  return keys.map(({ user, userId, isActive, revokedAt, scopes, ...k }) => ({
    ...k,
    scopes: scopes as string[],
    owner: { id: userId, name: user.name },
    state: (revokedAt
      ? 'REVOKED'
      : k.expiresAt && k.expiresAt <= now
        ? 'EXPIRED'
        : isActive
          ? 'ACTIVE'
          : 'PAUSED') as KeyState,
    calls30d: calls.find((c) => c.apiKeyId === k.id)?._count._all ?? 0,
  }));
}

/** Makes a key for a person, with scopes they hold themselves. The key is in the answer only. */
export async function createKey(
  userId: string,
  audience: ApiAudience,
  input: ApiKeyInput,
  now = new Date(),
): Promise<{ error: string } | { id: string; key: string; name: string; prefix: string }> {
  const allowed = new Set((await scopesFor(userId, audience)).map((s) => s.key));
  const bad = input.scopes.find((s) => !allowed.has(s));
  if (bad) return { error: `You cannot give a key this scope: ${bad}` };
  const inUse = await prisma.apiKey.count({
    where: { userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
  });
  if (inUse >= API_KEY_LIMITS.perUser)
    return { error: `At most ${API_KEY_LIMITS.perUser} keys in use. Revoke one first.` };
  const max = audience === 'STAFF' ? API_KEY_LIMITS.staffPerMinute : API_KEY_LIMITS.partnerPerMinute;
  if (input.rateLimit && input.rateLimit > max) return { error: `At most ${max} calls a minute` };
  const key = `fbk_${randomBytes(32).toString('base64url')}`;
  const row = await prisma.apiKey.create({
    data: {
      name: input.name,
      keyHash: hashKey(key),
      prefix: key.slice(0, API_KEY_PREFIX_LENGTH),
      userId,
      audience,
      scopes: [...new Set(input.scopes)],
      allowedIps: [...new Set(input.allowedIps)],
      rateLimit: input.rateLimit ?? 120,
      expiresAt: input.expiresInDays ? new Date(now.getTime() + input.expiresInDays * 86_400_000) : null,
    },
    select: { id: true, name: true, prefix: true },
  });
  return { ...row, key };
}

export const keyChange = z
  .object({
    name: z.string().trim().min(1, 'Give the key a name').max(80).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.isActive !== undefined, 'Nothing to change');

/** Renames, pauses or resumes a person's own key; false when it is not theirs or was revoked. */
export async function changeKey(id: string, userId: string, data: z.infer<typeof keyChange>) {
  const r = await prisma.apiKey.updateMany({ where: { id, userId, revokedAt: null }, data });
  return r.count > 0;
}

/** Turns a key off for good (`userId` null: whoever's it is). Null when there is none to revoke. */
export async function revokeKey(id: string, userId: string | null) {
  const where = { id, revokedAt: null, ...(userId && { userId }) };
  const k = await prisma.apiKey.findFirst({ where, select: { name: true, prefix: true, userId: true } });
  if (!k) return null;
  const r = await prisma.apiKey.updateMany({ where, data: { isActive: false, revokedAt: new Date() } });
  return r.count ? k : null;
}

// ─── Checking a key on a call ────────────────────────────────────────

export interface ApiCaller {
  keyId: string;
  /** The brand the key belongs to (ROL-4): every call works in it */
  brandId: string;
  keyName: string;
  audience: ApiAudience;
  scopes: string[];
  userId: string;
  staffRole: string | null;
  partner: { id: string; referralCode: string } | null;
  /** What this call may use: the scopes, within what the person may do */
  permissions: Set<string>;
  expiresAt: Date | null;
  limit: { max: number; remaining: number; resetAt: Date };
}

export interface ApiRefusal {
  status: 401 | 403 | 429;
  error: string;
  message: string;
  retryAfter?: number;
  /** The key, when it was a real one: the refusal is in its usage log */
  keyId?: string;
}

/** Wrong keys per address per minute before the address has to wait. */
const FAILED = { max: 30, windowSeconds: 60 };

export async function authenticateKey(
  headers: Headers,
  db: PrismaClient = prisma,
  now = new Date(),
): Promise<{ caller: ApiCaller } | { refusal: ApiRefusal }> {
  const ip = requestIp(headers);
  const ipKey = ipRateKey(ip);
  const peek = await peekRateLimit(db, 'api_key_failed', ipKey, FAILED);
  if (!peek.allowed)
    return {
      refusal: {
        status: 429,
        error: 'rate_limited',
        message: 'Too many calls with a wrong key from this address. Try again in a minute.',
        retryAfter: peek.retryAfter,
      },
    };
  const wrong = async (message: string, keyId?: string) => {
    await hitRateLimit(db, 'api_key_failed', ipKey, FAILED);
    return { refusal: { status: 401 as const, error: 'unauthorized', message, keyId } };
  };
  const token = /^Bearer\s+(\S+)$/i.exec(headers.get('authorization') ?? '')?.[1];
  if (!token) return wrong('Send your API key: Authorization: Bearer fbk_…');
  if (!API_KEY_PATTERN.test(token)) return wrong('This is not an API key');
  const k = await db.apiKey.findUnique({ where: { keyHash: hashKey(token) } });
  if (!k) return wrong('Unknown API key');
  if (k.revokedAt || !k.isActive) return wrong('This API key was turned off', k.id);
  if (k.expiresAt && k.expiresAt <= now) return wrong('This API key has expired', k.id);

  if (k.allowedIps.length) {
    const ranges = k.allowedIps.flatMap((s) => parseCidr(s) ?? []);
    if (!ip || !inAnyCidr(ip, ranges))
      return {
        refusal: {
          status: 403,
          error: 'ip_not_allowed',
          message: 'This API key does not work from this address',
          keyId: k.id,
        },
      };
  } else if (k.audience === 'STAFF' && !(await staffMayUse(headers)))
    // A key with its own list is meant for a server elsewhere; without one it goes where staff may
    return {
      refusal: {
        status: 403,
        error: 'ip_not_allowed',
        message: 'Staff keys only work from approved addresses. Give this key its own address list.',
        keyId: k.id,
      },
    };
  const rule = { max: k.rateLimit, windowSeconds: 60 };
  const limit = await hitRateLimit(db, 'api_key', k.id, rule, now);
  if (!limit.allowed)
    return {
      refusal: {
        status: 429,
        error: 'rate_limited',
        message: `Over ${limit.limit} calls a minute with this key`,
        retryAfter: limit.retryAfter,
        keyId: k.id,
      },
    };
  const held = await heldPermissions(k.userId, k.audience, k.brandId);
  if (!held)
    return {
      refusal: {
        status: 403,
        error: 'forbidden',
        message: 'The account this key belongs to cannot be used now',
        keyId: k.id,
      },
    };
  const scopes = (k.scopes as string[]) ?? [];
  return {
    caller: {
      keyId: k.id,
      brandId: k.brandId,
      keyName: k.name,
      audience: k.audience,
      scopes,
      userId: k.userId,
      staffRole: held.staffRole,
      partner: held.partner,
      permissions: scopePermissions(k.audience, scopes, held.permissions),
      expiresAt: k.expiresAt,
      limit: { max: limit.limit, remaining: limit.remaining, resetAt: limit.resetAt },
    },
  };
}

/** Records one call. Never throws; "last used" is written at most once a minute. */
export async function logApiCall(entry: {
  keyId: string;
  method: string;
  endpoint: string;
  status: number;
  ms: number;
  headers: Headers;
  now?: Date;
}) {
  const now = entry.now ?? new Date();
  const ip = requestIp(entry.headers);
  try {
    await prisma.$transaction([
      prisma.apiUsageLog.create({
        data: {
          apiKeyId: entry.keyId,
          endpoint: entry.endpoint.slice(0, 200),
          method: entry.method,
          statusCode: entry.status,
          responseMs: Math.round(entry.ms),
          ipAddress: ip ? ipPrefix(ip) : null,
          userAgent: entry.headers.get('user-agent')?.slice(0, 200) ?? null,
          createdAt: now,
        },
      }),
      prisma.apiKey.updateMany({
        where: {
          id: entry.keyId,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - 60_000) } }],
        },
        data: { lastUsedAt: now },
      }),
    ]);
  } catch (e) {
    log.error('the call was not logged', e);
  }
}

/** The usage screen: calls per day and per route, errors, and the latest calls. */
export async function usage(where: { userId?: string; keyId?: string }, days: number, now = new Date()) {
  const since = new Date(now);
  since.setUTCHours(0, 0, 0, 0);
  since.setUTCDate(since.getUTCDate() - (days - 1));
  const w = {
    createdAt: { gte: since },
    ...(where.keyId && { apiKeyId: where.keyId }),
    ...(where.userId && { apiKey: { userId: where.userId } }),
  };
  const [total, errors, avg, routes, recent, perDay] = await Promise.all([
    prisma.apiUsageLog.count({ where: w }),
    prisma.apiUsageLog.count({ where: { ...w, statusCode: { gte: 400 } } }),
    prisma.apiUsageLog.aggregate({ where: w, _avg: { responseMs: true } }),
    prisma.apiUsageLog.groupBy({
      by: ['method', 'endpoint'],
      where: w,
      _count: { _all: true },
      _avg: { responseMs: true },
      orderBy: { _count: { endpoint: 'desc' } },
      take: 15,
    }),
    prisma.apiUsageLog.findMany({
      where: w,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
      select: {
        id: true,
        method: true,
        endpoint: true,
        statusCode: true,
        responseMs: true,
        ipAddress: true,
        createdAt: true,
        apiKey: { select: { name: true, prefix: true } },
      },
    }),
    prisma.$queryRaw<{ day: string; calls: number; errors: number }[]>`
      SELECT to_char(l.created_at, 'YYYY-MM-DD') AS day, COUNT(*)::int AS calls,
             (COUNT(*) FILTER (WHERE l.status_code >= 400))::int AS errors
      FROM api_usage_logs l JOIN api_keys k ON k.id = l.api_key_id
      WHERE l.created_at >= ${since}
        AND (${where.keyId ?? null}::text IS NULL OR l.api_key_id = ${where.keyId ?? null})
        AND (${where.userId ?? null}::text IS NULL OR k.user_id = ${where.userId ?? null})
      GROUP BY 1`,
  ]);
  return {
    days,
    total,
    errors,
    averageMs: Math.round(avg._avg.responseMs ?? 0),
    daily: Array.from({ length: days }, (_, i) => {
      const day = new Date(since.getTime() + i * 86_400_000).toISOString().slice(0, 10);
      const d = perDay.find((p) => p.day === day);
      return { day, calls: d?.calls ?? 0, errors: d?.errors ?? 0 };
    }),
    routes: routes.map((r) => ({
      method: r.method,
      endpoint: r.endpoint,
      calls: r._count._all,
      averageMs: Math.round(r._avg.responseMs ?? 0),
    })),
    recent: recent.map(({ apiKey, ...r }) => ({ ...r, key: apiKey })),
  };
}
