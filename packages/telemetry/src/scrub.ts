/**
 * Takes personal data and secrets out of what is logged or traced (SPEC BEY-22: "structured logs
 * without personal data"). Two nets: fields with a telling name are replaced whole, and every
 * text is searched for email addresses, IP addresses, web address parameters and long secrets.
 */

const PERSONAL_KEY =
  /(e-?mail|phone|first_?name|last_?name|full_?name|^name$|address|post_?code|^zip$|birth|password|passwd|token|secret|api_?key|authorization|cookie|iban|card|^ip$|ip_?addr|client_?ip|user_?agent|device_?id|fingerprint|^to$)/i;

const EMAIL = /[^\s@"'<>(),;:=/[\]]+@[^\s@"'<>(),;:=/[\]]+\.[a-z]{2,}/gi;
const URL_LOGIN = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi;
const QUERY = /(\bhttps?:\/\/[^\s?"'<>]*|(?<=[\s"'(])\/[^\s?"'<>]*)\?[^\s"'<>)]+/gi;
const BEARER = /\b(bearer|basic)\s+[a-z0-9._~+/=-]{8,}/gi;
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;
const IPV6 =
  /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:)+(?::[0-9a-f]{1,4})+|(?:[0-9a-f]{1,4}:){2,}:)(?![\w:])/gi;
const LONG_SECRET = /(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{40,}(?![\w-])/gi;
/** Addresses of this machine say nothing about a person */
const LOCAL = new Set(['127.0.0.1', '0.0.0.0']);

export function scrubText(text: string): string {
  return text
    .replace(URL_LOGIN, '$1')
    .replace(EMAIL, '[email]')
    .replace(QUERY, '$1?[removed]')
    .replace(BEARER, '$1 [secret]')
    .replace(IPV4, (ip) => (LOCAL.has(ip) ? ip : '[ip]'))
    .replace(IPV6, '[ip]')
    .replace(LONG_SECRET, '[secret]');
}

const MAX_TEXT = 4000;

/** An error as a log field. Prisma's messages repeat the call with its data: only the last line stays. */
export function scrubError(e: Error): Record<string, unknown> {
  const prisma = e.name.startsWith('Prisma');
  const message = prisma ? (e.message.trim().split('\n').at(-1) ?? '').trim() : e.message;
  const code = (e as { code?: unknown }).code;
  // The stack starts with the message, which may be long or private: keep only the places
  const places = (e.stack ?? '')
    .split('\n')
    .filter((l) => /^\s+at /.test(l))
    .slice(0, 12)
    .map((l) => l.trim());
  return {
    type: e.name,
    message: scrubText(message).slice(0, MAX_TEXT),
    ...(typeof code === 'string' && { code }),
    ...(places.length && { stack: places.join('\n') }),
    ...(e.cause instanceof Error && { cause: scrubError(e.cause) }),
  };
}

export function scrub(value: unknown, depth = 0): unknown {
  if (value instanceof Error) return scrubError(value);
  if (typeof value === 'string') return scrubText(value).slice(0, MAX_TEXT);
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (!value || typeof value !== 'object') return value;
  if (depth > 6) return '[deep]';
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => scrub(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      PERSONAL_KEY.test(k) && v != null && typeof v !== 'boolean' && typeof v !== 'object'
        ? '[removed]'
        : scrub(v, depth + 1),
    ]),
  );
}
