import { describe, expect, it } from 'vitest';
import { S3Client, signV4 } from './s3';

// AWS's published example (Signature Version 4, "GET Object"): AWS documentation's example keys
const KEY = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
};
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

describe('S3 signing and requests', () => {
  it('signs like AWS’s published example', () => {
    const auth = signV4({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: {
        host: 'examplebucket.s3.amazonaws.com',
        range: 'bytes=0-9',
        'x-amz-content-sha256': EMPTY,
        'x-amz-date': '20130524T000000Z',
      },
      payloadHash: EMPTY,
      region: 'us-east-1',
      now: new Date('2013-05-24T00:00:00Z'),
      ...KEY,
    });
    expect(auth).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('builds virtual-host and path-style addresses with the prefix', () => {
    const aws = new S3Client({ bucket: 'docs', region: 'eu-central-1', ...KEY, prefix: 'prod/' });
    expect(aws.url('documents/ab/cd').toString()).toBe(
      'https://docs.s3.eu-central-1.amazonaws.com/prod/documents/ab/cd',
    );
    const minio = new S3Client({
      bucket: 'docs',
      region: 'us-east-1',
      ...KEY,
      endpoint: 'http://127.0.0.1:9000',
    });
    expect(minio.url('a b/c').toString()).toBe('http://127.0.0.1:9000/docs/a%20b/c');
  });

  it('sends the bytes with their hash and reports errors', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      if (init.method === 'GET')
        return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
      return new Response(null, { status: init.method === 'DELETE' ? 404 : 200 });
    }) as unknown as typeof fetch;
    const s3 = new S3Client({ bucket: 'b', region: 'us-east-1', ...KEY, endpoint: 'http://s3.test' }, fake);
    await s3.put('k', new TextEncoder().encode('hello'));
    const h = calls[0]?.init.headers as Record<string, string>;
    expect(h['x-amz-content-sha256']).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
    expect(h.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/\d{8}\/us-east-1\/s3\//,
    );
    await expect(s3.get('k')).rejects.toThrow('S3 GET failed: 404 NoSuchKey');
    await expect(s3.delete('k')).resolves.toBeUndefined();
  });
});
