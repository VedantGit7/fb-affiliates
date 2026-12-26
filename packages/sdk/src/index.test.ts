import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { ApiError, createClient, type Partner } from './index.ts';

const apiKey = `fbk_${'x'.repeat(43)}`;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

async function collect<T>(rows: AsyncIterable<T>) {
  const out: T[] = [];
  for await (const r of rows) out.push(r);
  return out;
}

function client(answers: (Response | Error)[], options: { retries?: number } = {}) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    calls.push({ url, init });
    const a = answers.shift();
    if (!a) throw new Error('No more answers');
    if (a instanceof Error) throw a;
    return a;
  });
  return {
    calls,
    fb: createClient({
      baseUrl: 'https://portal.test/anything',
      apiKey,
      fetch: fetch as unknown as typeof globalThis.fetch,
      ...options,
    }),
  };
}

describe('the client', () => {
  it('sends the key, the path, the query and the body', async () => {
    const { fb, calls } = client([json({ data: [] }), json({}), json({})]);
    await fb.listPartners({ query: { status: 'ACTIVE', page: 2, q: undefined } });
    expect(String(calls[0]?.url)).toBe('https://portal.test/api/v1/admin/partners?status=ACTIVE&page=2');
    expect(calls[0]?.init.headers).toMatchObject({ authorization: `Bearer ${apiKey}` });
    expect(calls[0]?.init.redirect).toBe('error');
    await fb.getPartner({ params: { id: 'a/../b?c' } });
    expect(String(calls[1]?.url)).toBe('https://portal.test/api/v1/admin/partners/a%2F..%2Fb%3Fc');
    await fb.createCampaign({ body: { key: 'spring' } });
    expect(calls[2]?.init).toMatchObject({ method: 'POST', body: '{"key":"spring"}' });
  });

  it('is typed from the contract', () => {
    const { fb } = client([]);
    expectTypeOf(fb.getPartner).parameter(0).toExtend<{ params: { id: string } }>();
    expectTypeOf(fb.all('listPartners')).toExtend<AsyncGenerator<Partner>>();
    // @ts-expect-error the ID is required
    expect(fb.getPartner()).rejects.toThrow(/params.id/);
  });

  it('refuses plain http, except on this computer, and things that are not keys', () => {
    expect(() => createClient({ baseUrl: 'http://portal.test', apiKey })).toThrow(/https/);
    expect(() => createClient({ baseUrl: 'http://localhost.evil.test', apiKey })).toThrow(/https/);
    expect(() => createClient({ baseUrl: 'http://localhost:3100', apiKey })).not.toThrow();
    expect(() => createClient({ baseUrl: 'https://portal.test', apiKey: '' })).toThrow(/apiKey/);
  });

  it('turns a refusal into an ApiError', async () => {
    const { fb } = client([json({ error: 'insufficient_scope', message: 'Needs payments:read' }, 403)]);
    const e = await fb.getBalance().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 403, code: 'insufficient_scope', message: 'Needs payments:read' });
    expect(String(e.stack)).not.toContain(apiKey);
  });

  it('repeats a read after an outage, never a change', async () => {
    const a = client([new TypeError('lost'), json({}, 503), json({ ok: 1 })], {});
    expect(await a.fb.getMe()).toEqual({ ok: 1 });
    expect(a.calls).toHaveLength(3);
    const b = client([json({}, 503), json({})]);
    await expect(b.fb.createCampaign({ body: { key: 'x' } })).rejects.toThrow(/503/);
    expect(b.calls).toHaveLength(1);
    const c = client([json({}, 404), json({})]);
    await expect(c.fb.getMe()).rejects.toMatchObject({ status: 404 });
    expect(c.calls).toHaveLength(1);
  });

  it('waits as long as the API says, unless that is too long', async () => {
    const a = client([json({}, 429, { 'retry-after': '1' }), json({ ok: 1 })]);
    const t = Date.now();
    await a.fb.getMe();
    expect(Date.now() - t).toBeGreaterThanOrEqual(950);
    const b = client([json({ error: 'rate_limited' }, 429, { 'retry-after': '3600' })]);
    await expect(b.fb.getMe()).rejects.toMatchObject({ code: 'rate_limited', retryAfter: 3600 });
  });

  it('stops when asked', async () => {
    const { fb, calls } = client([json({}, 503), json({})]);
    await expect(fb.getMe({}, { signal: AbortSignal.timeout(50) })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('goes through every page, with numbers or a cursor', async () => {
    const a = client([
      json({ data: [1, 2], page: 1, page_size: 2, total: 3 }),
      json({ data: [3], page: 2, page_size: 2, total: 3 }),
    ]);
    expect(await collect(a.fb.all('listPartners', { query: { page_size: 2 } }))).toEqual([1, 2, 3]);
    expect(a.calls[1]?.url.search).toBe('?page_size=2&page=2');
    const b = client([json({ data: [1], next_cursor: 'c1' }), json({ data: [2], next_cursor: null })]);
    expect(await collect(b.fb.all('listEvents'))).toEqual([1, 2]);
    expect(b.calls[1]?.url.search).toBe('?cursor=c1');
  });
});
