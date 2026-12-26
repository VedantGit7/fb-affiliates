/**
 * Live dashboards (SPEC BEY-2): an open dashboard is told within seconds that its numbers changed,
 * only about partners it may see, and the numbers it then reads are the new ones.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { BASE_URL } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

const run = randomUUID().slice(0, 8);
const source = `live_${run}`;
const open: (() => void)[] = [];

interface Partner {
  client: TestClient;
  id: string;
  code: string;
}
let mine: Partner;
let other: Partner;
let manager: Awaited<ReturnType<typeof signInStaff>>;

async function partner(): Promise<Partner> {
  const u = await createTestUser({ role: 'AFFILIATE', prefix: 'live' });
  const client = new TestClient();
  await client.signIn(u.email, u.password);
  const a = await prisma.affiliate.findFirstOrThrow({ where: { userId: u.user.id } });
  return { client, id: a.id, code: a.referralCode };
}

/** Opens the stream and collects the names of its events. */
async function listen(client: TestClient, path: string) {
  const abort = new AbortController();
  const res = await fetch(new URL(path, BASE_URL), {
    headers: { cookie: client.cookieHeader(), 'x-forwarded-for': client.ip, 'accept-encoding': 'gzip' },
    signal: abort.signal,
  });
  const events: string[] = [];
  let raw = '';
  if (res.ok && res.body)
    (async () => {
      const text = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        raw += text.decode(chunk, { stream: true });
        for (let cut = raw.indexOf('\n\n'); cut >= 0; cut = raw.indexOf('\n\n')) {
          const name = /^event: (\w+)$/m.exec(raw.slice(0, cut))?.[1];
          if (name) events.push(name);
          raw = raw.slice(cut + 2);
        }
      }
    })().catch(() => {});
  else await res.body?.cancel();
  open.push(() => abort.abort());
  const changes = () => events.filter((e) => e === 'change').length;
  return {
    res,
    events,
    changes,
    close: () => abort.abort(),
    /** Waits for one more change than before; the seconds it took, or null after 15 s. */
    async next(before: number) {
      const t0 = Date.now();
      while (Date.now() - t0 < 15_000) {
        if (changes() > before) return (Date.now() - t0) / 1000;
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    },
  };
}

/** Until nothing new was said for `ms`: sign-in itself also changes rows. */
async function quiet(s: { changes: () => number }, ms = 5_000) {
  let n = s.changes();
  for (let still = 0; still < ms; still += 250) {
    await new Promise((r) => setTimeout(r, 250));
    if (s.changes() !== n) {
      n = s.changes();
      still = 0;
    }
  }
  return n;
}

const click = (p: Partner) =>
  prisma.click.create({
    data: { brandId: DEFAULT_BRAND_ID, affiliateId: p.id, ipHash: `live-${run}` },
  });

beforeAll(async () => {
  mine = await partner();
  other = await partner();
  manager = await signInStaff('affiliate_manager');
  // This manager sees only the partners assigned to them
  await prisma.user.update({ where: { id: manager.user.id }, data: { dataScope: 'ASSIGNED' } });
  await prisma.affiliate.update({ where: { id: mine.id }, data: { managerId: manager.user.id } });
  // The worker works out a new partner's risk within a tick, which counts as a change of that
  // partner; mark it done so only what the test does is heard
  await prisma.affiliate.updateMany({
    where: { id: { in: [mine.id, other.id] } },
    data: { riskUpdatedAt: new Date() },
  });
});
afterAll(async () => {
  for (const close of open) close();
  const ids = [mine?.id, other?.id].filter(Boolean) as string[];
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.commission.deleteMany({ where: { affiliateId: { in: ids } } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.click.deleteMany({ where: { affiliateId: { in: ids } } });
  await prisma.dailyStat.deleteMany({ where: { affiliateId: { in: ids } } });
  await cleanup();
});

describe('who may listen', () => {
  it('needs a session and the right role', async () => {
    const nobody = new TestClient();
    expect((await listen(nobody, '/api/affiliate/live')).res.status).toBe(401);
    expect((await listen(nobody, '/api/admin/live')).res.status).toBe(401);
    expect((await listen(mine.client, '/api/admin/live')).res.status).toBe(403);
    expect((await listen(manager.client, '/api/affiliate/live')).res.status).toBe(403);
  });

  it('is an uncompressed stream no proxy may hold back, and carries no numbers', async () => {
    const s = await listen(mine.client, '/api/affiliate/live');
    expect(s.res.status).toBe(200);
    expect(s.res.headers.get('content-type')).toContain('text/event-stream');
    expect(s.res.headers.get('cache-control')).toContain('no-transform');
    expect(s.res.headers.get('x-accel-buffering')).toBe('no');
    expect(s.res.headers.get('content-encoding')).toBeNull();
    await new Promise((r) => setTimeout(r, 300));
    expect(s.events[0]).toBe('ready');
    s.close();
  });
});

describe('a change', () => {
  it('reaches the partner, their manager and no other partner, with the totals up to date', async () => {
    const [p, o, m] = await Promise.all([
      listen(mine.client, '/api/affiliate/live'),
      listen(other.client, '/api/affiliate/live'),
      listen(manager.client, '/api/admin/live'),
    ]);
    const [p0, o0, m0] = await Promise.all([quiet(p), quiet(o), quiet(m)]);

    await click(mine);
    const took = await p.next(p0);
    expect(took, 'seconds until the partner was told').not.toBeNull();
    expect(took).toBeLessThan(10);
    expect(await m.next(m0)).not.toBeNull();
    // Told only once the totals have it
    const d = await mine.client.request('/api/affiliate/dashboard?period=7d');
    expect(d.body.kpis.clicks).toBe(1);

    // A purchase: the commission is there too
    const p1 = await quiet(p);
    const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
    for (const [type, cents] of [
      ['SIGNUP', null],
      ['PURCHASE', 20_000],
    ] as const)
      await ingestEvent(
        prisma,
        {
          type,
          externalId: `${type}-${run}`,
          occurredAt: new Date(),
          trader: { externalId: `t-${run}`, country: 'GB' },
          attribution: { referralCode: mine.code },
          ...(cents && { amountCents: cents, currency: 'USD' }),
          raw: {},
        } as never,
        ctx,
      );
    expect(await p.next(p1)).not.toBeNull();
    await quiet(p);
    const after = await mine.client.request('/api/affiliate/dashboard?period=7d');
    expect(after.body.kpis).toMatchObject({ signups: 1, firstPurchases: 1 });
    expect(after.body.kpis.commissionCents).toBeGreaterThan(0);

    expect(o.changes(), 'the other partner heard nothing').toBe(o0);
    // And the manager is not told about a partner they do not see
    const m1 = await quiet(m);
    await click(other);
    expect(await o.next(o0)).not.toBeNull();
    await new Promise((r) => setTimeout(r, 3_000));
    expect(m.changes()).toBe(m1);
    for (const s of [p, o, m]) s.close();
  }, 90_000);

  it('just before the page opened is not missed', async () => {
    await click(other);
    const s = await listen(other.client, '/api/affiliate/live');
    expect(await s.next(0)).not.toBeNull();
    s.close();
  }, 30_000);
});

describe('limits', () => {
  it('refuses a seventh open page of one person; a closed one makes room', async () => {
    const streams = [];
    for (let i = 0; i < 6; i++) streams.push(await listen(mine.client, '/api/affiliate/live'));
    expect(streams.map((s) => s.res.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect((await listen(mine.client, '/api/affiliate/live')).res.status).toBe(429);
    streams[0]?.close();
    await new Promise((r) => setTimeout(r, 500));
    expect((await listen(mine.client, '/api/affiliate/live')).res.status).toBe(200);
  });
});
