import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptBytes,
  decryptJson,
  decryptSecret,
  encryptBytes,
  encryptJson,
  encryptSecret,
  needsReencryption,
  parseKeyring,
} from './secret-box';

const k = () => randomBytes(32).toString('base64');

describe('secret box', () => {
  const ring = parseKeyring(`k1:${k()}`);

  it('round-trips and never stores the plaintext', () => {
    const token = encryptSecret('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'payout_account:a1', ring);
    expect(token).not.toContain('TR7NH');
    expect(token.startsWith('v1.k1.')).toBe(true);
    expect(decryptSecret(token, 'payout_account:a1', ring)).toBe('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    expect(decryptJson(encryptJson({ a: 1 }, 'c', ring), 'c', ring)).toEqual({ a: 1 });
  });

  it('uses a fresh IV each time', () => {
    expect(encryptSecret('same', 'c', ring)).not.toBe(encryptSecret('same', 'c', ring));
  });

  it('refuses a value moved to another context, or altered', () => {
    const token = encryptSecret('secret', 'payout_account:a1', ring);
    expect(() => decryptSecret(token, 'payout_account:a2', ring)).toThrow();
    const parts = token.split('.');
    const ct = Buffer.from(parts[4], 'base64url');
    ct[0] ^= 1;
    parts[4] = ct.toString('base64url');
    expect(() => decryptSecret(parts.join('.'), 'payout_account:a1', ring)).toThrow();
    expect(() => decryptSecret('plain text', 'c', ring)).toThrow(/Not an encrypted value/);
  });

  it('rotates keys: new values use the first key, old values still decrypt', () => {
    const oldKey = k();
    const old = parseKeyring(`k1:${oldKey}`);
    const token = encryptSecret('x', 'c', old);
    const rotated = parseKeyring(`k2:${k()},k1:${oldKey}`);
    expect(decryptSecret(token, 'c', rotated)).toBe('x');
    expect(needsReencryption(token, rotated)).toBe(true);
    expect(encryptSecret('x', 'c', rotated).split('.')[1]).toBe('k2');
    expect(() => decryptSecret(token, 'c', parseKeyring(`k3:${k()}`))).toThrow(/Unknown encryption key/);
  });

  it('rejects bad key settings', () => {
    expect(() => parseKeyring(undefined)).toThrow(/not set/);
    expect(() => parseKeyring('k1:short')).toThrow(/32 bytes/);
    expect(() => parseKeyring(`k1:${k()},k1:${k()}`)).toThrow(/duplicate/);
    expect(() => parseKeyring('nocolon')).toThrow();
  });
});

describe('encrypted files', () => {
  const ring = parseKeyring(`k1:${k()}`);
  const file = Buffer.concat([Buffer.from('%PDF-1.7 '), randomBytes(4096)]);

  it('round-trips bytes and hides them', () => {
    const blob = encryptBytes(file, 'document:a1:ab/cd', ring);
    expect(blob.subarray(0, 4).toString()).toBe('FBE1');
    expect(blob.includes(Buffer.from('%PDF'))).toBe(false);
    expect(decryptBytes(blob, 'document:a1:ab/cd', ring).equals(file)).toBe(true);
  });

  it('refuses a file moved to another partner, or altered', () => {
    const blob = encryptBytes(file, 'document:a1:ab/cd', ring);
    expect(() => decryptBytes(blob, 'document:a2:ab/cd', ring)).toThrow();
    const bad = Buffer.from(blob);
    bad[bad.length - 1] ^= 1;
    expect(() => decryptBytes(bad, 'document:a1:ab/cd', ring)).toThrow();
  });

  it('still opens files after a new key is added', () => {
    const old = k();
    const blob = encryptBytes(file, 'c', parseKeyring(`k1:${old}`));
    const rotated = parseKeyring(`k2:${k()},k1:${old}`);
    expect(decryptBytes(blob, 'c', rotated).equals(file)).toBe(true);
    expect(encryptBytes(file, 'c', rotated).subarray(0, 4).toString()).toBe('FBE1');
  });
});
