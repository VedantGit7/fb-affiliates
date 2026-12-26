/**
 * The two signatures of refer a friend (SPEC RAF-2, BEY-15). Server-side only.
 *
 * 1. The friend parameter (`fbp_friend`), made by the tracker when a trader's link is opened:
 *      <code>.<time opened, base 36>.<signature>
 *    It travels from the website through the registration and comes back with the sign-up. Nobody
 *    can make one up, move it to another trader or make it newer without the key, which never
 *    leaves our servers.
 *
 * 2. The widget token, made by Funded Beyond's website for the trader who is signed in there. It is
 *    an ordinary JSON Web Token (HS256), so any language has a library for it:
 *      { "sub": "<trader ID on the platform>", "exp": <unix seconds, at most an hour ahead> }
 *    `platform` can name another platform than the one in the settings; `lang` the language.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const FRIEND_PARAM = 'fbp_friend';
export const FRIEND_COOKIE = 'fbp_friend';
/** A widget token may be valid for an hour at most (and a minute of clock difference) */
export const WIDGET_TOKEN_MAX_SECONDS = 3600;
const CLOCK_SECONDS = 60;

export const friendKeyContext = (brandId: string, key: 'link' | 'widget') => `friends:${key}:${brandId}`;

const SHAPE = /^([A-Za-z0-9][A-Za-z0-9_-]{3,23})\.([0-9a-z]{6,9})\.([A-Za-z0-9_-]{22})$/;
export const isFriendToken = (v: string) => SHAPE.test(v);

/** 128 bits are plenty for a value that is checked by us only, and keep the link short */
const linkSignature = (code: string, time: string, key: string) =>
  createHmac('sha256', key).update(`friend-link:${code}.${time}`).digest('base64url').slice(0, 22);

export function signFriendLink(code: string, openedAt: Date, key: string): string {
  const time = Math.floor(openedAt.getTime() / 1000).toString(36);
  return `${code}.${time}.${linkSignature(code, time, key)}`;
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The code and when the link was opened; `valid` false when we did not sign it. */
export function readFriendLink(
  token: string,
  key: string,
): { code: string; openedAt: Date; valid: boolean } | null {
  const m = SHAPE.exec(token);
  if (!m) return null;
  const [, code, time, signature] = m as unknown as [string, string, string, string];
  return {
    code,
    openedAt: new Date(Number.parseInt(time, 36) * 1000),
    valid: same(signature, linkSignature(code, time, key)),
  };
}

// ─── The widget token (JWT, HS256) ───────────────────────────────────

export interface WidgetClaims {
  /** The trader's ID on the platform */
  sub: string;
  /** Unix seconds */
  exp: number;
  platform?: string;
  lang?: string;
}

const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwtSignature = (body: string, key: string) =>
  createHmac('sha256', key).update(body).digest('base64url');

/** As the website would; used by the tests and the example on the settings page. */
export function signWidgetToken(claims: WidgetClaims, key: string): string {
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${body}.${jwtSignature(body, key)}`;
}

export type WidgetCheck =
  | { ok: true; claims: WidgetClaims }
  | { ok: false; expired: boolean; reason: string };

/** Checks a widget token against the current key and, for a while after a change, the one before. */
export function verifyWidgetToken(token: string, keys: readonly string[], now = new Date()): WidgetCheck {
  const no = (reason: string, expired = false): WidgetCheck => ({ ok: false, expired, reason });
  const parts = token.split('.');
  if (parts.length !== 3 || token.length > 2048) return no('not a token');
  const [head, body, signature] = parts as [string, string, string];
  let header: { alg?: unknown };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return no('not a token');
  }
  // Only this one: a token must not choose how it is checked ("none", or another kind of key)
  if (header?.alg !== 'HS256') return no('sign the token with HS256');
  if (!keys.some((k) => same(signature, jwtSignature(`${head}.${body}`, k)))) return no('wrong signature');
  const seconds = Math.floor(now.getTime() / 1000);
  const { sub, exp, platform, lang } = claims ?? {};
  if (typeof sub !== 'string' || !sub.trim() || sub.length > 128)
    return no('sub (the trader’s ID) is missing');
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return no('exp (until when) is missing');
  if (exp > seconds + WIDGET_TOKEN_MAX_SECONDS + CLOCK_SECONDS) return no('exp is more than an hour ahead');
  if (exp <= seconds) return no('the token has expired', true);
  return {
    ok: true,
    claims: {
      sub,
      exp,
      ...(typeof platform === 'string' && { platform }),
      ...(typeof lang === 'string' && { lang }),
    },
  };
}
