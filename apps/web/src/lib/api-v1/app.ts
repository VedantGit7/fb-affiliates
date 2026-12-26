/**
 * The public API (API-1) under /api/v1: checks the key, its scope, its address and its rate, checks
 * the request against the contract (@fb/api-contract), answers through the app's own handlers
 * (./forward) and writes the usage log. It never reads the session cookie, and sends no CORS
 * headers: keys belong on servers, not in web pages.
 */

import { API_BASE, openApiDocument, type RouteKey, type Routes, routes } from '@fb/api-contract';
import { logger } from '@fb/telemetry/log';
import type { z } from '@hono/zod-openapi';
import { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { type ApiCaller, authenticateKey, logApiCall } from '@/lib/api-keys';
import { ApiError } from './forward';
import { handlers } from './handlers';

const log = logger('api');

type Env = { Variables: { caller: ApiCaller } };

type Parsed<K extends RouteKey, F extends string> =
  Routes[K] extends Record<F, infer S extends z.ZodType> ? z.output<S> : undefined;

/** What a handler gets, and the answer it must give, from the route's definition. */
export interface Input<K extends RouteKey> {
  request: Request;
  caller: ApiCaller;
  params: Parsed<K, 'params'>;
  query: Parsed<K, 'query'>;
  body: Parsed<K, 'body'>;
}
export type Handlers = {
  [K in RouteKey]: (input: Input<K>) => Promise<z.input<Routes[K]['response']>>;
};

const refuse = (c: Context, status: number, error: string, message: string) =>
  c.json({ error, message }, status as 400);

function build() {
  const app = new OpenAPIHono<Env>({
    defaultHook: (result, c) => {
      if (result.success) return;
      const i = result.error.issues[0];
      const at = i?.path.length ? `${i.path.join('.')}: ` : '';
      return refuse(c, 400, 'invalid_request', `${at}${i?.message ?? 'The request is not valid'}`);
    },
  });

  app.use('*', async (c, next) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  });
  app.use(
    '*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => refuse(c, 400, 'invalid_request', 'The body is over 64 KB'),
    }),
  );

  const document = openApiDocument();
  app.get(`${API_BASE}/openapi.json`, (c) => c.json(document));

  for (const key of Object.keys(routes) as RouteKey[]) {
    const { route, access, method, path } = routes[key];
    // Runs before the request is read, so a wrong key learns nothing about what a valid request is
    app.use(route.getRoutingPath(), async (c, next) => {
      // HEAD is answered as GET, so it needs the key as well
      const asked = c.req.method === 'HEAD' ? 'get' : c.req.method.toLowerCase();
      if (asked !== method) return next();
      const started = performance.now();
      const auth = await authenticateKey(c.req.raw.headers);
      const log = (keyId: string, status: number) =>
        logApiCall({
          keyId,
          method: c.req.method,
          endpoint: `/v1${path}`,
          status,
          ms: performance.now() - started,
          headers: c.req.raw.headers,
        });
      if ('refusal' in auth) {
        const r = auth.refusal;
        if (r.retryAfter) c.header('Retry-After', String(r.retryAfter));
        if (r.status === 401) c.header('WWW-Authenticate', 'Bearer');
        if (r.keyId) await log(r.keyId, r.status);
        return refuse(c, r.status, r.error, r.message);
      }
      const { caller } = auth;
      c.set('caller', caller);
      c.header('X-RateLimit-Limit', String(caller.limit.max));
      c.header('X-RateLimit-Remaining', String(caller.limit.remaining));
      c.header(
        'X-RateLimit-Reset',
        String(Math.max(0, Math.ceil((caller.limit.resetAt.getTime() - Date.now()) / 1000))),
      );
      let refused: Response | null = null;
      if (access.audience !== 'ANY') {
        if (caller.audience !== access.audience)
          refused = refuse(
            c,
            403,
            'forbidden',
            access.audience === 'STAFF'
              ? 'This is for staff keys. Partner keys use /api/v1/partner'
              : 'This is for partner keys. Staff keys use /api/v1/admin',
          );
        else if (!caller.scopes.includes(access.scope))
          refused = refuse(c, 403, 'insufficient_scope', `This key does not have the scope ${access.scope}`);
      }
      if (!refused) await next();
      await log(caller.keyId, refused ? refused.status : c.res.status);
      return refused ?? undefined;
    });

    // biome-ignore lint/suspicious/noExplicitAny: the loop loses each route's own types; `Handlers` holds them
    app.openapi(route as any, async (c: any) => {
      const d = routes[key] as { params?: unknown; query?: unknown; body?: unknown };
      const caller = c.get('caller');
      if (!caller) return refuse(c, 401, 'unauthorized', 'Send your API key');
      // biome-ignore lint/suspicious/noExplicitAny: as above
      const run = handlers[key] as (input: any) => Promise<unknown>;
      const out = await run({
        request: c.req.raw,
        caller,
        params: d.params ? c.req.valid('param') : undefined,
        query: d.query ? c.req.valid('query') : undefined,
        body: d.body ? c.req.valid('json') : undefined,
      });
      // The answer is exactly what the document says: fields it does not name never leave
      const checked = routes[key].response.safeParse(out);
      if (!checked.success) {
        log.error(`${key} does not match its schema`, checked.error.issues.slice(0, 5));
        return refuse(c, 500, 'server_error', 'Something went wrong on our side. Try again later.');
      }
      const status = 'status' in routes[key] ? (routes[key] as { status: number }).status : 200;
      return c.json(checked.data, status);
    });
  }

  app.notFound((c) =>
    refuse(c, 404, 'not_found', `There is no ${c.req.method} ${c.req.path}. See ${API_BASE}/openapi.json`),
  );
  app.onError((e, c) => {
    if (e instanceof ApiError)
      return Object.keys(e.extra).length
        ? c.json({ error: e.code, message: e.message, ...e.extra }, e.status as 400)
        : refuse(c, e.status, e.code, e.message);
    // Hono's own: a body that is not JSON
    if ('status' in e && e.status === 400)
      return refuse(c, 400, 'invalid_request', 'The body is not valid JSON');
    log.error('failed', e);
    return refuse(c, 500, 'server_error', 'Something went wrong on our side. Try again later.');
  });
  return app;
}

let app: ReturnType<typeof build> | null = null;

/** Answers one request. The app is built on first use, not at build time. */
export function handleApi(request: Request): Response | Promise<Response> {
  app ??= build();
  return app.fetch(request);
}
