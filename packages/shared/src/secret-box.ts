/**
 * Encryption of sensitive values at rest: partner payout details and connector credentials
 * (SPEC §5: "payout_details (encrypted)", "credentials (encrypted, write-only)").
 *
 * AES-256-GCM with a random 96-bit IV. Each value is bound to its context (for example
 * "payout_account:<affiliateId>") as additional authenticated data, so a ciphertext copied to
 * another row does not decrypt. Keys come from DATA_ENCRYPTION_KEYS:
 *
 *   DATA_ENCRYPTION_KEYS="k2:<base64 32 bytes>,k1:<base64 32 bytes>"
 *
 * The first key encrypts; every listed key can decrypt, so keys can be rotated. Generate one
 * with `openssl rand -base64 32`. Server-side only.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';

export interface Keyring {
  currentId: string;
  keys: ReadonlyMap<string, Buffer>;
}

export function parseKeyring(spec: string | undefined): Keyring {
  if (!spec?.trim()) {
    throw new Error('DATA_ENCRYPTION_KEYS is not set (see .env.example)');
  }
  const keys = new Map<string, Buffer>();
  let currentId = '';
  for (const part of spec.split(',')) {
    const [id, b64] = part.trim().split(':');
    if (!id || !b64 || !/^[A-Za-z0-9_-]+$/.test(id))
      throw new Error('DATA_ENCRYPTION_KEYS: use "id:base64key" pairs');
    const key = Buffer.from(b64, 'base64');
    if (key.length !== 32) throw new Error(`DATA_ENCRYPTION_KEYS: key "${id}" must be 32 bytes`);
    if (keys.has(id)) throw new Error(`DATA_ENCRYPTION_KEYS: duplicate key id "${id}"`);
    keys.set(id, key);
    currentId ||= id;
  }
  return { currentId, keys };
}

let envKeyring: Keyring | undefined;
function defaultKeyring(): Keyring {
  envKeyring ??= parseKeyring(process.env.DATA_ENCRYPTION_KEYS);
  return envKeyring;
}

/** Encrypts `plaintext` for `context`. Output: `v1.<keyId>.<iv>.<tag>.<ciphertext>` (base64url). */
export function encryptSecret(
  plaintext: string,
  context: string,
  keyring: Keyring = defaultKeyring(),
): string {
  const key = keyring.keys.get(keyring.currentId) as Buffer;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    keyring.currentId,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

/** Decrypts a value made by `encryptSecret` with the same context. Throws if it was altered. */
export function decryptSecret(token: string, context: string, keyring: Keyring = defaultKeyring()): string {
  const [version, keyId, iv, tag, ciphertext] = token.split('.');
  if (version !== VERSION || !keyId || !iv || !tag || ciphertext === undefined) {
    throw new Error('Not an encrypted value');
  }
  const key = keyring.keys.get(keyId);
  if (!key) throw new Error(`Unknown encryption key "${keyId}"`);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(context, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString(
    'utf8',
  );
}

/** True when a value was encrypted with an older key and should be re-encrypted. */
export function needsReencryption(token: string, keyring: Keyring = defaultKeyring()): boolean {
  return token.split('.')[1] !== keyring.currentId;
}

export function encryptJson(value: unknown, context: string, keyring?: Keyring): string {
  return encryptSecret(JSON.stringify(value), context, keyring);
}

export function decryptJson<T>(token: string, context: string, keyring?: Keyring): T {
  return JSON.parse(decryptSecret(token, context, keyring)) as T;
}

const FILE_MAGIC = Buffer.from('FBE1', 'ascii');

/**
 * Encrypts a file (an uploaded document) for `context`, with the same keys and cipher as
 * `encryptSecret`. Layout: "FBE1", key-id length (1 byte), key id, IV (12), tag (16), ciphertext.
 */
export function encryptBytes(data: Uint8Array, context: string, keyring: Keyring = defaultKeyring()): Buffer {
  const key = keyring.keys.get(keyring.currentId) as Buffer;
  const id = Buffer.from(keyring.currentId, 'utf8');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([FILE_MAGIC, Buffer.from([id.length]), id, iv, cipher.getAuthTag(), ciphertext]);
}

/** Decrypts a file made by `encryptBytes` with the same context. Throws if it was altered. */
export function decryptBytes(blob: Uint8Array, context: string, keyring: Keyring = defaultKeyring()): Buffer {
  const b = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  if (b.length < 5 + 28 || !b.subarray(0, 4).equals(FILE_MAGIC)) throw new Error('Not an encrypted file');
  const idLen = b[4] as number;
  const keyId = b.subarray(5, 5 + idLen).toString('utf8');
  const key = keyring.keys.get(keyId);
  if (!key) throw new Error(`Unknown encryption key "${keyId}"`);
  const at = 5 + idLen;
  const decipher = createDecipheriv('aes-256-gcm', key, b.subarray(at, at + 12));
  decipher.setAAD(Buffer.from(context, 'utf8'));
  decipher.setAuthTag(b.subarray(at + 12, at + 28));
  return Buffer.concat([decipher.update(b.subarray(at + 28)), decipher.final()]);
}
