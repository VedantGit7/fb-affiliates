/**
 * Event payloads are kept for debugging (EVT-10), but without personal data: names, emails,
 * phones, addresses, birth dates and secrets are replaced. Emails are kept only as a hash.
 */
import { createHash } from 'node:crypto';

const PERSONAL =
  /(e-?mail|phone|first_?name|last_?name|full_?name|address|zip|post_?code|birth|password|token|secret|iban|card|^ip$|ip_?addr|user_?agent|device|fingerprint)/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[deep]';
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = PERSONAL.test(k) && v != null && typeof v !== 'object' ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 2000) return `${value.slice(0, 2000)}…`;
  return value;
}

/** SHA-256 of the trimmed, lower-cased email (SPEC: email stored only as a hash). */
export function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}
