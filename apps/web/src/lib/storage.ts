/**
 * The document store (ONB-4): partners' ID, address, company and tax documents. Files are
 * encrypted with the data keys (DATA_ENCRYPTION_KEYS, AES-256-GCM) before they are written, and
 * bound to the document they belong to, so a file copied to another key does not decrypt.
 *
 * Kept in a local directory (DOCUMENT_STORAGE_DIR, default `.data/documents`) or, with
 * FILE_STORAGE=s3, in an S3 bucket shared by every web server (./object-store). Either way the
 * store only ever holds the encrypted bytes.
 */
import { randomBytes } from 'node:crypto';
import { decryptBytes, encryptBytes } from '@fb/shared/secret-box';
import { objectStore } from './object-store';

export type { ObjectStore as DocumentStore } from './object-store';

export function documentStore() {
  return objectStore('documents');
}

const context = (affiliateId: string, key: string) => `document:${affiliateId}:${key}`;

/** Encrypts and stores a file; returns its key. */
export async function saveDocumentFile(affiliateId: string, data: Uint8Array): Promise<string> {
  const id = randomBytes(21).toString('hex').slice(0, 42);
  const key = `${id.slice(0, 2)}/${id.slice(2)}`;
  await documentStore().put(key, encryptBytes(data, context(affiliateId, key)));
  return key;
}

/** Reads and decrypts a stored file. */
export async function readDocumentFile(affiliateId: string, key: string): Promise<Buffer> {
  return decryptBytes(await documentStore().get(key), context(affiliateId, key));
}

export async function deleteDocumentFile(key: string): Promise<void> {
  await documentStore()
    .delete(key)
    .catch(() => {});
}
