/**
 * A stand-in for advertisers' lead systems (CRMs, call centres), for forwarding leads (LEAD-2).
 * DEVELOPMENT AND TESTS ONLY: the /_sim control endpoints have no authentication.
 *
 * Under /advertiser:
 *   GET|POST|PUT /<name>/leads   takes a lead (JSON, a form, or the query string of a GET). It
 *                                answers { status: "accepted", id } by default.
 *   POST /_sim/<name>/mode       { mode, failTimes?, slowMs?, dedupe?, apiKey?, jwtSecret? }
 *                                mode: ok | reject | down (503) | slow (takes the lead, then
 *                                answers after slowMs) | drop (takes the lead, then closes the
 *                                connection without answering). failTimes: answer 500 that many
 *                                times first, without taking the lead. dedupe (default true): a
 *                                lead ID (Idempotency-Key) it has had is answered with the same
 *                                ID and not taken again. apiKey { header, value } or jwtSecret:
 *                                refuse requests without it (401).
 *   GET /_sim/<name>/log         every call, and the leads it took (with how often each came)
 *   POST /_sim/<name>/status     { url, secret, lead_id?, external_id?, status, note? }: sends a
 *                                signed status update back to us, as an advertiser would
 *   POST /_sim/reset
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';

type Mode = 'ok' | 'reject' | 'down' | 'slow' | 'drop';
interface Advertiser {
  mode: Mode;
  failTimes: number;
  slowMs: number;
  dedupe: boolean;
  apiKey: { header: string; value: string } | null;
  jwtSecret: string | null;
  calls: {
    at: string;
    method: string;
    key: string | null;
    attempt: string | null;
    contentType: string | null;
    body: string;
    answered: number | 'none';
    auth: boolean;
  }[];
  /** The leads it took, by our lead ID */
  leads: Map<string, { id: string; key: string | null; body: unknown; times: number }>;
  next: number;
}

const fresh = (): Advertiser => ({
  mode: 'ok',
  failTimes: 0,
  slowMs: 30_000,
  dedupe: true,
  apiKey: null,
  jwtSecret: null,
  calls: [],
  leads: new Map(),
  next: 1,
});

function jwtOk(token: string, secret: string): boolean {
  const [h, b, s] = token.split('.');
  if (!h || !b || !s) return false;
  const want = createHmac('sha256', secret).update(`${h}.${b}`).digest();
  const got = Buffer.from(s, 'base64url');
  if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
  try {
    const claims = JSON.parse(Buffer.from(b, 'base64url').toString()) as { exp?: number };
    return !claims.exp || claims.exp * 1000 > Date.now();
  } catch {
    return false;
  }
}

export function createLeadsSimulator() {
  const all = new Map<string, Advertiser>();
  const of = (name: string) => {
    let a = all.get(name);
    if (!a) {
      a = fresh();
      all.set(name, a);
    }
    return a;
  };
  const app = new Hono<{ Bindings: { incoming?: { socket?: { destroy(): void } } } }>();

  app.post('/_sim/reset', (c) => {
    all.clear();
    return c.json({ ok: true });
  });
  app.post('/_sim/:name/mode', async (c) => {
    const a = of(c.req.param('name'));
    const b = (await c.req.json().catch(() => ({}))) as Partial<Advertiser> & { mode?: Mode };
    if (b.mode) a.mode = b.mode;
    if (b.failTimes !== undefined) a.failTimes = Number(b.failTimes) || 0;
    if (b.slowMs !== undefined) a.slowMs = Number(b.slowMs) || 0;
    if (b.dedupe !== undefined) a.dedupe = !!b.dedupe;
    if (b.apiKey !== undefined) a.apiKey = b.apiKey;
    if (b.jwtSecret !== undefined) a.jwtSecret = b.jwtSecret;
    return c.json({ mode: a.mode, failTimes: a.failTimes, dedupe: a.dedupe });
  });
  app.get('/_sim/:name/log', (c) => {
    const a = of(c.req.param('name'));
    return c.json({ calls: a.calls, leads: [...a.leads.values()] });
  });
  app.post('/_sim/:name/status', async (c) => {
    const b = (await c.req.json()) as {
      url: string;
      secret: string;
      lead_id?: string;
      external_id?: string;
      status: string;
      note?: string;
    };
    const body = JSON.stringify({
      lead_id: b.lead_id,
      external_id: b.external_id,
      status: b.status,
      note: b.note,
    });
    const t = Math.floor(Date.now() / 1000);
    const sig = `t=${t},v1=${createHmac('sha256', b.secret).update(`${t}.${body}`).digest('hex')}`;
    const r = await fetch(b.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fb-signature': sig },
      body,
    });
    return c.json({ status: r.status, answer: await r.text() });
  });

  app.on(['GET', 'POST', 'PUT'], '/:name/leads', async (c) => {
    const a = of(c.req.param('name'));
    const body = c.req.method === 'GET' ? new URL(c.req.url).search.slice(1) : await c.req.text();
    const key = c.req.header('idempotency-key') ?? null;
    let auth = true;
    if (a.apiKey) auth = c.req.header(a.apiKey.header) === a.apiKey.value;
    if (a.jwtSecret) {
      const v = c.req.header('authorization') ?? '';
      auth = v.startsWith('Bearer ') && jwtOk(v.slice(7), a.jwtSecret);
    }
    const call = {
      at: new Date().toISOString(),
      method: c.req.method,
      key,
      attempt: c.req.header('x-fb-attempt') ?? null,
      contentType: c.req.header('content-type') ?? null,
      body,
      answered: 0 as number | 'none',
      auth,
    };
    a.calls.push(call);
    const answer = (status: number, json: unknown) => {
      call.answered = status;
      return c.json(json, status as 200);
    };
    if (!auth) return answer(401, { status: 'error', message: 'Wrong key' });
    if (a.failTimes > 0) {
      a.failTimes--;
      return answer(500, { status: 'error', message: 'Our system is busy' });
    }
    if (a.mode === 'down') return answer(503, { status: 'error', message: 'Down for maintenance' });
    if (a.mode === 'reject') return answer(200, { status: 'rejected', reason: 'Already in our CRM' });

    // Takes the lead (once per lead ID when it de-duplicates)
    let parsed: unknown = body;
    try {
      parsed = c.req.header('content-type')?.includes('json')
        ? JSON.parse(body)
        : Object.fromEntries(new URLSearchParams(body));
    } catch {
      /* kept as text */
    }
    const lookup = a.dedupe && key ? key : `call-${a.calls.length}`;
    let lead = a.leads.get(lookup);
    if (lead) lead.times++;
    else {
      lead = { id: `ADV-${a.next++}`, key, body: parsed, times: 1 };
      a.leads.set(lookup, lead);
    }
    if (a.mode === 'drop') {
      call.answered = 'none';
      c.env?.incoming?.socket?.destroy();
      return new Response(null, { status: 499 });
    }
    if (a.mode === 'slow') {
      call.answered = 'none';
      await new Promise((r) => setTimeout(r, a.slowMs));
    }
    return answer(200, { status: 'accepted', data: { id: lead.id } });
  });

  return { app };
}
