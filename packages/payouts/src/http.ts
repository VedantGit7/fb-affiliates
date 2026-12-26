/** JSON over HTTP for the providers, with errors they can act on. */
import { type PayoutProviderDefinition, type ProviderContext, ProviderError } from './types';

export function baseUrl(
  def: Pick<PayoutProviderDefinition, 'label' | 'baseUrls'>,
  ctx: ProviderContext,
): string {
  const url = ctx.baseUrl?.trim() || (ctx.environment === 'SIMULATOR' ? '' : def.baseUrls[ctx.environment]);
  if (!url) throw new ProviderError(`${def.label}: the simulator needs its address`, false);
  return url.replace(/\/+$/, '');
}

export function need(ctx: ProviderContext, label: string, ...keys: string[]): string[] {
  const missing = keys.filter((k) => !ctx.credentials[k]?.trim());
  if (missing.length) throw new ProviderError(`${label}: missing ${missing.join(', ')}`, false);
  return keys.map((k) => (ctx.credentials[k] as string).trim());
}

/** The error text a provider sent, in one line. */
function message(body: unknown): string | null {
  if (!body || typeof body !== 'object') return typeof body === 'string' && body ? body.slice(0, 300) : null;
  const b = body as Record<string, unknown>;
  const errors = b.errors;
  const first = Array.isArray(errors) ? (errors[0] as Record<string, unknown> | undefined) : null;
  for (const v of [b.message, b.error_description, first?.message, b.error, b.name])
    if (typeof v === 'string' && v) return v.slice(0, 300);
  return null;
}

export async function call<T>(
  ctx: ProviderContext,
  label: string,
  method: string,
  url: string,
  opts: { headers?: Record<string, string>; json?: unknown; form?: Record<string, string> } = {},
): Promise<T> {
  const f = ctx.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(url, {
      method,
      headers: {
        accept: 'application/json',
        ...(opts.json !== undefined && { 'content-type': 'application/json' }),
        ...(opts.form && { 'content-type': 'application/x-www-form-urlencoded' }),
        ...opts.headers,
      },
      body:
        opts.json !== undefined
          ? JSON.stringify(opts.json)
          : opts.form
            ? new URLSearchParams(opts.form).toString()
            : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new ProviderError(`${label} did not answer: ${e instanceof Error ? e.message : e}`, true);
  }
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    throw new ProviderError(
      `${label} said ${res.status}: ${message(body) ?? res.statusText}`,
      retryable,
      res.status,
    );
  }
  return body as T;
}
