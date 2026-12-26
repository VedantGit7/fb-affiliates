/**
 * The public API answers from the same route handlers the screens use (API-1), so permissions, data
 * scope, hidden columns, agreements and the audit log are the same rules, kept in one place. A call
 * is passed on as a request carrying the identity headers the proxy would set for that person, with
 * the permissions cut down to the key's scopes.
 */
import { logger } from '@fb/telemetry/log';
import { NextRequest } from 'next/server';
import type { ApiCaller } from '@/lib/api-keys';
import { BRAND_HEADER } from '@/lib/current-brand';
import {
  API_KEY_ID_HEADER,
  API_PERMISSIONS_HEADER,
  PERMISSIONS_HEADER,
  STAFF_ROLE_HEADER,
  USER_ID_HEADER,
  USER_ROLE_HEADER,
} from '@/lib/permissions';

const log = logger('api');

/** An answer that is not a success, with the API's own error code. */
export class ApiError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 500,
    readonly code: string,
    message: string,
    /** More of the answer, as a refused lead's reason and ID */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const CODES: Record<number, string> = {
  400: 'invalid_request',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
};

type Query = Record<string, string | number | undefined>;

interface Call {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  query?: Query;
  body?: unknown;
  params?: Record<string, string>;
  /** Portal permissions the handler asks for that the route's own scope stands for */
  also?: string[];
}

// The handlers differ in what they accept as context; `params` is all any of them reads
// biome-ignore lint/suspicious/noExplicitAny: see above
type Handler = (request: NextRequest, context: any) => Promise<Response> | Response;

/** The caller's own headers that matter to a handler: for the audit log's address and browser. */
const PASSED_ON = /^(x-forwarded-for|user-agent)$/;

export async function forward(
  original: Request,
  caller: ApiCaller,
  handler: Handler,
  path: string,
  call: Call = {},
  // biome-ignore lint/suspicious/noExplicitAny: the handlers' answers are untyped; each is mapped to a schema
): Promise<any> {
  const url = new URL(path, 'http://internal.invalid');
  for (const [k, v] of Object.entries(call.query ?? {}))
    if (v !== undefined) url.searchParams.set(k, String(v));
  const trusted = (process.env.TRUSTED_IP_HEADERS ?? '').toLowerCase().split(',');
  const headers = new Headers();
  original.headers.forEach((v, k) => {
    if (PASSED_ON.test(k) || trusted.some((t) => t.trim() === k)) headers.set(k, v);
  });
  const permissions = [...caller.permissions].join(',');
  headers.set(USER_ID_HEADER, caller.userId);
  headers.set(BRAND_HEADER, caller.brandId);
  headers.set(API_KEY_ID_HEADER, caller.keyId);
  if (caller.audience === 'STAFF') {
    headers.set(USER_ROLE_HEADER, 'ADMIN');
    headers.set(STAFF_ROLE_HEADER, caller.staffRole as string);
    headers.set(PERMISSIONS_HEADER, permissions);
  } else {
    headers.set(USER_ROLE_HEADER, 'AFFILIATE');
    // requireAffiliate allows these only where the person holds them too
    headers.set(API_PERMISSIONS_HEADER, [permissions, ...(call.also ?? [])].join(','));
  }
  const method = call.method ?? 'GET';
  if (method !== 'GET') headers.set('content-type', 'application/json');
  const res = await handler(
    new NextRequest(url, {
      method,
      headers,
      ...(method !== 'GET' && { body: JSON.stringify(call.body ?? {}) }),
    }),
    { params: Promise.resolve(call.params ?? {}) },
  );
  const body = await res.json().catch(() => null);
  if (res.ok) return body;
  if (res.status >= 500 || res.status === 401) {
    log.error(`${method} ${path} answered ${res.status}`);
    throw new ApiError(500, 'server_error', 'Something went wrong on our side. Try again later.');
  }
  // Refused, with why (a lead's reason, field and ID): passed on as it is
  if (res.status === 422) {
    const { error, ...extra } = (body ?? {}) as Record<string, unknown>;
    throw new ApiError(422, 'refused', typeof error === 'string' ? error : 'Refused', extra);
  }
  const code = body?.code === 'AGREEMENT_REQUIRED' ? 'agreement_required' : CODES[res.status];
  throw new ApiError(
    res.status === 403 || res.status === 404 || res.status === 409 ? res.status : 400,
    code ?? 'invalid_request',
    typeof body?.error === 'string' ? body.error : 'The request is not valid',
  );
}
