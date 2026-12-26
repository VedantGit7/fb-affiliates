/**
 * Reports depth through the running app (SPEC REP-1..REP-5): the lists (transactions, commissions,
 * postbacks, payments), cohorts by sign-up month, sub-affiliate performance and the statement each
 * reconcile with the daily totals or the ledger; partners open the rows behind their own numbers;
 * XLSX and PDF exports; column permissions everywhere; scheduled reports emailed with their file.
 * Its own partners (a master and their sub), in March and April 2026.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDueSchedules } from '@/lib/report-schedules';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
let marketing: Staff;
const run = randomBytes(3).toString('hex');
const source = `repd_${run}`;
const PERIOD = 'period=custom&from=2026-03-01&to=2026-04-30';
const MARCH = 'period=custom&from=2026-03-01&to=2026-03-31';
const APRIL = 'period=custom&from=2026-04-01&to=2026-04-30';
const at = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
let master: Awaited<ReturnType<typeof partner>>;
let sub: Awaited<ReturnType<typeof partner>>;
const pm = new TestClient();
const ps = new TestClient();

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

const sum = (rows: Record<string, unknown>[], key: string) =>
  rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);

/** The daily totals of some measures for one partner. */
async function totals(client: TestClient, affiliateId: string, measures: string, period = PERIOD) {
  const r = await client.request(
    `/api/admin/reports?groupBy=affiliate&measures=${measures}&${period}&affiliate=${affiliateId}`,
  );
  expect(r.status).toBe(200);
  return r.body.totals as Record<string, number>;
}

beforeAll(async () => {
  [admin, analyst, marketing] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('analyst'),
    signInStaff('marketing'),
  ]);
  [master, sub] = await Promise.all([partner(), partner()]);
  const moved = await admin.client.request(`/api/admin/affiliates/${sub.affiliate.id}/master`, {
    method: 'PUT',
    json: { masterCode: master.affiliate.referralCode, reason: 'Report test' },
  });
  expect(moved.status).toBe(200);
  // The sub: two clicks in March, a trader from the first who buys in March and April, and a refund
  const first = await prisma.click.create({
    data: { affiliateId: sub.affiliate.id, country: 'GB', createdAt: at('2026-03-04', 9) },
  });
  await prisma.click.create({ data: { affiliateId: sub.affiliate.id, createdAt: at('2026-03-04', 10) } });
  const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
  const trader = { externalId: `tr-${run}`, country: 'GB' };
  const event = (type: 'SIGNUP' | 'PURCHASE' | 'REFUND', id: string, day: string, extra = {}) =>
    ingestEvent(
      prisma,
      { type, externalId: `${id}-${run}`, occurredAt: at(day), trader, raw: {}, ...extra },
      ctx,
      { now: at(day, 13) },
    );
  await event('SIGNUP', 'su', '2026-03-05', { attribution: { clickId: first.id } });
  await event('PURCHASE', 'o1', '2026-03-06', { orderId: `o1-${run}`, amountCents: 10_000, currency: 'USD' });
  await event('PURCHASE', 'o2', '2026-04-10', { orderId: `o2-${run}`, amountCents: 5_000, currency: 'USD' });
  await event('REFUND', 'r1', '2026-04-12', { orderId: `o1-${run}`, amountCents: 10_000, currency: 'USD' });
  await refreshDailyStats(prisma, { range: { from: '2026-03-01', to: '2026-05-01' } });
  await Promise.all([pm.signIn(master.email, master.password), ps.signIn(sub.email, sub.password)]);
});

afterAll(async () => {
  await prisma.reportFile.deleteMany({
    where: { userId: { in: [admin.user.id, analyst.user.id, marketing.user.id] } },
  });
  await prisma.reportSchedule.deleteMany({
    where: { userId: { in: [admin.user.id, analyst.user.id, marketing.user.id] } },
  });
  await prisma.emailMessage.deleteMany({ where: { kind: 'scheduled_report', userId: analyst.user.id } });
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await cleanup();
});

describe('lists (REP-3)', () => {
  it('lists every transaction counted in the totals', async () => {
    const t = await totals(analyst.client, sub.affiliate.id, 'purchases,refunds,chargebacks');
    const list = await analyst.client.request(
      `/api/admin/reports/drill?list=transactions&${PERIOD}&affiliate=${sub.affiliate.id}`,
    );
    expect(list.status).toBe(200);
    expect(list.body.source).toBe('transactions');
    expect(t).toMatchObject({ purchases: 2, refunds: 1 });
    expect(list.body.total).toBe(t.purchases + t.refunds + t.chargebacks);
  });

  it('lists the commissions that add up to what was earned and taken back', async () => {
    const t = await totals(analyst.client, sub.affiliate.id, 'earnedCents,reversedCents,commissionCents');
    const list = await analyst.client.request(
      `/api/admin/reports/drill?list=commissions&${PERIOD}&affiliate=${sub.affiliate.id}&pageSize=200`,
    );
    expect(list.status).toBe(200);
    expect(t.earnedCents).toBeGreaterThan(0);
    expect(sum(list.body.rows, 'amountCents')).toBe(t.earnedCents);
    expect(sum(list.body.rows, 'reversedCents')).toBe(t.reversedCents);
  });

  it('gives the postback log and payments, each partner only their own', async () => {
    for (const list of ['postbacks', 'payments']) {
      const staff = await analyst.client.request(
        `/api/admin/reports/drill?list=${list}&${PERIOD}&affiliate=${sub.affiliate.id}`,
      );
      expect(staff.status, list).toBe(200);
      expect(staff.body.columns.map((c: { key: string }) => c.key)).toContain('partner');
      const own = await ps.request(`/api/affiliate/reports/drill?list=${list}&${PERIOD}`);
      expect(own.status, list).toBe(200);
      expect(own.body.columns.map((c: { key: string }) => c.key)).not.toContain('partner');
    }
  });
});

describe('cohorts (REP-4)', () => {
  it('puts each month after sign-up beside the daily totals of that month', async () => {
    const res = await analyst.client.request(
      `/api/admin/reports/cohort?${MARCH}&affiliate=${sub.affiliate.id}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    const row = res.body.rows[0];
    expect(row).toMatchObject({ cohort: '2026-03', traders: 1 });
    const march = await totals(analyst.client, sub.affiliate.id, 'netRevenueCents,commissionCents', MARCH);
    const april = await totals(analyst.client, sub.affiliate.id, 'netRevenueCents,commissionCents', APRIL);
    expect(row.values.netRevenueCents.slice(0, 2)).toEqual([march.netRevenueCents, april.netRevenueCents]);
    expect(row.values.commissionCents.slice(0, 2)).toEqual([march.commissionCents, april.commissionCents]);
    expect(row.values.buyers.slice(0, 2)).toEqual([1, 1]);
    expect(row.values.firstPurchases.slice(0, 2)).toEqual([1, 0]);
    expect(row.values.repeatPurchases.slice(0, 2)).toEqual([0, 1]);
    // Later months are zero up to this month and blank after it; the totals add the rows
    const now = new Date();
    const left = now.getUTCFullYear() * 12 + now.getUTCMonth() - (2026 * 12 + 2);
    row.values.netRevenueCents.forEach((v: number | null, i: number) => {
      if (i >= 2) expect(v, `month ${i}`).toBe(i <= left ? 0 : null);
    });
    expect(res.body.totals.values.netRevenueCents[1]).toBe(april.netRevenueCents);
  });

  it('gives the partner their own cohorts, and nothing for a partner with no traders', async () => {
    const own = await ps.request(`/api/affiliate/reports/cohort?${MARCH}&affiliate=${master.affiliate.id}`);
    expect(own.status).toBe(200);
    expect(own.body.rows[0]).toMatchObject({ cohort: '2026-03', traders: 1 });
    expect(Object.keys(own.body.freshness)).toEqual(['asOf']);
    const none = await pm.request(`/api/affiliate/reports/cohort?${MARCH}`);
    expect(none.body.rows).toEqual([]);
  });
});

describe('sub-affiliates (REP-3)', () => {
  it('shows the master each sub with the overrides they earned on them', async () => {
    const res = await pm.request(`/api/affiliate/reports/subs?${PERIOD}`);
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('tree');
    const row = res.body.rows.find((r: { id: string }) => r.id === sub.affiliate.id);
    const own = await totals(analyst.client, sub.affiliate.id, 'signups,netRevenueCents');
    expect(row).toMatchObject({ level: 1, signups: own.signups, netRevenueCents: own.netRevenueCents });
    expect(row.commissionCents).toBeUndefined();
    const overrides = await totals(analyst.client, master.affiliate.id, 'overrideCents');
    expect(res.body.totals.overrideCents).toBe(overrides.overrideCents);
  });

  it('shows staff every master, or one master’s subs with their commission', async () => {
    const one = await analyst.client.request(
      `/api/admin/reports/subs?${PERIOD}&affiliate=${master.affiliate.id}`,
    );
    expect(one.body.mode).toBe('tree');
    expect(one.body.columns.map((c: { key: string }) => c.key)).toContain('commissionCents');
    const all = await analyst.client.request(`/api/admin/reports/subs?${PERIOD}`);
    expect(all.body.mode).toBe('masters');
    const row = all.body.rows.find((r: { id: string }) => r.id === master.affiliate.id);
    expect(row).toMatchObject({ subs: 1, direct: 1, netRevenueCents: one.body.totals.netRevenueCents });
    expect(row.overrideCents).toBe(one.body.totals.overrideCents);
  });
});

describe('statement (REP-3)', () => {
  it('matches the ledger, for one partner', async () => {
    expect((await analyst.client.request(`/api/admin/reports/statement?${PERIOD}`)).status).toBe(400);
    const res = await analyst.client.request(
      `/api/admin/reports/statement?${PERIOD}&affiliate=${sub.affiliate.id}&pageSize=200`,
    );
    expect(res.status).toBe(200);
    const ledger = await analyst.client.request(
      `/api/admin/payments/statement?affiliate=${sub.affiliate.id}&from=2026-03-01&to=2026-05-01`,
    );
    expect(res.body).toMatchObject({
      openingCents: ledger.body.openingCents,
      closingCents: ledger.body.closingCents,
      total: ledger.body.entries.length,
    });
    expect(res.body.closingCents - res.body.openingCents).toBe(sum(res.body.rows, 'amountCents'));
    const own = await ps.request(`/api/affiliate/reports/statement?${PERIOD}`);
    expect(own.body.closingCents).toBe(ledger.body.closingCents);
  });
});

describe('partners open the rows behind their numbers (REP-1)', () => {
  it('gives only their own rows, without staff columns', async () => {
    const res = await ps.request(
      `/api/affiliate/reports/drill?measure=clicks&${MARCH}&affiliate=${master.affiliate.id}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    const keys = res.body.columns.map((c: { key: string }) => c.key);
    expect(keys).not.toContain('partner');
    expect(keys).not.toContain('bot');
    expect((await ps.request(`/api/affiliate/reports/drill?measure=botClicks&${MARCH}`)).status).toBe(403);
    const master2 = await pm.request(`/api/affiliate/reports/drill?measure=clicks&${MARCH}`);
    expect(master2.body.total).toBe(0);
  });
});

describe('exports (REP-2)', () => {
  it('makes XLSX and PDF files, logged, for staff who may export', async () => {
    const xlsx = await analyst.client.request(`/api/admin/reports?report=affiliates&${PERIOD}&format=xlsx`);
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('content-type')).toContain('spreadsheetml');
    expect(xlsx.headers.get('content-disposition')).toMatch(/^attachment; filename=".+\.xlsx"/);
    expect(String(xlsx.body).slice(0, 2)).toBe('PK');
    const pdf = await analyst.client.request(
      `/api/admin/reports/cohort?${MARCH}&affiliate=${sub.affiliate.id}&format=pdf`,
    );
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(String(pdf.body).slice(0, 5)).toBe('%PDF-');
    const logged = await prisma.auditLog.findMany({
      where: { actorId: analyst.user.id, action: 'report.export' },
      select: { payload: true },
    });
    expect(logged.map((l) => (l.payload as { format?: string }).format)).toEqual(
      expect.arrayContaining(['xlsx', 'pdf']),
    );
    expect((await marketing.client.request(`/api/admin/reports?${PERIOD}&format=xlsx`)).status).toBe(403);
    expect((await analyst.client.request(`/api/admin/reports?${PERIOD}&format=doc`)).status).toBe(400);
  });

  it('lets partners export their own reports', async () => {
    const res = await ps.request(`/api/affiliate/reports/statement?${PERIOD}&format=xlsx`);
    expect(res.status).toBe(200);
    expect(String(res.body).slice(0, 2)).toBe('PK');
  });
});

describe('column permissions (REP-5)', () => {
  it('hide measures from a role and from partners everywhere', async () => {
    expect(
      (await analyst.client.request('/api/admin/report-columns', { method: 'PUT', json: {} })).status,
    ).toBe(403);
    const before = await admin.client.request('/api/admin/report-columns');
    expect(before.status).toBe(200);
    const keys = before.body.audiences.map((a: { key: string }) => a.key);
    expect(keys).toEqual(expect.arrayContaining(['partner', 'analyst']));
    const restore = before.body.audiences.map((a: { key: string; hidden: string[] }) => ({
      audience: a.key,
      hidden: a.hidden,
    }));
    const put = (rules: unknown) =>
      admin.client.request('/api/admin/report-columns', { method: 'PUT', json: { rules } });
    try {
      expect(
        (
          await put([
            { audience: 'analyst', hidden: ['earnedCents'] },
            { audience: 'partner', hidden: ['uniqueClicks'] },
          ])
        ).status,
      ).toBe(200);
      // The analyst: commission (worked out from what was earned) is gone from reports, rows, files and dashboards
      const report = await analyst.client.request(
        `/api/admin/reports?groupBy=affiliate&measures=clicks,commissionCents,epcCents&${PERIOD}&affiliate=${sub.affiliate.id}`,
      );
      expect(report.body.measures).toEqual(['clicks']);
      expect(report.body.totals.commissionCents).toBeUndefined();
      expect(
        (await analyst.client.request(`/api/admin/reports/drill?measure=commissionCents&${PERIOD}`)).status,
      ).toBe(403);
      expect(
        (await analyst.client.request(`/api/admin/reports/drill?list=commissions&${PERIOD}`)).status,
      ).toBe(403);
      const options = await analyst.client.request('/api/admin/reports/options');
      expect(options.body.hidden).toEqual(expect.arrayContaining(['earnedCents', 'commissionCents']));
      expect(options.body.reports).not.toContain('commissions');
      const csv = await analyst.client.request(`/api/admin/reports?report=affiliates&${PERIOD}&format=csv`);
      expect(String(csv.body).split(/\r?\n/)[0]).not.toMatch(/commission/i);
      const dash = await analyst.client.request('/api/admin/dashboard?period=30d');
      expect(dash.body.kpis.commissionCents).toBeUndefined();
      expect(dash.body.kpis.clicks).toBeDefined();
      // Other roles still see it
      expect(
        (await admin.client.request('/api/admin/dashboard?period=30d')).body.kpis.commissionCents,
      ).toBeDefined();
      // Partners: unique clicks and the conversion rate worked out from them
      const mine = await ps.request(
        `/api/affiliate/reports?measures=clicks,uniqueClicks,conversionRate&${PERIOD}`,
      );
      expect(mine.body.measures).toEqual(['clicks']);
      const pd = await ps.request('/api/affiliate/dashboard?period=custom&from=2026-03-01&to=2026-04-30');
      expect(pd.body.kpis.conversionRate).toBeUndefined();
      expect(pd.body.kpis.clicks).toBe(2);
      expect(
        await prisma.auditLog.count({ where: { actorId: admin.user.id, action: 'report.columns_changed' } }),
      ).toBeGreaterThanOrEqual(1);
    } finally {
      expect((await put(restore)).status).toBe(200);
    }
  });
});

describe('scheduled reports (REP-2)', () => {
  const make = (client: TestClient, json: Record<string, unknown>) =>
    client.request('/api/admin/scheduled-reports', {
      json: { name: 'Monday partners', query: `report=affiliates&affiliate=${sub.affiliate.id}`, ...json },
    });

  it('needs reports.export, a period that moves and a day', async () => {
    expect((await marketing.client.request('/api/admin/scheduled-reports')).status).toBe(403);
    expect(
      (
        await make(analyst.client, {
          frequency: 'WEEKLY',
          dayOfPeriod: 1,
          query: `report=affiliates&${PERIOD}`,
        })
      ).status,
    ).toBe(400);
    const noDay = await make(analyst.client, { frequency: 'WEEKLY' });
    expect(noDay.status).toBe(400);
    expect(noDay.body.field).toBe('dayOfPeriod');
  });

  it('sends the file now, by email, and keeps it for its owner only', async () => {
    const made = await make(analyst.client, {
      frequency: 'WEEKLY',
      dayOfPeriod: 1,
      hourUtc: 6,
      format: 'XLSX',
    });
    expect(made.status).toBe(201);
    const s = made.body.schedule;
    expect(s.query).toContain('period=lastWeek');
    const next = new Date(s.nextRunAt);
    expect(next.getUTCDay()).toBe(1);
    expect(next.getUTCHours()).toBe(6);
    expect(next.getTime()).toBeGreaterThan(Date.now());

    const sent = await analyst.client.request(`/api/admin/scheduled-reports/${s.id}/send`, {
      method: 'POST',
    });
    expect(sent.status).toBe(200);
    const email = await prisma.emailMessage.findFirst({
      where: { kind: 'scheduled_report', userId: analyst.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect((email?.data as { attachmentFileId?: string } | undefined)?.attachmentFileId).toBe(
      sent.body.fileId,
    );
    expect(email?.toEmail).toBe(analyst.email);
    // Send now leaves the next run where it was
    const after = await prisma.reportSchedule.findUniqueOrThrow({ where: { id: s.id } });
    expect(after.nextRunAt.toISOString()).toBe(next.toISOString());
    expect(after.lastStatus).toBe('sent');

    const file = await analyst.client.request(`/api/admin/report-files/${sent.body.fileId}`);
    expect(file.status).toBe(200);
    expect(String(file.body).slice(0, 2)).toBe('PK');
    expect((await admin.client.request(`/api/admin/report-files/${sent.body.fileId}`)).status).toBe(404);
    // Each person sees their own schedules
    const theirs = await admin.client.request('/api/admin/scheduled-reports');
    expect(theirs.body.schedules.map((x: { id: string }) => x.id)).not.toContain(s.id);
    const mine = await analyst.client.request('/api/admin/scheduled-reports');
    expect(mine.body.schedules.find((x: { id: string }) => x.id === s.id)?.lastFile?.id).toBe(
      sent.body.fileId,
    );
  });

  it('runs when due, then waits for the next time; pauses and resumes', async () => {
    const made = await make(analyst.client, { name: 'Daily', frequency: 'DAILY', format: 'CSV' });
    const id = made.body.schedule.id;
    await prisma.reportSchedule.update({ where: { id }, data: { nextRunAt: new Date(Date.now() - 60_000) } });
    const ran = await runDueSchedules(prisma, { ids: [id] });
    expect(ran).toMatchObject({ ran: 1, sent: 1 });
    const s = await prisma.reportSchedule.findUniqueOrThrow({ where: { id } });
    expect(s.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    expect(s.lockedUntil).toBeNull();
    const f = await prisma.reportFile.findFirstOrThrow({ where: { scheduleId: id } });
    expect(f.format).toBe('CSV');
    // Yesterday's partner results (nothing for this partner, so only the totals line)
    const csv = Buffer.from(f.bytes).toString('utf8').trim().split(/\r?\n/);
    expect(csv[0]).toMatch(/^Partner,Clicks/);
    expect(csv.at(-1)).toMatch(/^Total,0,/);
    // Not due again
    expect((await runDueSchedules(prisma, { ids: [id] })).ran).toBe(0);

    const paused = await analyst.client.request(`/api/admin/scheduled-reports/${id}`, {
      method: 'PATCH',
      json: { isActive: false },
    });
    expect(paused.body.schedule.isActive).toBe(false);
    const resumed = await analyst.client.request(`/api/admin/scheduled-reports/${id}`, {
      method: 'PATCH',
      json: { isActive: true, hourUtc: 23 },
    });
    expect(new Date(resumed.body.schedule.nextRunAt).getUTCHours()).toBe(23);
    const gone = await analyst.client.request(`/api/admin/scheduled-reports/${id}`, { method: 'DELETE' });
    expect(gone.status).toBe(200);
    expect(await prisma.reportFile.count({ where: { scheduleId: id } })).toBe(0);
  });

  it('stops itself when its owner can no longer export', async () => {
    const other = await signInStaff('analyst');
    const made = await make(other.client, { name: 'Leaver', frequency: 'DAILY' });
    const id = made.body.schedule.id;
    await prisma.user.update({ where: { id: other.user.id }, data: { staffRole: 'marketing' } });
    await prisma.reportSchedule.update({ where: { id }, data: { nextRunAt: new Date(Date.now() - 60_000) } });
    expect(await runDueSchedules(prisma, { ids: [id] })).toMatchObject({ ran: 1, stopped: 1 });
    const s = await prisma.reportSchedule.findUniqueOrThrow({ where: { id } });
    expect(s).toMatchObject({ isActive: false, lastStatus: 'stopped' });
    expect(await prisma.reportFile.count({ where: { scheduleId: id } })).toBe(0);
    await prisma.reportSchedule.delete({ where: { id } });
  });
});
