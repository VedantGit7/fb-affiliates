/** Reading the click ID or partner code back out of a platform's records. */
import type { Attribution } from './types';

/** Our click IDs are cuids: "c" + 24 lower-case letters/digits. */
export const isClickId = (v: string) => /^c[a-z0-9]{24}$/.test(v);
const isCode = (v: string) => /^[A-Za-z0-9_-]{1,64}$/.test(v);

// utm_content: where the Match-Trader default hand-off puts the click. Only a value shaped like
// one of our click IDs is accepted, so ordinary UTM values are never mistaken for a click.
const CLICK_KEYS = ['fbp_cid', 'click_id', 'clickid', 'cid', 'utm_content'];
const REF_KEYS = ['fbp_ref', 'referral_code', 'ref'];
/** The parameter refer a friend travels in (RAF-2) */
export const FRIEND_KEY = 'fbp_friend';
// <code>.<time>.<signature>; whether it is ours is checked by the pipeline (@fb/shared/friend-tokens)
const isFriendValue = (v: string) => /^[A-Za-z0-9_-]{4,24}\.[0-9a-z]{6,9}\.[A-Za-z0-9_-]{22}$/.test(v);

/** A value at a dot path, e.g. get(x, "leadDetails.source"). */
export function getPath(obj: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
      obj,
    );
}

/**
 * Understands the forms a platform may keep: a bare click ID ("c..."), a query string or URL
 * ("fbp_cid=...&fbp_ref=..."), or "key:value" / "key=value" pairs separated by ; , | or spaces.
 */
export function parseAttributionValue(value: unknown): Attribution {
  if (typeof value !== 'string' || !value.trim()) return {};
  const v = value.trim().slice(0, 2048);
  if (isClickId(v)) return { clickId: v };

  const pairs = new Map<string, string>();
  const query = v.includes('?') ? v.slice(v.indexOf('?') + 1) : v;
  for (const part of query.split(/[&;,|\s]+/)) {
    const m = part.match(/^([A-Za-z_]+)[=:](.+)$/);
    if (m) pairs.set(m[1].toLowerCase(), decodeURIComponentSafe(m[2]));
  }
  const out: Attribution = {};
  const cid = CLICK_KEYS.map((k) => pairs.get(k)).find((x) => x && isClickId(x));
  const ref = REF_KEYS.map((k) => pairs.get(k)).find((x) => x && isCode(x));
  if (cid) out.clickId = cid;
  if (ref) out.referralCode = ref;
  const friend = pairs.get(FRIEND_KEY);
  if (friend && isFriendValue(friend)) out.friendToken = friend;
  else if (isFriendValue(v)) out.friendToken = v;
  return out;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** The first click ID, partner code and friend value found in `record` at the given paths. */
export function extractAttribution(record: unknown, paths: readonly string[]): Attribution {
  const out: Attribution = {};
  for (const p of paths) {
    const found = parseAttributionValue(getPath(record, p));
    out.clickId ??= found.clickId;
    out.referralCode ??= found.referralCode;
    out.friendToken ??= found.friendToken;
  }
  return out;
}

/**
 * The record fields to read the click or partner code from: the connector's own
 * `settings.attributionFields` (staff field mapping, MTR-7) when set, else the platform's.
 */
export function connectorAttributionFields(
  settings: unknown,
  defaults: readonly string[],
): readonly string[] {
  const own = (settings as { attributionFields?: unknown } | null)?.attributionFields;
  return Array.isArray(own) && own.length && own.every((f) => typeof f === 'string') ? own : defaults;
}
