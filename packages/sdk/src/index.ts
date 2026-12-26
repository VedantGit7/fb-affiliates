/**
 * Client for the Funded Beyond Partners API (BEY-17). One function per call, typed from the API's
 * own OpenAPI document; no dependencies. For servers and scripts: a key must never reach a browser.
 */
import { OPERATIONS, type Operations } from './generated/api.ts';

export type * from './generated/api.ts';

export type CallName = keyof Operations;
type Input<K extends CallName> = Omit<Operations[K], 'response'>;
type Output<K extends CallName> = Operations[K]['response'];
/** Left out when nothing is required */
type Args<K extends CallName> =
  Record<never, never> extends Input<K>
    ? [input?: Input<K>, options?: CallOptions]
    : [input: Input<K>, options?: CallOptions];
type ListCall = {
  [K in CallName]: Output<K> extends { data: unknown[] } ? K : never;
}[CallName];
type Row<K extends ListCall> = Output<K> extends { data: (infer R)[] } ? R : never;

export interface CallOptions {
  signal?: AbortSignal;
}
export interface ClientOptions {
  /** The address of the portal, e.g. https://partners.example.com */
  baseUrl: string;
  /** An API key, fbk_… Keep it in the environment, never in code. */
  apiKey: string;
  /** Milliseconds before a call is given up (30,000 when left out) */
  timeoutMs?: number;
  /** How often a read is tried again after 429, 502, 503, 504 or a lost connection (2 when left out) */
  retries?: number;
  fetch?: typeof globalThis.fetch;
}
export type Client = {
  [K in CallName]: (...args: Args<K>) => Promise<Output<K>>;
} & {
  /** Every row of a list, page after page: `for await (const p of fb.all('listPartners')) …` */
  all<K extends ListCall>(name: K, ...args: Args<K>): AsyncGenerator<Row<K>, void, void>;
};

/** An answer that is not a success. `code` is for programs (insufficient_scope), `message` for people. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Seconds to wait, for rate_limited */
  readonly retryAfter: number | null;
  constructor(status: number, code: string, message: string, retryAfter: number | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const AGAIN = new Set([429, 502, 503, 504]);
/** Longer waits are the program's decision: it gets the error */
const LONGEST_WAIT_S = 60;

function apiRoot(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL.test(url.hostname)))
    throw new Error('baseUrl must start with https:// (http:// only for this computer)');
  return `${url.origin}/api/v1`;
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });

export function createClient(options: ClientOptions): Client {
  const root = apiRoot(options.baseUrl);
  if (!/^fbk_\S+$/.test(options.apiKey ?? '')) throw new Error('apiKey must be an API key, fbk_…');
  const send = options.fetch ?? globalThis.fetch;
  const retries = options.retries ?? 2;

  async function call(name: CallName, input: AnyInput = {}, { signal }: CallOptions = {}): Promise<unknown> {
    const { method, path } = OPERATIONS[name];
    const url = new URL(
      root +
        path.replace(/\{(\w+)\}/g, (_, p: string) => {
          const value = input.params?.[p];
          if (value === undefined || value === '') throw new Error(`${name} needs params.${p}`);
          return encodeURIComponent(String(value));
        }),
    );
    for (const [k, v] of Object.entries(input.query ?? {}))
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));

    for (let attempt = 0; ; attempt++) {
      // Only reads are repeated: a change may have gone through before the connection was lost
      const last = method !== 'GET' || attempt >= retries;
      const pause = 500 * 2 ** attempt;
      const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
      let res: Response;
      try {
        res = await send(url, {
          method,
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            accept: 'application/json',
            ...(input.body !== undefined && { 'content-type': 'application/json' }),
          },
          ...(input.body !== undefined && { body: JSON.stringify(input.body) }),
          // The key goes to this address only
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (e) {
        if (last || signal?.aborted) throw e;
        await wait(pause, signal);
        continue;
      }
      if (res.ok) return res.json();
      const after = Number(res.headers.get('retry-after')) || null;
      if (!last && AGAIN.has(res.status) && (after ?? 0) <= LONGEST_WAIT_S) {
        await res.body?.cancel();
        await wait(after ? after * 1000 : pause, signal);
        continue;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(
        res.status,
        body.error ?? 'http_error',
        body.message ?? `The API answered ${res.status}`,
        after,
      );
    }
  }

  async function* all(name: CallName, input: AnyInput = {}, opts?: CallOptions) {
    const query = { ...input.query };
    for (;;) {
      const page = (await call(name, { ...input, query }, opts)) as Page;
      yield* page.data;
      if (page.next_cursor) query.cursor = page.next_cursor;
      else if (page.page && page.page_size && page.total && page.page * page.page_size < page.total)
        query.page = page.page + 1;
      else return;
    }
  }

  const calls = Object.fromEntries(
    (Object.keys(OPERATIONS) as CallName[]).map((name) => [
      name,
      (input?: AnyInput, opts?: CallOptions) => call(name, input, opts),
    ]),
  );
  return { ...calls, all } as unknown as Client;
}

interface AnyInput {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
}
interface Page {
  data: unknown[];
  next_cursor?: string | null;
  page?: number;
  page_size?: number;
  total?: number;
}
