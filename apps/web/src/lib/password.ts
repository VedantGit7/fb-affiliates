/**
 * Password hashing: Argon2id (OWASP recommendation, SPEC SEC-3).
 * Old bcrypt hashes ($2a$/$2b$) from Refferq still verify, and `needsRehash`
 * tells the caller to upgrade them to Argon2id after a successful login.
 */
import { hash, verify } from '@node-rs/argon2';
import * as bcrypt from 'bcryptjs';

// OWASP minimum for Argon2id: m=19 MiB, t=2, p=1
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  if (stored.startsWith('$argon2')) return verify(stored, password);
  if (/^\$2[aby]\$/.test(stored)) return bcrypt.compare(password, stored);
  return false; // unknown or plain-text value: never accept
}

export function needsRehash(stored: string): boolean {
  return !stored.startsWith('$argon2id$');
}
