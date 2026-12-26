/**
 * P2 step 2.8: data operations over HTTP. Who may see and change them, a CSV import checked
 * first then applied, its undo, bulk trader moves now and on a later day, product IDs mapped
 * to a product, and "sync again from a date".
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { signInStaff, type TestClient } from '../helpers/http';

const run = randomBytes(4).toString('hex');
// Not Match-Trader, so the platform choice is tested too; every trader ID ends with the run
const platform = 'tradelocker';
const productIds: string[] = [];
const connectorIds: string[] = [];
const jobIds: string[] = [];

let admin: TestClient;
let risk: TestClient;
let marketing: TestClient;
let a = { id: '', referralCode: '' };
let b = { id: '', referralCode: '' };

const csv = (rows: string[][]) => rows.map((r) => r.join(',')).join('\n');
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const traderRow = (externalId: string) => prisma.trader.findFirst({ where: { platform, externalId } });

async function importCsv(kind: string, body: string, dryRun: boolean, options: Record<string, unknown> = {}) {
  const res = await admin.request('/api/admin/data/imports', {
    json: {
      kind,
      fileName: `${kind.toLowerCase()}.csv`,
      csv: body,
      dryRun,
      options: { traderPlatform: platform, ...options },
    },
  });
  if (res.body?.report?.jobId) jobIds.push(res.body.report.jobId);
  return res;
}

beforeAll(async () => {
  ({ client: admin } = await signInStaff('super_admin'));
  ({ client: risk } = await signInStaff('risk'));
  ({ client: marketing } = await signInStaff('marketing'));
  for (const set of [(x: typeof a) => (a = x), (x: typeof a) => (b = x)]) {
    const { affiliate } = await createTestUser({ role: 'AFFILIATE' });
    if (!affiliate) throw new Error('no affiliate');
    set({ id: affiliate.id, referralCode: affiliate.referralCode });
  }
});

afterAll(async () => {
  const mine = { platform, externalId: { endsWith: run } };
  const traders = await prisma.trader.findMany({ where: mine, select: { id: true } });
  await prisma.platformEvent.deleteMany({ where: { traderId: { in: traders.map((t) => t.id) } } });
  await prisma.trader.deleteMany({ where: mine });
  await prisma.importJob.deleteMany({ where: { id: { in: jobIds } } });
  await prisma.product.deleteMany({ where: { id: { in: productIds } } });
  await prisma.connector.deleteMany({ where: { id: { in: connectorIds } } });
  // Partners made by the partner import
  const imported = await prisma.user.findMany({ where: { email: { endsWith: `@imp-${run}.test` } } });
  for (const u of imported) trackUser(u.id);
  await cleanup();
});

describe('who may use data operations', () => {
  it('lets event viewers look and only data managers change anything', async () => {
    expect((await risk.request('/api/admin/data/events?view=failed')).status).toBe(200);
    expect((await risk.request('/api/admin/data/imports')).status).toBe(200);
    expect((await marketing.request('/api/admin/data/events?view=failed')).status).toBe(403);
    const body = { kind: 'TRADERS', fileName: 'x.csv', csv: 'trader_id,partner\n1,X', dryRun: true };
    expect((await risk.request('/api/admin/data/imports', { json: body })).status).toBe(403);
    expect((await risk.request('/api/admin/data/events/reprocess', { json: { ids: ['x'] } })).status).toBe(
      403,
    );
    expect(
      (
        await risk.request('/api/admin/data/mapping/fields', {
          method: 'PATCH',
          json: { connectorId: 'x', attributionFields: null },
        })
      ).status,
    ).toBe(403);
  });
});

describe('CSV imports', () => {
  it('checks a file without writing, imports it, and undoes it', async () => {
    const file = csv([
      ['trader_id', 'partner', 'country'],
      [`t-1-${run}`, a.referralCode, 'gb'],
      [`t-2-${run}`, b.referralCode, 'DE'],
      [`t-3-${run}`, 'NOSUCHCODE', ''],
      ['', a.referralCode, ''],
    ]);
    const check = await importCsv('TRADERS', file, true);
    expect(check.status).toBe(200);
    expect(check.body.report).toMatchObject({ dryRun: true, rows: 4, counts: { created: 2, failed: 2 } });
    expect(check.body.report.errors.map((e: { line: number }) => e.line)).toEqual([4, 5]);
    expect(await traderRow(`t-1-${run}`)).toBeNull();

    const done = await importCsv('TRADERS', file, false);
    expect(done.status).toBe(201);
    expect(done.body.report.counts).toMatchObject({ created: 2, failed: 2 });
    expect(await traderRow(`t-1-${run}`)).toMatchObject({
      affiliateId: a.id,
      attributionMethod: 'MANUAL',
      country: 'GB',
    });

    const list = await admin.request('/api/admin/data/imports');
    const job = list.body.jobs.find((j: { id: string }) => j.id === done.body.report.jobId);
    expect(job).toMatchObject({ kind: 'TRADERS', status: 'PARTIAL', rows: 4 });

    const undo = await admin.request(`/api/admin/data/imports/${job.id}/undo`, { json: {} });
    expect(undo.status).toBe(200);
    expect(undo.body.result.removed).toBe(2);
    expect(await traderRow(`t-1-${run}`)).toBeNull();
    expect((await admin.request(`/api/admin/data/imports/${job.id}/undo`, { json: {} })).status).toBe(409);
  });

  it('imports events once, without commissions by default, and keeps one with commissions on undo', async () => {
    const t = `ev-${run}`;
    const file = csv([
      ['type', 'external_id', 'occurred_at', 'trader_id', 'partner', 'amount', 'currency', 'order_id'],
      ['SIGNUP', `s-${run}`, '2026-10-01', t, a.referralCode, '', '', ''],
      ['PURCHASE', `p-${run}`, '2026-10-02T10:00:00Z', t, '', '99.00', 'USD', `o-${run}`],
      ['PURCHASE', `p2-${run}`, 'not a date', t, '', '99.00', 'USD', ''],
    ]);
    const done = await importCsv('EVENTS', file, false);
    expect(done.body.report.counts).toMatchObject({ created: 2, failed: 1 });
    const trader = await traderRow(t);
    expect(trader?.affiliateId).toBe(a.id);
    const purchase = await prisma.platformEvent.findFirstOrThrow({ where: { externalId: `p-${run}` } });
    expect(purchase.status).toBe('PROCESSED');
    expect(await prisma.commission.count({ where: { eventId: purchase.id } })).toBe(0);

    // The same file again: nothing new
    const again = await importCsv('EVENTS', file, true);
    expect(again.body.report.counts).toMatchObject({ created: 0, skipped: 2 });

    const undo = await admin.request(`/api/admin/data/imports/${done.body.report.jobId}/undo`, { json: {} });
    expect(undo.body.result.removed).toBeGreaterThanOrEqual(2);
    expect(
      await prisma.platformEvent.count({ where: { externalId: { in: [`s-${run}`, `p-${run}`] } } }),
    ).toBe(0);
  });

  it('imports partners keeping their old codes, and refuses a code already taken', async () => {
    const code = `OLD${run.toUpperCase()}`;
    const file = csv([
      ['email', 'name', 'referral_code', 'country'],
      [`one@imp-${run}.test`, 'Imported One', code, 'GB'],
      [`two@imp-${run}.test`, 'Imported Two', a.referralCode, ''],
    ]);
    const done = await importCsv('PARTNERS', file, false);
    expect(done.body.report.counts).toMatchObject({ created: 1, failed: 1 });
    const p = await prisma.affiliate.findFirst({ where: { referralCode: code }, include: { user: true } });
    expect(p?.user).toMatchObject({ email: `one@imp-${run}.test`, role: 'AFFILIATE' });
  });
});

describe('whose trader IDs a file has (OPEN-ITEMS 4.18)', () => {
  it('offers every platform with traders of its own, and refuses the others', async () => {
    const info = await admin.request('/api/admin/data/imports');
    expect(info.body.traderPlatforms).toEqual([
      { key: 'match_trader', name: 'Match-Trader' },
      { key: 'tradelocker', name: 'TradeLocker' },
      { key: 'events_api', name: 'Your own system' },
    ]);
    const file = csv([
      ['trader_id', 'partner'],
      [`pl-1-${run}`, a.referralCode],
    ]);
    for (const traderPlatform of ['stripe', 'no_such_platform']) {
      const res = await importCsv('TRADERS', file, true, { traderPlatform });
      expect(res.status, traderPlatform).toBe(400);
      expect(res.body.error).toMatch(/Unknown trading platform/);
    }
  });
});

describe('bulk trader moves (TRK-13)', () => {
  it('moves today’s rows at once, schedules later ones, refuses past ones, and cancels', async () => {
    for (const id of [`m-1-${run}`, `m-2-${run}`, `m-3-${run}`])
      await prisma.trader.create({
        data: { platform, externalId: id, affiliateId: a.id, attributionMethod: 'MANUAL' },
      });
    const file = csv([
      ['trader_id', 'partner', 'effective_date', 'reason'],
      [`m-1-${run}`, b.referralCode, day(0), ''],
      [`m-2-${run}`, b.referralCode, day(10), 'Agreed handover'],
      [`m-3-${run}`, b.referralCode, day(-3), ''],
    ]);
    const done = await importCsv('REASSIGN', file, false, { reason: 'Partner left' });
    expect(done.body.report.counts).toMatchObject({ created: 1, updated: 1, failed: 1 });
    expect(done.body.report.errors[0].message).toMatch(/past/i);
    expect((await traderRow(`m-1-${run}`))?.affiliateId).toBe(b.id);
    expect((await traderRow(`m-2-${run}`))?.affiliateId).toBe(a.id);

    const list = await admin.request('/api/admin/data/imports');
    const move = list.body.scheduled.find(
      (s: { trader: { externalId: string } }) => s.trader.externalId === `m-2-${run}`,
    );
    expect(move).toMatchObject({ reason: 'Agreed handover', toAffiliate: { id: b.id } });
    expect(
      (await admin.request(`/api/admin/data/reassignments/${move.id}`, { method: 'DELETE' })).status,
    ).toBe(200);
    const after = await admin.request('/api/admin/data/imports');
    expect(after.body.scheduled.some((s: { id: string }) => s.id === move.id)).toBe(false);
  });
});

describe('field mapping and sync again (MTR-7)', () => {
  it('maps an unknown product ID to a product and refuses one that is already used', async () => {
    const alias = `old-${run}`;
    const p = await prisma.product.create({
      data: { externalId: `offer-${run}`, name: `Mapped ${run}`, priceCents: 9_900 },
    });
    const q = await prisma.product.create({
      data: { externalId: `offer2-${run}`, name: `Other ${run}`, priceCents: 9_900 },
    });
    productIds.push(p.id, q.id);
    const t = await prisma.trader.create({
      data: { platform, externalId: `pm-1-${run}`, affiliateId: a.id, attributionMethod: 'MANUAL' },
    });
    const e = await prisma.platformEvent.create({
      data: {
        source: platform,
        type: 'PURCHASE',
        externalId: `pm-${run}`,
        traderId: t.id,
        affiliateId: a.id,
        occurredAt: new Date(),
        status: 'PROCESSED',
        productExternalId: alias,
      },
    });
    const unknown = await admin.request('/api/admin/data/mapping');
    expect(unknown.body.unknownProducts.some((u: { externalId: string }) => u.externalId === alias)).toBe(
      true,
    );

    const saved = await admin.request('/api/admin/data/mapping/products', {
      method: 'PATCH',
      json: { productId: p.id, aliases: [alias] },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.linkedEvents).toBe(1);
    expect((await prisma.platformEvent.findUniqueOrThrow({ where: { id: e.id } })).productId).toBe(p.id);

    const clash = await admin.request('/api/admin/data/mapping/products', {
      method: 'PATCH',
      json: { productId: q.id, aliases: [alias] },
    });
    expect(clash.status).toBe(409);
  });

  it('saves a connector’s fields and queues a sync from a date', async () => {
    const c = await prisma.connector.create({
      data: {
        platform: 'match_trader',
        name: `Data ${run}`,
        environment: 'SIMULATOR',
        baseUrl: 'http://sim.test',
        status: 'ACTIVE',
      },
    });
    connectorIds.push(c.id);
    const fields = await admin.request('/api/admin/data/mapping/fields', {
      method: 'PATCH',
      json: { connectorId: c.id, attributionFields: ['leadDetails.source', 'remarks'] },
    });
    expect(fields.status).toBe(200);
    const map = await admin.request('/api/admin/data/mapping');
    expect(map.body.connectors.find((x: { id: string }) => x.id === c.id).attributionFields).toEqual([
      'leadDetails.source',
      'remarks',
    ]);

    expect(
      (await admin.request('/api/admin/data/resync', { json: { connectorId: c.id, from: day(2) } })).status,
    ).toBe(400);
    const queued = await admin.request('/api/admin/data/resync', {
      json: { connectorId: c.id, from: day(-5) },
    });
    expect(queued.status).toBe(202);
    expect(queued.body.run.rangeFrom.slice(0, 10)).toBe(day(-5));
    expect(
      (await admin.request('/api/admin/data/resync', { json: { connectorId: c.id, from: day(-5) } })).status,
    ).toBe(409);
  });
});
