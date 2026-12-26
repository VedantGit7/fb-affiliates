/**
 * Where uploaded files are kept: partners' documents (encrypted first, ./storage) and creatives
 * (public, ./creative-files). Two adapters behind the same three calls:
 *
 * - `local` (default): a directory per kind (DOCUMENT_STORAGE_DIR, CREATIVE_STORAGE_DIR; Docker
 *   volumes in production). Fine for one web server.
 * - `s3` (FILE_STORAGE=s3): one bucket for every web server, the kind as a key prefix
 *   (`documents/…`, `creatives/…`). Settings in @fb/shared/s3.
 *
 * Keys are made by the callers (random hex) and checked here, so a key never leaves its folder.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { S3Client, s3ConfigFromEnv } from '@fb/shared/s3';

export interface ObjectStore {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

export type StoreKind = 'documents' | 'creatives';

const KEY = /^[a-f0-9]{2}\/[a-f0-9]{40}$/;
function checkKey(key: string) {
  if (!KEY.test(key)) throw new Error('Bad file key');
}

export class LocalStore implements ObjectStore {
  constructor(
    private readonly root: string,
    private readonly mode?: { dir: number; file: number },
  ) {}

  private file(key: string) {
    checkKey(key);
    return path.join(/*turbopackIgnore: true*/ this.root, key);
  }

  async put(key: string, data: Uint8Array) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true, ...(this.mode && { mode: this.mode.dir }) });
    await writeFile(f, data, { flag: 'wx', ...(this.mode && { mode: this.mode.file }) });
  }

  async get(key: string) {
    return readFile(this.file(key));
  }

  async delete(key: string) {
    await rm(this.file(key), { force: true });
  }
}

export class S3Store implements ObjectStore {
  constructor(
    private readonly client: S3Client,
    private readonly kind: StoreKind,
  ) {}

  private key(key: string) {
    checkKey(key);
    return `${this.kind}/${key}`;
  }

  put(key: string, data: Uint8Array) {
    return this.client.put(this.key(key), data);
  }

  get(key: string) {
    return this.client.get(this.key(key));
  }

  delete(key: string) {
    return this.client.delete(this.key(key));
  }
}

export function storageMode(): 'local' | 's3' {
  const m = (process.env.FILE_STORAGE || 'local').toLowerCase();
  if (m !== 'local' && m !== 's3') throw new Error(`FILE_STORAGE must be local or s3, not ${m}`);
  return m;
}

const stores = new Map<StoreKind, ObjectStore>();

/** The store for a kind of file, made once per process. */
export function objectStore(kind: StoreKind): ObjectStore {
  let s = stores.get(kind);
  if (!s) {
    if (storageMode() === 's3') s = new S3Store(new S3Client(s3ConfigFromEnv()), kind);
    else if (kind === 'documents')
      s = new LocalStore(
        // A runtime folder, not part of the build: kept out of Next's file tracing
        path.resolve(/*turbopackIgnore: true*/ process.env.DOCUMENT_STORAGE_DIR || '.data/documents'),
        { dir: 0o700, file: 0o600 },
      );
    else
      s = new LocalStore(
        path.resolve(/*turbopackIgnore: true*/ process.env.CREATIVE_STORAGE_DIR || '.data/creatives'),
      );
    stores.set(kind, s);
  }
  return s;
}
