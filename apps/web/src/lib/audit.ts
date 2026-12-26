/**
 * The audit log (SPEC SEC-5): who did what to which record, from where. The table is append-only
 * (migration 0012): rows cannot be changed or deleted.
 *
 * Pass the request and the actor, address and browser are taken from it: the signed-in user (the
 * proxy's x-user-id header), a shortened IP (SEC-7) and the user agent. Without an actor the row
 * is recorded as the system. Values under secret-looking keys never reach the log.
 */

import { ipPrefix as shortenIp } from '@fb/shared/ip';
import { logger } from '@fb/telemetry/log';
import { requestIp } from './client-ip';
import { API_KEY_ID_HEADER, IMPERSONATOR_HEADER, USER_ID_HEADER } from './permissions';
import { prisma } from './prisma';

const log = logger('audit');

export type AuditActorType = 'user' | 'system' | 'api_key' | 'webhook';

export interface AuditEntry {
  /** The user who acted; taken from the request when not given. Empty or "unknown" = none. */
  actorId?: string | null;
  actorType?: AuditActorType;
  action: string;
  objectType: string;
  objectId: string;
  payload?: unknown;
  request?: Request;
  /** An already shortened IP, when there is no request (e.g. a session record) */
  ipPrefix?: string | null;
  userAgent?: string | null;
}

const SECRET_KEY =
  /pass(word)?|secret|token|otp|^code$|api[-_]?key|credential|iban|account(number)?$|details$/i;
const HIDDEN = '[hidden]';

/** Copies the payload with secret-looking values hidden (any depth). */
export function redactPayload(value: unknown, depth = 0): unknown {
  if (depth > 6) return HIDDEN;
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redactPayload(v, depth + 1));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) && v != null && typeof v !== 'boolean' ? HIDDEN : redactPayload(v, depth + 1),
      ]),
    );
  }
  if (typeof value === 'string' && value.length > 2000) return `${value.slice(0, 2000)}…`;
  return value;
}

/** Records one action. Never throws: a failed audit write is logged, the action stands. */
export async function logAuditAction(entry: AuditEntry) {
  const fromHeader = entry.request?.headers.get(USER_ID_HEADER) ?? null;
  // Staff signed in as a partner (ADM-6): the staff member did it, for that partner
  const impersonator = entry.request?.headers.get(IMPERSONATOR_HEADER) ?? null;
  const raw = impersonator ?? (entry.actorId === undefined ? fromHeader : entry.actorId);
  const actorId = raw && raw !== 'unknown' ? raw : null;
  if (impersonator)
    entry = { ...entry, payload: { ...((entry.payload ?? {}) as object), onBehalfOfUserId: fromHeader } };
  // A change made with an API key (API-1) says which one
  const apiKeyId = entry.request?.headers.get(API_KEY_ID_HEADER) ?? null;
  if (apiKeyId) entry = { ...entry, payload: { ...((entry.payload ?? {}) as object), viaKeyId: apiKeyId } };
  const ip = entry.request ? requestIp(entry.request.headers) : null;
  try {
    return await prisma.auditLog.create({
      data: {
        actorId,
        actorType: entry.actorType ?? (apiKeyId ? 'api_key' : actorId ? 'user' : 'system'),
        action: entry.action,
        objectType: entry.objectType,
        objectId: entry.objectId,
        payload: (redactPayload(entry.payload ?? {}) ?? {}) as object,
        ipPrefix: entry.ipPrefix ?? (ip ? shortenIp(ip) : null),
        userAgent:
          (entry.userAgent ?? entry.request?.headers.get('user-agent') ?? null)?.slice(0, 512) ?? null,
      },
    });
  } catch (error) {
    log.error('Failed to log audit action', error);
  }
}

/** Finds the record's ID: ?id=, the route's [id], the body's id, or the response's id. */
async function auditObjectId(request: Request, ctx: unknown, body: unknown, res: Response): Promise<string> {
  const fromQuery = new URL(request.url).searchParams.get('id');
  if (fromQuery) return fromQuery;
  const params = (await (ctx as { params?: Promise<Record<string, string>> } | undefined)?.params) ?? {};
  if (params.id) return params.id;
  const b = body as { id?: unknown } | null;
  if (b && typeof b.id === 'string') return b.id;
  try {
    const j = (await res.clone().json()) as Record<string, unknown> | null;
    if (j && typeof j.id === 'string') return j.id;
    for (const v of Object.values(j ?? {}))
      if (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string')
        return (v as { id: string }).id;
  } catch {
    /* not JSON */
  }
  return '';
}

/**
 * Wraps a route handler so a successful call is written to the audit log with the (redacted)
 * request body: `export const POST = withAudit('coupon.create', 'coupon', post)`.
 */
export function withAudit<C, R extends Request = Request>(
  action: string,
  objectType: string,
  handler: (request: R, ctx: C) => Promise<Response>,
) {
  return async (request: R, ctx: C): Promise<Response> => {
    const body =
      request.method === 'GET'
        ? null
        : await request
            .clone()
            .json()
            .catch(() => null);
    const res = await handler(request, ctx);
    if (res.ok)
      await logAuditAction({
        request,
        action,
        objectType,
        objectId: await auditObjectId(request, ctx, body, res),
        payload: body ?? {},
      });
    return res;
  };
}
