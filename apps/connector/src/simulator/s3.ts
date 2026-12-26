/**
 * A stand-in for an S3 bucket (the S3 storage adapter, OPEN-ITEMS 4.6) for development and tests:
 * PUT, GET and DELETE of objects, path style (/s3/<bucket>/<key>), each request's AWS Signature
 * Version 4 checked with the simulator's own keys and the payload hash checked against the bytes.
 * Objects live in memory. DEVELOPMENT AND TESTS ONLY: /s3/_sim has no authentication.
 *
 *   /s3/_sim/state           GET the objects (bucket, key, size)
 *   /s3/_sim/object?bucket=&key=   GET an object's stored bytes (as the store holds them)
 *   /s3/_sim/reset           POST
 */
import { createHash } from 'node:crypto';
import { signV4 } from '@fb/shared/s3';
import { Hono } from 'hono';

/** Test values for the simulator only; never real credentials. */
export const SIM_S3 = {
  accessKeyId: 'sim-s3-access',
  secretAccessKey: 'sim-s3-secret',
  region: 'us-east-1',
  bucket: 'fb-sim',
};

export function createS3Simulator() {
  const objects = new Map<string, Buffer>();
  const app = new Hono();
  const error = (code: string, status: 400 | 403 | 404) =>
    new Response(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code></Error>`, {
      status,
      headers: { 'content-type': 'application/xml' },
    });

  app.get('/_sim/state', (c) =>
    c.json({ objects: [...objects.entries()].map(([k, v]) => ({ key: k, size: v.length })) }),
  );
  app.get('/_sim/object', (c) => {
    const o = objects.get(`${c.req.query('bucket')}/${c.req.query('key')}`);
    return o ? new Response(new Uint8Array(o)) : c.json({ error: 'none' }, 404);
  });
  app.post('/_sim/reset', (c) => {
    objects.clear();
    return c.json({ ok: true });
  });

  app.on(['PUT', 'GET', 'DELETE'], '/:bucket/*', async (c) => {
    const url = new URL(c.req.url);
    const auth = c.req.header('authorization') ?? '';
    const m = auth.match(
      /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=[a-f0-9]{64}$/,
    );
    if (!m || m[1] !== SIM_S3.accessKeyId) return error('InvalidAccessKeyId', 403);
    const body = c.req.method === 'PUT' ? Buffer.from(await c.req.arrayBuffer()) : Buffer.alloc(0);
    const payloadHash = c.req.header('x-amz-content-sha256') ?? '';
    if (createHash('sha256').update(body).digest('hex') !== payloadHash)
      return error('XAmzContentSHA256Mismatch', 400);
    const amzDate = c.req.header('x-amz-date') ?? '';
    const at = Date.parse(
      amzDate.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'),
    );
    if (!Number.isFinite(at) || Math.abs(Date.now() - at) > 15 * 60_000)
      return error('RequestTimeTooSkewed', 403);
    const headers: Record<string, string> = {};
    for (const h of (m[4] as string).split(';'))
      headers[h] = h === 'host' ? url.host : (c.req.header(h) ?? '');
    const want = signV4({
      method: c.req.method,
      url,
      headers,
      payloadHash,
      region: m[3] as string,
      accessKeyId: SIM_S3.accessKeyId,
      secretAccessKey: SIM_S3.secretAccessKey,
      now: new Date(at),
    });
    if (want !== auth) return error('SignatureDoesNotMatch', 403);
    const bucket = c.req.param('bucket');
    if (bucket !== SIM_S3.bucket) return error('NoSuchBucket', 404);
    const key = `${bucket}/${decodeURIComponent(url.pathname.slice(url.pathname.indexOf(`/${bucket}/`) + bucket.length + 2))}`;
    if (c.req.method === 'PUT') {
      objects.set(key, body);
      return new Response(null, { status: 200 });
    }
    if (c.req.method === 'DELETE') {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    const o = objects.get(key);
    return o
      ? new Response(new Uint8Array(o), { headers: { 'content-type': 'application/octet-stream' } })
      : error('NoSuchKey', 404);
  });

  return { app, objects };
}
