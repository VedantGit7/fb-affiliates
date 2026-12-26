/**
 * The onboarding simulators (step 3.6): Sumsub through @fb/identity, the S3 bucket through the
 * S3 client, and the clamd stand-in over TCP.
 */
import { createServer, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { type IdentityContext, sumsub } from '@fb/identity';
import { S3Client } from '@fb/shared/s3';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClamdSimulator, EICAR_MARK, SIM_CLAMD_VERSION } from './clamd';
import { createIdentitySimulator, SIM_IDENTITY_CREDENTIALS } from './identity';
import { createS3Simulator, SIM_S3 } from './s3';

const BASE = 'http://sim.test';
const hooks: { body: string; headers: Headers }[] = [];
let hookServer: Server;
let hookUrl = '';

beforeAll(async () => {
  hookServer = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => {
      body += d;
    });
    req.on('end', () => {
      hooks.push({ body, headers: new Headers(req.headers as Record<string, string>) });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => hookServer.listen(0, '127.0.0.1', () => r()));
  hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}/hook`;
});
afterAll(() => hookServer.close());

function identity() {
  const sim = createIdentitySimulator({ webhookUrl: hookUrl });
  const root = new Hono().route('/identity', sim.app);
  const fetcher = ((url: string | URL, init?: RequestInit) =>
    root.request(String(url), init)) as typeof fetch;
  const ctx = (credentials: Record<string, string> = SIM_IDENTITY_CREDENTIALS.sumsub): IdentityContext => ({
    environment: 'SIMULATOR',
    baseUrl: `${BASE}/identity/sumsub`,
    credentials,
    settings: {},
    fetch: fetcher,
  });
  return { sim, root, ctx };
}

describe('Sumsub simulator', () => {
  it('refuses bad keys and accepts good ones', async () => {
    const { ctx } = identity();
    await expect(sumsub.test(ctx())).resolves.toBe('Signed in to Sumsub');
    await expect(
      sumsub.test(ctx({ ...SIM_IDENTITY_CREDENTIALS.sumsub, secretKey: 'wrong' })),
    ).rejects.toThrow(/401/);
  });

  it('gives a link, takes the partner’s details, reviews them and sends signed webhooks', async () => {
    const { ctx, root } = identity();
    const c = ctx();
    expect((await sumsub.check(c, { externalUserId: 'aff-1', applicantId: null })).status).toBe('STARTED');
    const { url } = await sumsub.start(c, {
      externalUserId: 'aff-1',
      levelName: 'basic-kyc-level',
      email: 'p@example.test',
      returnUrl: 'http://app.test/affiliate/compliance',
    });
    expect(url).toMatch(/^http:\/\/sim\.test\/identity\/sumsub\/websdk\/[a-f0-9]{24}$/);
    expect(await (await root.request(url)).text()).toContain('Verify your identity');
    hooks.length = 0;
    const sent = await root.request(url, {
      method: 'POST',
      body: new URLSearchParams({ firstName: 'Anna', lastName: 'Schmidt', country: 'DEU' }),
    });
    expect(await sent.text()).toContain('http://app.test/affiliate/compliance');
    const r = await sumsub.check(c, { externalUserId: 'aff-1', applicantId: null });
    expect(r).toMatchObject({
      status: 'APPROVED',
      name: 'Anna Schmidt',
      country: 'DE',
      providerStatus: 'completed/GREEN',
    });
    expect(r.submittedAt).toBeInstanceOf(Date);
    expect(hooks.map((h) => sumsub.parseWebhook(h.body)?.type)).toEqual([
      'applicantPending',
      'applicantReviewed',
    ]);
    for (const h of hooks) expect(sumsub.verifyWebhook(c, h.body, h.headers)).toBe(true);
    const first = hooks[0] as { body: string; headers: Headers };
    expect(sumsub.verifyWebhook(c, `${first.body} `, first.headers)).toBe(false);
    expect(
      sumsub.verifyWebhook({ ...c, credentials: { webhookSecret: 'other' } }, first.body, first.headers),
    ).toBe(false);
  });

  it('asks to send again, then refuses for good', async () => {
    const { ctx, root } = identity();
    const c = ctx();
    await root.request(`${BASE}/identity/_sim/mode`, {
      method: 'POST',
      body: JSON.stringify({ outcome: 'retry', clientComment: 'The photo is blurry' }),
    });
    const { url } = await sumsub.start(c, { externalUserId: 'aff-2', levelName: 'basic-kyb-level' });
    expect(await (await root.request(url)).text()).toContain('Company name');
    await root.request(url, {
      method: 'POST',
      body: new URLSearchParams({ companyName: 'Acme Ltd', country: 'GBR' }),
    });
    expect(await sumsub.check(c, { externalUserId: 'aff-2', applicantId: null })).toMatchObject({
      status: 'RETRY',
      name: 'Acme Ltd',
      country: 'GB',
      partnerMessage: 'The photo is blurry',
      rejectLabels: ['BAD_PROOF_OF_IDENTITY'],
    });
    // The same link takes a new try
    expect(await (await root.request(url)).text()).toContain('Send for checking');
    await root.request(`${BASE}/identity/_sim/review`, {
      method: 'POST',
      body: JSON.stringify({
        externalUserId: 'aff-2',
        answer: 'RED',
        rejectType: 'FINAL',
        moderationComment: 'Forged',
      }),
    });
    expect(await sumsub.check(c, { externalUserId: 'aff-2', applicantId: null })).toMatchObject({
      status: 'REJECTED',
      staffNote: 'Forged',
    });
  });
});

describe('S3 simulator', () => {
  it('stores, reads and deletes objects with signed requests', async () => {
    const sim = createS3Simulator();
    const root = new Hono().route('/s3', sim.app);
    const fetcher = ((url: string | URL, init?: RequestInit) =>
      root.request(String(url), init)) as typeof fetch;
    const s3 = new S3Client({ ...SIM_S3, endpoint: `${BASE}/s3`, prefix: 'test/' }, fetcher);
    const bytes = new TextEncoder().encode('encrypted bytes');
    await s3.put('documents/ab/cdef', bytes);
    expect([...sim.objects.keys()]).toEqual(['fb-sim/test/documents/ab/cdef']);
    expect((await s3.get('documents/ab/cdef')).toString()).toBe('encrypted bytes');
    await s3.delete('documents/ab/cdef');
    await expect(s3.get('documents/ab/cdef')).rejects.toThrow('404 NoSuchKey');
    const wrong = new S3Client({ ...SIM_S3, secretAccessKey: 'nope', endpoint: `${BASE}/s3` }, fetcher);
    await expect(wrong.put('x', bytes)).rejects.toThrow('403 SignatureDoesNotMatch');
  });
});

describe('clamd stand-in', () => {
  const ask = (port: number, payload: Buffer) =>
    new Promise<string>((resolve) => {
      const s = connect(port, '127.0.0.1');
      let out = '';
      s.on('data', (d) => {
        out += d;
      });
      s.on('close', () => resolve(out));
      s.on('error', () => resolve(out));
      s.end(payload);
    });
  const stream = (data: string) => {
    const b = Buffer.from(data);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(b.length);
    return Buffer.concat([Buffer.from('zINSTREAM\0'), len, b, Buffer.alloc(4)]);
  };

  it('answers PING and VERSION and finds the EICAR test file', async () => {
    const { server, state } = createClamdSimulator();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    expect(await ask(port, Buffer.from('zPING\0'))).toBe('PONG\0');
    expect(await ask(port, Buffer.from('zVERSION\0'))).toBe(`${SIM_CLAMD_VERSION}\0`);
    expect(await ask(port, stream('%PDF-1.4 hello'))).toBe('stream: OK\0');
    expect(await ask(port, stream(`X5O!P%@AP[4\\PZX54(P^)7CC)7}$${EICAR_MARK}!$H+H*`))).toBe(
      'stream: Eicar-Test-Signature FOUND\0',
    );
    state.down = true;
    expect(await ask(port, Buffer.from('zPING\0'))).toBe('');
    server.close();
  });
});
