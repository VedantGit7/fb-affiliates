import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { count, gauge, httpTelemetry, measureMs, withSpan } from './metrics';
import { safeAttributes, startTelemetry, type Telemetry } from './start';

/** A collector on this machine that keeps what it is sent. */
const received: { path: string; body: string }[] = [];
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    received.push({ path: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
    res.setHeader('content-type', 'application/json').end('{}');
  });
});
let t: Telemetry;
let port = 0;

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as { port: number }).port;
});
afterAll(() => new Promise((done) => server.close(done)));

describe('telemetry', () => {
  it('does nothing without an address, and work still runs', async () => {
    t = await startTelemetry('worker', {});
    expect(t.enabled).toBe(false);
    count('x');
    expect(await withSpan('job', {}, async () => 7)).toBe(7);
    await expect(startTelemetry('worker', { OTEL_EXPORTER_OTLP_ENDPOINT: 'collector:4318' })).rejects.toThrow(
      /http/,
    );
  });

  it('sends spans and metrics to the address once it is set, without addresses or parameters', async () => {
    t = await startTelemetry('worker', { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/` });
    expect(t.enabled).toBe(true);
    await withSpan(
      'job emails',
      { 'job.name': 'emails', 'url.full': 'https://x/?email=a@b.co' },
      async () => {
        count('emails.sent', 3);
        measureMs('job.duration', 12, { 'job.name': 'emails' });
        gauge('queue.size', 4, { queue: 'emails' });
      },
    );
    await expect(
      withSpan('job broken', {}, async () => {
        throw new Error('for jane@example.com');
      }),
    ).rejects.toThrow('jane');
    const c = { req: { method: 'GET' }, res: { status: 302 } };
    await httpTelemetry<typeof c>(() => '/r/:code')(c, async () => {});
    await t.shutdown();

    const traces = received
      .filter((r) => r.path === '/v1/traces')
      .map((r) => r.body)
      .join('');
    const metrics = received
      .filter((r) => r.path === '/v1/metrics')
      .map((r) => r.body)
      .join('');
    expect(traces).toContain('fb-worker');
    expect(traces).toContain('job emails');
    expect(traces).toContain('GET /r/:code');
    expect(metrics).toContain('emails.sent');
    expect(metrics).toContain('queue.size');
    expect(metrics).toContain('http.server.request.duration');
    expect(traces + metrics).not.toMatch(/jane|a@b\.co|url\.full/);
  });

  it('drops what Next.js puts on a span about the visitor', () => {
    expect(
      safeAttributes({
        'http.target': '/x?email=a@b.co',
        'http.route': '/admin/[id]',
        'client.address': '1.2.3.4',
        'next.span_name': 'GET /x?token=1',
      }),
    ).toEqual({ 'http.route': '/admin/[id]', 'next.span_name': 'GET /x?[removed]' });
  });
});
