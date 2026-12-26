import * as bcrypt from 'bcryptjs';
import { describe, expect, it } from 'vitest';
import { hashPassword, needsRehash, verifyPassword } from './password';

describe('password hashing', () => {
  it('hashes with Argon2id and verifies', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);
    expect(needsRehash(hash)).toBe(false);
  });

  it('still accepts legacy bcrypt hashes and flags them for rehash', async () => {
    const legacy = await bcrypt.hash('old-password-1', 4);
    expect(await verifyPassword('old-password-1', legacy)).toBe(true);
    expect(needsRehash(legacy)).toBe(true);
  });

  it('never accepts plain-text or empty stored values', async () => {
    expect(await verifyPassword('password', 'password')).toBe(false);
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('x', '')).toBe(false);
  });
});
