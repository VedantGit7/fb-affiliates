/**
 * Partner management, traders and the dashboards through the running app (SPEC ADM-1..5, ADM-7,
 * ADM-9, PRT-1..5, PRT-9): the partners grid and its filters, status changes with reasons and
 * history, the approval queue and auto-approve, managers, tags and groups, saved views; traders,
 * reassignment and events entered by hand; the admin and partner dashboards; the partner's links,
 * short links, promo codes and settings.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, signupFields, trackUser } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let manager: Staff;
let analyst: Staff;
let finance: Staff;
const run = randomBytes(3).toString('hex');
const source = `ptn_${run}`;
const tag = `t${run}`;
let savedAutoApprove = false;
const groups: string[] = [];
const coupons: string[] = [];

async function partner(status: 'ACTIVE' | 'PENDING' = 'ACTIVE') {
  const p = await createTestUser({ role: 'AFFILIATE', status });
  await prisma.affiliate.update({ where: { id: p.affiliate!.id }, data: { tags: [tag] } });
  return { ...p, affiliate: p.affiliate! };
}

beforeAll(async () => {
  [admin, manager, analyst, finance] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('affiliate_manager'),
    signInStaff('analyst'),
    signInStaff('finance'),
  ]);
  savedAutoApprove = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } }))
    .autoApproveAffiliates;
});

afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { autoApproveAffiliates: savedAutoApprove },
  });
  await prisma.platformEvent.deleteMany({ where: { OR: [{ source }, { trader: { platform: source } }] } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.coupon.deleteMany({ where: { id: { in: coupons } } });
  await cleanup();
  await prisma.partnerGroup.deleteMany({ where: { id: { in: groups } } });
});

describe('partners grid (ADM-1)', () => {
  it('filters by status, tag and search, counts each status and exports CSV', async () => {
    const [a, b] = await Promise.all([partner('ACTIVE'), partner('PENDING')]);
    const res = await admin.client.request(`/api/admin/affiliates?tag=${tag}&status=ACTIVE`);
    expect(res.status).toBe(200);
    expect(res.body.rows.map((r: { id: string }) => r.id)).toContain(a.affiliate.id);
    expect(res.body.rows.map((r: { id: string }) => r.id)).not.toContain(b.affiliate.id);
    expect(res.body.counts.PENDING).toBeGreaterThanOrEqual(1);
    expect(res.body.tags).toContainEqual({ tag, count: 2 });

    const byEmail = await admin.client.request(`/api/admin/affiliates?q=${encodeURIComponent(a.email)}`);
    expect(byEmail.body.rows.map((r: { id: string }) => r.id)).toEqual([a.affiliate.id]);

    const csv = await admin.client.request(`/api/admin/affiliates?tag=${tag}&format=csv`);
    expect(csv.status).toBe(200);
    expect(String(csv.body)).toContain(a.affiliate.referralCode);
  });

  it('refuses a bad filter', async () => {
    expect((await admin.client.request('/api/admin/affiliates?status=BOGUS')).status).toBe(400);
  });

  it('shows, filters on and exports sign-up answers (6.69, 4.56)', async () => {
    const [yes, multi] = await Promise.all([
      prisma.applicationQuestion.create({ data: { label: `Trades crypto ${run}?`, kind: 'YES_NO' } }),
      prisma.applicationQuestion.create({
        data: { label: `Markets ${run}`, kind: 'MULTI_SELECT', options: ['Forex', 'Indices'] },
      }),
    ]);
    try {
      const [a, b] = await Promise.all([partner(), partner()]);
      await prisma.affiliate.update({
        where: { id: a.affiliate.id },
        data: {
          trafficSources: ['YouTube', 'Paid ads'],
          applicationAnswers: [
            { questionId: yes.id, label: yes.label, value: 'Yes' },
            { questionId: multi.id, label: multi.label, value: ['Forex', 'Indices'] },
          ],
        },
      });
      await prisma.affiliate.update({
        where: { id: b.affiliate.id },
        data: {
          trafficSources: ['YouTube'],
          applicationAnswers: [{ questionId: yes.id, label: yes.label, value: 'No' }],
        },
      });
      const ids = async (answer: string) =>
        (
          await admin.client.request(`/api/admin/affiliates?tag=${tag}&answer=${encodeURIComponent(answer)}`)
        ).body.rows
          .map((r: { id: string }) => r.id)
          .filter((id: string) => [a.affiliate.id, b.affiliate.id].includes(id))
          .sort();
      expect(await ids(`q:${yes.id}:Yes`)).toEqual([a.affiliate.id]);
      expect(await ids(`q:${multi.id}:Indices`)).toEqual([a.affiliate.id]);
      expect(await ids('traffic:YouTube')).toEqual([a.affiliate.id, b.affiliate.id].sort());
      expect(await ids('traffic:Paid ads')).toEqual([a.affiliate.id]);
      expect(await ids('nonsense')).toEqual([]);

      const list = await admin.client.request(`/api/admin/affiliates?q=${encodeURIComponent(a.email)}`);
      expect(list.body.rows[0].signup).toMatchObject({
        trafficSources: ['YouTube', 'Paid ads'],
        answers: [
          { questionId: yes.id, value: 'Yes' },
          { questionId: multi.id, value: 'Forex; Indices' },
        ],
      });
      // The choices to filter on: the traffic sources and both questions
      const labels = (list.body.answers as { label: string }[]).map((f) => f.label);
      expect(labels).toEqual(expect.arrayContaining([yes.label, multi.label]));
      expect(
        (list.body.answers as { options: { value: string }[] }[]).flatMap((f) =>
          f.options.map((o) => o.value),
        ),
      ).toEqual(expect.arrayContaining([`q:${yes.id}:No`, 'traffic:YouTube']));

      const csv = String(
        (await admin.client.request(`/api/admin/affiliates?q=${encodeURIComponent(a.email)}&format=csv`))
          .body,
      );
      const [head, row] = csv.trim().split(/\r?\n/);
      expect(head).toContain('Where your traffic comes from');
      expect(head).toContain(yes.label);
      expect(head).toContain(multi.label);
      expect(row).toContain('YouTube; Paid ads');
      expect(row).toContain('Forex; Indices');
    } finally {
      await prisma.applicationQuestion.deleteMany({ where: { id: { in: [yes.id, multi.id] } } });
    }
  });
});

describe('statuses (ADM-2)', () => {
  it('approves, then suspends with a reason, keeping the history and signing the partner out', async () => {
    const p = await partner('PENDING');
    const approve = await manager.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
      method: 'PATCH',
      json: { status: 'ACTIVE' },
    });
    expect(approve.status).toBe(200);
    const pc = new TestClient();
    expect((await pc.signIn(p.email, p.password)).status).toBe(200);
    expect((await pc.request('/api/affiliate/account')).status).toBe(200);

    const noReason = await manager.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
      method: 'PATCH',
      json: { status: 'SUSPENDED' },
    });
    expect(noReason.status).toBe(409);
    expect(noReason.body.error).toBe('Enter a reason');

    const suspend = await manager.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
      method: 'PATCH',
      json: { status: 'SUSPENDED', reason: 'Incentivised traffic' },
    });
    expect(suspend.status).toBe(200);
    expect((await pc.request('/api/affiliate/account')).status).toBe(401);

    const detail = await admin.client.request(`/api/admin/affiliates/${p.affiliate.id}`);
    expect(detail.body.partner).toMatchObject({
      status: 'SUSPENDED',
      statusReason: 'Incentivised traffic',
      statusMoves: ['ACTIVE', 'TERMINATED'],
    });
    expect(detail.body.partner.approvedAt).toBeTruthy();
    expect(
      detail.body.statusHistory.map((h: { fromStatus: string; toStatus: string }) => [
        h.fromStatus,
        h.toStatus,
      ]),
    ).toEqual([
      ['ACTIVE', 'SUSPENDED'],
      ['PENDING', 'ACTIVE'],
    ]);

    // Terminated is final
    await manager.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
      method: 'PATCH',
      json: { status: 'TERMINATED', reason: 'Fraud confirmed' },
    });
    const back = await manager.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
      method: 'PATCH',
      json: { status: 'ACTIVE', reason: 'Oops' },
    });
    expect(back.status).toBe(409);
  });

  it('needs affiliates.approve', async () => {
    const p = await partner('PENDING');
    const res = await analyst.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
      method: 'PATCH',
      json: { status: 'ACTIVE' },
    });
    expect(res.status).toBe(403);
  });

  it('approves several from the queue, reporting the ones that cannot move', async () => {
    const [x, y, active] = await Promise.all([partner('PENDING'), partner('PENDING'), partner('ACTIVE')]);
    const res = await manager.client.request('/api/admin/affiliates/batch', {
      json: {
        action: 'changeStatus',
        status: 'ACTIVE',
        affiliateIds: [x.affiliate.id, y.affiliate.id, active.affiliate.id],
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(2);
    expect(res.body.failed).toEqual([
      { affiliateId: active.affiliate.id, error: expect.stringMatching(/already/) },
    ]);
  });

  it('auto-approves sign-ups when turned on, and records it', async () => {
    expect(
      (
        await analyst.client.request('/api/admin/partner-settings', {
          method: 'PUT',
          json: { autoApprove: true },
        })
      ).status,
    ).toBe(403);
    const on = await admin.client.request('/api/admin/partner-settings', {
      method: 'PUT',
      json: { autoApprove: true },
    });
    expect(on.status).toBe(200);
    const email = uniqueEmail('auto');
    const c = new TestClient();
    const reg = await c.request('/api/auth/register', {
      json: { name: 'Auto Applicant', email, password: 'auto-approve-pass-1', ...(await signupFields()) },
    });
    expect(reg.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      include: { affiliates: { include: { statusChanges: true } } },
    });
    trackUser(user.id);
    expect(user.status).toBe('ACTIVE');
    expect(user.affiliates[0]?.approvedAt).toBeTruthy();
    expect(user.affiliates[0]?.statusChanges).toMatchObject([
      { fromStatus: 'PENDING', toStatus: 'ACTIVE', changedById: null },
    ]);
    expect((await c.signIn(email, 'auto-approve-pass-1')).status).toBe(200);
  });
});

describe('details, manager, tags and group (ADM-3..5)', () => {
  it('edits details, assigns a manager with history, tags and a group with its payment frequency', async () => {
    const p = await partner();
    const group = await prisma.partnerGroup.create({
      data: { name: `grp-${run}`, brandId: DEFAULT_BRAND_ID, paymentFrequency: 'WEEKLY' },
    });
    groups.push(group.id);
    const res = await admin.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
      method: 'PUT',
      json: {
        companyName: 'Acme Media Ltd',
        telegram: 'acme_media',
        phone: '+44 20 7946 0000',
        tags: ['VIP', 'vip', 'Crypto'],
        managerId: manager.user.id,
        groupId: group.id,
      },
    });
    expect(res.status).toBe(200);
    const detail = (await admin.client.request(`/api/admin/affiliates/${p.affiliate.id}`)).body;
    expect(detail.partner).toMatchObject({
      companyName: 'Acme Media Ltd',
      telegram: '@acme_media',
      phone: '+442079460000',
      tags: ['vip', 'crypto'],
      manager: { id: manager.user.id },
      group: { id: group.id },
      paymentFrequency: 'WEEKLY',
    });
    expect(detail.managerHistory).toMatchObject([{ from: null, to: manager.user.name }]);
    expect(detail.options.managers.map((m: { id: string }) => m.id)).toContain(manager.user.id);

    expect(
      (
        await admin.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
          method: 'PUT',
          json: { website: 'javascript:alert(1)' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await admin.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
          method: 'PUT',
          json: { managerId: p.user.id },
        })
      ).status,
    ).toBe(400);

    // Manager filter on the grid
    const mine = await admin.client.request(`/api/admin/affiliates?manager=${manager.user.id}&tag=vip`);
    expect(mine.body.rows.map((r: { id: string }) => r.id)).toContain(p.affiliate.id);
  });

  it('adds and removes a tag on several partners at once', async () => {
    const [x, y] = await Promise.all([partner(), partner()]);
    const ids = [x.affiliate.id, y.affiliate.id];
    const add = await admin.client.request('/api/admin/affiliates/batch', {
      json: { action: 'addTag', tag: 'Launch 26', affiliateIds: ids },
    });
    expect(add.body.changed).toBe(2);
    const rows = await prisma.affiliate.findMany({ where: { id: { in: ids } }, select: { tags: true } });
    expect(rows.every((r) => r.tags.includes('launch 26'))).toBe(true);
    const remove = await admin.client.request('/api/admin/affiliates/batch', {
      json: { action: 'removeTag', tag: 'launch 26', affiliateIds: ids },
    });
    expect(remove.body.changed).toBe(2);
    expect(
      (
        await admin.client.request('/api/admin/affiliates/batch', {
          json: { action: 'addTag', tag: '<b>', affiliateIds: ids },
        })
      ).status,
    ).toBe(400);
  });

  it('shows the partner’s activity', async () => {
    const p = await partner();
    await admin.client.request(`/api/admin/affiliates/${p.affiliate.id}`, {
      method: 'PUT',
      json: { companyName: 'Logged Co' },
    });
    const res = await admin.client.request(`/api/admin/affiliates/${p.affiliate.id}/activity`);
    expect(res.status).toBe(200);
    expect(res.body.activity.map((a: { action: string }) => a.action)).toContain('PARTNER_UPDATED');
  });
});

describe('saved views', () => {
  it('saves, lists and deletes the staff member’s own views only', async () => {
    const save = await analyst.client.request('/api/admin/saved-views', {
      json: { scope: 'partners', name: 'Pending VIPs', config: { status: 'PENDING', tag: 'vip' } },
    });
    expect(save.status).toBe(200);
    const list = await analyst.client.request('/api/admin/saved-views?scope=partners');
    const view = list.body.views.find((v: { name: string }) => v.name === 'Pending VIPs');
    expect(view.config).toEqual({ status: 'PENDING', tag: 'vip' });
    expect(
      (await admin.client.request(`/api/admin/saved-views?id=${view.id}`, { method: 'DELETE' })).status,
    ).toBe(404);
    expect(
      (await analyst.client.request(`/api/admin/saved-views?id=${view.id}`, { method: 'DELETE' })).status,
    ).toBe(200);
  });
});

describe('traders (ADM-7, TRK-13, EVT-9)', () => {
  it('lists a partner’s traders, moves one to another partner and takes a refund entered by hand', async () => {
    const [a, b] = await Promise.all([partner(), partner()]);
    const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
    const t = { externalId: `tr-${run}` };
    const click = await prisma.click.create({ data: { affiliateId: a.affiliate.id } });
    await ingestEvent(
      prisma,
      {
        type: 'SIGNUP',
        externalId: `su-${run}`,
        occurredAt: new Date(),
        trader: t,
        attribution: { clickId: click.id },
        raw: {},
      },
      ctx,
    );
    const buy = await ingestEvent(
      prisma,
      {
        type: 'PURCHASE',
        externalId: `o-${run}`,
        orderId: `o-${run}`,
        occurredAt: new Date(),
        trader: t,
        amountCents: 20_000,
        currency: 'USD',
        raw: {},
      },
      ctx,
    );
    expect(buy.status).toBe('PROCESSED');

    const list = await analyst.client.request(`/api/admin/traders?affiliateId=${a.affiliate.id}`);
    expect(list.status).toBe(200);
    expect(list.body.rows).toMatchObject([
      {
        externalId: t.externalId,
        method: 'COOKIE',
        purchases: 1,
        revenueCents: 20_000,
        partner: { id: a.affiliate.id },
      },
    ]);
    const id = list.body.rows[0].id;

    // Reassigning needs referrals.manage; entering events needs transactions.manage
    expect(
      (
        await analyst.client.request(`/api/admin/traders/${id}`, {
          json: { action: 'reassign', affiliateId: b.affiliate.id, reason: 'x y z' },
        })
      ).status,
    ).toBe(403);
    const move = await manager.client.request(`/api/admin/traders/${id}`, {
      json: { action: 'reassign', affiliateId: b.affiliate.id, reason: 'Introduced by partner B' },
    });
    expect(move.status).toBe(200);
    const detail = await analyst.client.request(`/api/admin/traders/${id}`);
    expect(detail.body.partner.id).toBe(b.affiliate.id);
    expect(detail.body.history[0]).toMatchObject({ method: 'MANUAL', reason: 'Introduced by partner B' });

    const refund = {
      action: 'event',
      type: 'REFUND',
      amount: 200,
      currency: 'usd',
      occurredAt: new Date().toISOString(),
      orderId: `o-${run}`,
      note: 'Refund the platform did not send',
    };
    expect((await manager.client.request(`/api/admin/traders/${id}`, { json: refund })).status).toBe(403);
    const entered = await finance.client.request(`/api/admin/traders/${id}`, { json: refund });
    expect(entered.status).toBe(201);
    expect(entered.body.status).toBe('PROCESSED');
    // The refund reverses the commission partner A earned
    const commissions = await prisma.commission.findMany({ where: { eventId: buy.eventId } });
    for (const c of commissions) {
      expect(c.affiliateId).toBe(a.affiliate.id);
      expect(c.reversedCents).toBe(c.amountCents);
    }
    const future = await finance.client.request(`/api/admin/traders/${id}`, {
      json: { ...refund, occurredAt: new Date(Date.now() + 86_400_000).toISOString() },
    });
    expect(future.status).toBe(400);
  });
});

describe('dashboards (ADM-9, PRT-1..3)', () => {
  it('gives staff programme KPIs, the period before, a daily series and the queues', async () => {
    const res = await analyst.client.request('/api/admin/dashboard?period=7d');
    expect(res.status).toBe(200);
    expect(res.body.series).toHaveLength(7);
    expect(res.body.kpis).toHaveProperty('epcCents');
    expect(res.body.previous).toHaveProperty('netRevenueCents');
    expect(res.body.queues).toHaveProperty('pendingApprovals');
    expect(res.body.period.key).toBe('7d');
  });

  it('gives the partner their own KPIs, links and manager', async () => {
    const p = await partner();
    await prisma.affiliate.update({ where: { id: p.affiliate.id }, data: { managerId: manager.user.id } });
    await prisma.user.update({ where: { id: manager.user.id }, data: { telegram: '@fb_manager' } });
    await prisma.click.createMany({
      data: [{ affiliateId: p.affiliate.id }, { affiliateId: p.affiliate.id }],
    });
    // The dashboard reads the daily totals, which the worker refreshes every few minutes
    await refreshDailyStats(prisma);
    const c = new TestClient();
    await c.signIn(p.email, p.password);
    const res = await c.request('/api/affiliate/dashboard?period=mtd');
    expect(res.status).toBe(200);
    expect(res.body.kpis.clicks).toBe(2);
    expect(res.body.defaultLink).toContain(`/r/${p.affiliate.referralCode}`);
    expect(res.body.manager).toMatchObject({ name: manager.user.name, telegram: '@fb_manager' });
    expect(res.body.manager).not.toHaveProperty('id');
  });
});

describe('the partner’s links, promo codes and settings (PRT-4, PRT-5, PRT-9)', () => {
  let p: Awaited<ReturnType<typeof partner>>;
  const c = new TestClient();
  beforeAll(async () => {
    p = await partner();
    await c.signIn(p.email, p.password);
  });

  it('makes short links that land only on allowed hosts, and switches them off', async () => {
    const links = await c.request('/api/affiliate/links');
    expect(links.status).toBe(200);
    expect(links.body.directLink).toContain(`fbp_ref=${p.affiliate.referralCode}`);
    const bad = await c.request('/api/affiliate/links', { json: { url: 'https://evil.test/' } });
    expect(bad.status).toBe(400);
    const made = await c.request('/api/affiliate/links', {
      json: { campaign: 'YouTube', s1: 'vid-1', name: 'Bio' },
    });
    expect(made.status).toBe(201);
    expect(made.body.url).toMatch(/\/s\/[A-Za-z0-9]{7}$/);
    const after = await c.request('/api/affiliate/links');
    const short = after.body.shortLinks.find((s: { id: string }) => s.id === made.body.id);
    expect(short).toMatchObject({
      name: 'Bio',
      isActive: true,
      campaign: { key: 'youtube' },
      params: { s1: 'vid-1' },
    });
    expect(
      (
        await c.request(`/api/affiliate/links/${made.body.id}`, {
          method: 'PATCH',
          json: { isActive: false },
        })
      ).status,
    ).toBe(200);

    // Another partner cannot touch it
    const other = await partner();
    const oc = new TestClient();
    await oc.signIn(other.email, other.password);
    expect(
      (
        await oc.request(`/api/affiliate/links/${made.body.id}`, {
          method: 'PATCH',
          json: { isActive: true },
        })
      ).status,
    ).toBe(404);
  });

  it('shows the partner’s promo codes with their state', async () => {
    const code = await prisma.coupon.create({
      data: {
        code: `P${run}`.toUpperCase(),
        discountType: 'PERCENTAGE',
        discountValue: 10,
        affiliateId: p.affiliate.id,
        createdBy: admin.user.id,
        expiresAt: new Date(Date.now() - 86_400_000),
      },
    });
    coupons.push(code.id);
    const res = await c.request('/api/affiliate/promo-codes');
    expect(res.status).toBe(200);
    expect(res.body.codes).toMatchObject([
      { code: code.code, state: 'EXPIRED', uses: 0, commissionCents: 0 },
    ]);
  });

  it('saves details and email choices, but not the email', async () => {
    const res = await c.request('/api/affiliate/account', {
      method: 'PUT',
      json: { companyName: 'Partner Co', country: 'gb', notifications: { program_news: false } },
    });
    expect(res.status).toBe(200);
    const me = (await c.request('/api/affiliate/account')).body;
    expect(me).toMatchObject({
      companyName: 'Partner Co',
      country: 'GB',
      notifications: { program_news: false },
    });
    expect(
      (await c.request('/api/affiliate/account', { method: 'PUT', json: { email: 'new@fb.test' } })).status,
    ).toBe(400);
    expect(
      (await c.request('/api/affiliate/profile', { method: 'PUT', json: { email: 'new@fb.test' } })).status,
    ).toBe(410);
  });
});
