/**
 * System health over HTTP (BEY-22, BEY-4): who may see it, what it says about this running
 * system, and "Check now" with a ledger row that somebody changed by hand. The states, alerts
 * and checks themselves are tested in packages/ops.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

const byHand = (sql: string) =>
  prisma.$transaction([
    prisma.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'"),
    prisma.$executeRawUnsafe(sql),
  ]);
const checks: string[] = [];
let affiliateId = '';

afterAll(async () => {
  if (affiliateId) {
    await byHand(`DELETE FROM ledger_postings WHERE affiliate_id = '${affiliateId}'`);
    await byHand(`DELETE FROM ledger_entries WHERE affiliate_id = '${affiliateId}'`);
  }
  await prisma.integrityCheck.deleteMany({ where: { id: { in: checks } } });
  await cleanup();
  await prisma.$disconnect();
});

type Staff = Awaited<ReturnType<typeof signInStaff>>;
async function checkNow(staff: Staff) {
  // The nightly one of a running worker may be busy
  let id = '';
  await expect
    .poll(
      async () => {
        const res = await staff.client.request('/api/admin/system', { method: 'POST' });
        id = res.body.id ?? '';
        return res.status;
      },
      { timeout: 30_000, interval: 500 },
    )
    .toBe(202);
  checks.push(id);
  // biome-ignore lint/suspicious/noExplicitAny: response body
  let check: any;
  await expect
    .poll(
      async () => {
        const { body } = await staff.client.request('/api/admin/system');
        check = body.checks.find((c: { id: string }) => c.id === id);
        return check?.status;
      },
      { timeout: 60_000, interval: 300 },
    )
    .not.toBe('RUNNING');
  return check;
}

describe('System health', () => {
  it('is for staff who may see the system and every partner', async () => {
    expect((await new TestClient().request('/api/admin/system')).status).toBe(401);
    const analyst = await signInStaff('analyst');
    expect((await analyst.client.request('/api/admin/system')).status).toBe(403);
    expect((await analyst.client.request('/api/admin/system', { method: 'POST' })).status).toBe(403);
    const finance = await signInStaff('finance');
    expect((await finance.client.request('/api/admin/system')).status).toBe(200);
    await prisma.user.update({ where: { id: finance.user.id }, data: { dataScope: 'ASSIGNED' } });
    expect((await finance.client.request('/api/admin/system')).body.code).toBe('DATA_SCOPE');
  });

  it('says that this web app is running, and lists every part', async () => {
    const { client } = await signInStaff();
    const { body } = await client.request('/api/admin/system');
    const item = (key: string) => body.items.find((i: { key: string }) => i.key === key);
    expect(item('service:web')).toMatchObject({ status: 'ok', label: 'Web app' });
    expect(item('database')).toMatchObject({ status: 'ok' });
    for (const key of ['service:tracker', 'service:api', 'service:worker', 'queue:emails', 'job:emails'])
      expect(item(key), key).toBeTruthy();
    const total = Object.values(body.books.accounts as Record<string, number>).reduce((a, b) => a + b, 0);
    expect(total).toBe(0);
  });

  it('does not wait for ever on a check whose program was stopped or brought back from a backup', async () => {
    const { client } = await signInStaff();
    const stuck = await prisma.integrityCheck.create({
      data: {
        brandId: 'fb',
        status: 'RUNNING',
        triggeredBy: 'schedule',
        results: [],
        startedAt: new Date(Date.now() - 2 * 3_600_000),
      },
    });
    checks.push(stuck.id);
    const { body } = await client.request('/api/admin/system');
    expect(body.checks.find((c: { id: string }) => c.id === stuck.id)).toMatchObject({
      status: 'FAILED',
      error: 'stopped (the program was restarted?)',
    });
    expect(body.checks.some((c: { status: string }) => c.status === 'RUNNING')).toBe(false);
  });

  it('finds a ledger row changed by hand when staff check, and says who checked', async () => {
    const staff = await signInStaff();
    const partner = await createTestUser({ role: 'AFFILIATE', prefix: 'sys' });
    affiliateId = partner.affiliate?.id as string;
    const entry = await prisma.ledgerEntry.create({
      data: { affiliateId, type: 'ADJUSTMENT', amountBaseCents: 1_500, note: 'System test' },
    });
    const clean = await checkNow(staff);
    const rows = (c: typeof clean) =>
      c.results.flatMap((r: { key: string; rows: { partnerId: string }[] }) =>
        r.rows.filter((x) => x.partnerId === affiliateId).map((x) => ({ check: r.key, ...x })),
      );
    expect(rows(clean)).toEqual([]);

    await byHand(`UPDATE ledger_entries SET amount_base_cents = 9900 WHERE id = '${entry.id}'`);
    const found = await checkNow(staff);
    expect(found.status).toBe('DIFFERENT');
    expect(found.by).toBe(staff.user.name);
    expect(rows(found)).toEqual([
      expect.objectContaining({ check: 'two_sides', ref: entry.id, expected: 1_500, found: 9_900 }),
      expect.objectContaining({ check: 'balances', expected: 1_500, found: 9_900 }),
    ]);
    const { body } = await staff.client.request('/api/admin/system');
    expect(body.items.find((i: { key: string }) => i.key === 'integrity:fb').status).toBe('down');
    expect(
      await prisma.auditLog.count({ where: { action: 'system.check', objectId: { in: checks } } }),
    ).toBeGreaterThanOrEqual(2);
    await byHand(`UPDATE ledger_entries SET amount_base_cents = 1500 WHERE id = '${entry.id}'`);
    expect(rows(await checkNow(staff))).toEqual([]);
  }, 180_000);
});
