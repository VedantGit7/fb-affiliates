import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateVapidKeys, sendPush, vapidAuthorization, vapidConfig } from './push';

const keys = generateVapidKeys();
const cfg = { ...keys, subject: 'mailto:ops@example.com' };

function jwtParts(header: string) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  if (!m) throw new Error('not a vapid header');
  const [h, c, s] = (m[1] as string).split('.') as [string, string, string];
  return { h, c, s, k: m[2] as string };
}

describe('VAPID (RFC 8292)', () => {
  it('makes a key pair: a 65-byte public point and a 32-byte private scalar', () => {
    expect(Buffer.from(keys.publicKey, 'base64url')).toHaveLength(65);
    expect(Buffer.from(keys.privateKey, 'base64url')).toHaveLength(32);
  });

  it('signs a JWT for the push service that verifies with the public key', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const { h, c, s, k } = jwtParts(vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', cfg, now));
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
    expect(claims).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: Math.floor(now.getTime() / 1000) + 12 * 3600,
      sub: 'mailto:ops@example.com',
    });
    const point = Buffer.from(keys.publicKey, 'base64url');
    const pub = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    });
    const ok = verify(
      'sha256',
      Buffer.from(`${h}.${c}`),
      { key: pub, dsaEncoding: 'ieee-p1363' },
      Buffer.from(s, 'base64url'),
    );
    expect(ok).toBe(true);
  });

  it('is off without keys', () => {
    expect(vapidConfig({})).toBeNull();
    expect(
      vapidConfig({ VAPID_PUBLIC_KEY: 'a', VAPID_PRIVATE_KEY: 'b', APP_URL: 'https://p.example.com' })
        ?.subject,
    ).toBeTruthy();
  });
});

describe('sendPush', () => {
  it('posts an empty push with the VAPID header and a TTL', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const r = await sendPush('https://fcm.googleapis.com/fcm/send/abc', cfg, { fetch: fake, env: {} });
    expect(r).toMatchObject({ ok: true, gone: false, status: 201 });
    const headers = (seen as unknown as { init: RequestInit }).init.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^vapid t=/);
    expect(headers.TTL).toBe('86400');
    expect((seen as unknown as { init: RequestInit }).init.body).toBeUndefined();
  });

  it('says a subscription is gone on 404 or 410', async () => {
    const fake = (async () => new Response(null, { status: 410 })) as unknown as typeof fetch;
    expect((await sendPush('https://fcm.googleapis.com/x', cfg, { fetch: fake, env: {} })).gone).toBe(true);
  });

  it('never calls a host that is not a push service', async () => {
    let called = false;
    const fake = (async () => {
      called = true;
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const r = await sendPush('https://169.254.169.254/latest', cfg, { fetch: fake, env: {} });
    expect(called).toBe(false);
    expect(r).toMatchObject({ ok: false, gone: true });
  });
});
