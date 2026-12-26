/**
 * A small S3 client (put, get, delete one object) for the file stores, so several web servers
 * can share partners' documents and creatives. Works with AWS S3 and S3-compatible stores (MinIO,
 * Cloudflare R2, Backblaze B2, DigitalOcean Spaces). Requests are signed with AWS Signature
 * Version 4 (header form); the payload hash is sent, so the store checks the bytes.
 *
 * Settings (FILE_STORAGE=s3): S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
 * optional S3_ENDPOINT (default https://s3.<region>.amazonaws.com), S3_PATH_STYLE (true for
 * MinIO and most compatible stores) and S3_PREFIX.
 */
import { createHash, createHmac } from 'node:crypto';

export interface S3Config {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** e.g. https://s3.eu-central-1.amazonaws.com or http://127.0.0.1:9000 */
  endpoint?: string;
  /** https://host/bucket/key instead of https://bucket.host/key */
  pathStyle?: boolean;
  /** Put before every key, e.g. "prod/" */
  prefix?: string;
}

export class S3Error extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'S3Error';
  }
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();

/** RFC 3986 encoding of one path segment or query part, as SigV4 wants it. */
export function uriEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export interface SignInput {
  method: string;
  url: URL;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  now: Date;
  service?: string;
}

/**
 * The Authorization header for a request (AWS SigV4). `headers` must hold every header to sign
 * (lower case names), host and x-amz-date included.
 */
export function signV4(i: SignInput): string {
  const service = i.service ?? 's3';
  const amzDate = i.headers['x-amz-date'] as string;
  const date = amzDate.slice(0, 8);
  const names = Object.keys(i.headers)
    .map((h) => h.toLowerCase())
    .sort();
  const canonicalHeaders = names
    .map((h) => `${h}:${String(i.headers[h]).trim().replace(/\s+/g, ' ')}\n`)
    .join('');
  const query = [...i.url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonical = [
    i.method.toUpperCase(),
    // Each path segment is already encoded once in the URL
    i.url.pathname,
    query,
    canonicalHeaders,
    names.join(';'),
    i.payloadHash,
  ].join('\n');
  const scope = `${date}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  let key = hmac(`AWS4${i.secretAccessKey}`, date);
  for (const part of [i.region, service, 'aws4_request']) key = hmac(key, part);
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
}

const amz = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

export class S3Client {
  constructor(
    private readonly cfg: S3Config,
    private readonly fetcher: typeof fetch = fetch,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (!cfg.bucket || !cfg.region || !cfg.accessKeyId || !cfg.secretAccessKey)
      throw new Error('S3 needs a bucket, region, access key ID and secret access key');
  }

  /** The object's URL (the key's segments encoded). */
  url(key: string): URL {
    const full = `${this.cfg.prefix ?? ''}${key}`;
    const path = full
      .split('/')
      .map((s) => uriEncode(s))
      .join('/');
    const base = new URL(this.cfg.endpoint || `https://s3.${this.cfg.region}.amazonaws.com`);
    const root = base.pathname.replace(/\/$/, '');
    if (this.cfg.pathStyle ?? !!this.cfg.endpoint)
      return new URL(`${base.origin}${root}/${uriEncode(this.cfg.bucket)}/${path}`);
    return new URL(`${base.protocol}//${this.cfg.bucket}.${base.host}${root}/${path}`);
  }

  private async send(method: 'PUT' | 'GET' | 'DELETE', key: string, body?: Uint8Array) {
    const url = this.url(key);
    const payloadHash = sha256(body ?? '');
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amz(this.clock()),
    };
    if (body) headers['content-type'] = 'application/octet-stream';
    const authorization = signV4({
      method,
      url,
      headers,
      payloadHash,
      region: this.cfg.region,
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      now: this.clock(),
    });
    const { host: _host, ...sent } = headers;
    const res = await this.fetcher(url, {
      method,
      headers: { ...sent, authorization },
      body: body ? Buffer.from(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok && !(method === 'DELETE' && res.status === 404)) {
      const text = await res.text().catch(() => '');
      const code = text.match(/<Code>([^<]+)<\/Code>/)?.[1];
      throw new S3Error(`S3 ${method} failed: ${res.status}${code ? ` ${code}` : ''}`, res.status);
    }
    return res;
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    await this.send('PUT', key, data);
  }

  async get(key: string): Promise<Buffer> {
    return Buffer.from(await (await this.send('GET', key)).arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    await this.send('DELETE', key);
  }
}

/** The S3 settings from the environment, or a list of what is missing. */
export function s3ConfigFromEnv(env: Record<string, string | undefined> = process.env): S3Config {
  const missing = ['S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].filter(
    (k) => !env[k],
  );
  if (missing.length) throw new Error(`FILE_STORAGE=s3 needs ${missing.join(', ')}`);
  return {
    bucket: env.S3_BUCKET as string,
    region: env.S3_REGION as string,
    accessKeyId: env.S3_ACCESS_KEY_ID as string,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY as string,
    endpoint: env.S3_ENDPOINT || undefined,
    pathStyle: env.S3_PATH_STYLE ? env.S3_PATH_STYLE === 'true' : undefined,
    prefix: env.S3_PREFIX || undefined,
  };
}
