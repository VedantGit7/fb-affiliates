import { type IdentityContext, IdentityError, type IdentityProviderDefinition } from './types';

/** The provider's address for this account. */
export function baseUrl(def: IdentityProviderDefinition, ctx: IdentityContext): string {
  if (ctx.environment === 'SIMULATOR') {
    if (!ctx.baseUrl) throw new IdentityError('The simulator needs an address', false);
    return ctx.baseUrl.replace(/\/$/, '');
  }
  return (ctx.baseUrl || def.baseUrls[ctx.environment]).replace(/\/$/, '');
}

/** The credentials named, or an error listing those missing. */
export function need(ctx: IdentityContext, label: string, ...keys: string[]): Record<string, string> {
  const missing = keys.filter((k) => !ctx.credentials[k]);
  if (missing.length) throw new IdentityError(`${label}: fill in ${missing.join(', ')}`, false);
  return Object.fromEntries(keys.map((k) => [k, ctx.credentials[k] as string]));
}

/** A JSON request with a timeout. 429, 5xx and network failures can be tried again. */
export async function call(
  ctx: IdentityContext,
  url: string,
  init: RequestInit & { allow404?: boolean },
): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await (ctx.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new IdentityError(`Could not reach the provider: ${(e as Error).message}`, true);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text.slice(0, 300);
  }
  if (res.status === 404 && init.allow404) return { status: 404, body };
  if (!res.ok) {
    const o = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const why =
      typeof o.description === 'string' ? o.description : typeof o.message === 'string' ? o.message : '';
    throw new IdentityError(
      `The provider answered ${res.status}${why ? `: ${why.slice(0, 200)}` : ''}`,
      res.status === 429 || res.status >= 500,
      res.status,
    );
  }
  return { status: res.status, body };
}
