/**
 * The HTTP calls of every platform client: a time limit, retries with back-off on 429, 5xx and
 * network errors, and the platform's own error otherwise.
 */

/** Tuning, from the connector's `settings.client` (tests shorten the waits). */
export interface HttpSettings {
  retryBaseMs?: number;
  maxAttempts?: number;
  timeoutMs?: number;
  pageSize?: number;
}

export function httpSettings(settings: unknown, defaults: { pageSize: number }): Required<HttpSettings> {
  const s = ((settings ?? {}) as { client?: HttpSettings }).client ?? {};
  return {
    retryBaseMs: s.retryBaseMs ?? 500,
    maxAttempts: s.maxAttempts ?? 5,
    timeoutMs: s.timeoutMs ?? 15_000,
    pageSize: s.pageSize ?? defaults.pageSize,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function backoff(attempt: number, baseMs: number): number {
  return Math.min(baseMs * 2 ** (attempt - 1), 8_000) * (0.75 + Math.random() * 0.5);
}

/** One JSON request. Only send requests that are safe to send twice: they are retried. */
export async function requestJson<T>(
  url: URL,
  init: { method: string; headers: Record<string, string>; body?: unknown },
  opt: Required<HttpSettings> & {
    fetch: typeof fetch;
    error: (message: string, status?: number) => Error;
  },
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= opt.maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await opt.fetch(url, {
        method: init.method,
        headers: {
          Accept: 'application/json',
          ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
          ...init.headers,
        },
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(opt.timeoutMs),
      });
    } catch (err) {
      lastError = err; // network error or timeout: retry
      if (attempt < opt.maxAttempts) await sleep(backoff(attempt, opt.retryBaseMs));
      continue;
    }
    if (res.ok) return (await res.json()) as T;
    const text = (await res.text().catch(() => '')).slice(0, 300);
    if (res.status === 429 || res.status >= 500) {
      lastError = opt.error(`${res.status} from ${url.pathname}: ${text}`, res.status);
      const retryAfter = Number(res.headers.get('retry-after'));
      if (attempt < opt.maxAttempts)
        await sleep(
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 30_000)
            : backoff(attempt, opt.retryBaseMs),
        );
      continue;
    }
    throw opt.error(`${res.status} from ${url.pathname}: ${text}`, res.status);
  }
  throw lastError instanceof Error ? lastError : opt.error(`Request to ${url.pathname} failed`);
}
