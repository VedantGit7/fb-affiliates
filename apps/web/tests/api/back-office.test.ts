/**
 * Back-office depth against the running app (step 2.11): notes and tasks on partners (ADM-8),
 * the partner page's API tab (ADM-3), countries and regions with default plans and blocked
 * traders (SET-3), and bulk changes from the grid and from a CSV file (ADM-10).
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { ingestEvent } from '@fb/ingest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestApiKey, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let admin2: Staff;
let analyst: Staff;
let marketing: Staff;
const run = randomBytes(3).toString('hex');
const source = `bo_${run}`;
const plans: string[] = [];
const regions: string[] = [];
const jobIds: string[] = [];
// Rarely used countries, put back as they were afterwards
const BLOCKED = 'NU';
const IN_REGION = 'TK';

async function partner(country = 'DE') {
  const p = await createTestUser({ role: 'AFFILIATE', prefix: `bo-${run}` });
  const id = p.affiliate?.id as string;
  await prisma.affiliate.update({ where: { id }, data: { country } });
  return { ...p, id, referralCode: p.affiliate?.referralCode as string };
}

async function makePlan(name: string, cpaCents: number) {
  const res = await admin.client.request('/api/admin/plans', {
    json: { name: `${name} ${run}`, type: 'CPA', cpaCents, holdDays: 0 },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  plans.push(res.body.plan.id);
  return res.body.plan as { id: string; name: string };
}

beforeAll(async () => {
  [admin, admin2, analyst, marketing] = await Promise.all([
    signInStaff('super_admin'),
    signInStaff('super_admin'),
    signInStaff('analyst'),
    signInStaff('marketing'),
  ]);
});

afterAll(async () => {
  await prisma.countrySetting.deleteMany({
    where: { brandId: DEFAULT_BRAND_ID, country: { in: [BLOCKED, IN_REGION] } },
  });
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { platform: source } });
  await prisma.importJob.deleteMany({ where: { id: { in: jobIds } } });
  await prisma.commission.deleteMany({ where: { planId: { in: plans } } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.region.deleteMany({ where: { id: { in: regions } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.partnerGroup.deleteMany({ where: { name: `Group ${run}` } });
  await cleanup();
});

describe('notes (ADM-8)', () => {
  it('lets staff write, pin, edit their own and delete notes; partners and readers cannot write', async () => {
    const p = await partner();
    const url = `/api/admin/affiliates/${p.id}/notes`;
    const made = await admin.client.request(url, { json: { body: 'Prefers WhatsApp', pinned: false } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const second = await admin.client.request(url, { json: { body: 'VIP since May', pinned: true } });
    expect((await admin.client.request(url, { json: { body: '   ' } })).status).toBe(400);

    // Readers see notes but cannot write; partners reach none of it
    const read = await analyst.client.request(url);
    expect(read.status).toBe(200);
    expect(read.body.notes.map((n: { body: string }) => n.body)).toEqual([
      'VIP since May',
      'Prefers WhatsApp',
    ]);
    expect(read.body.can.write).toBe(false);
    expect((await analyst.client.request(url, { json: { body: 'x' } })).status).toBe(403);
    const asPartner = new TestClient();
    expect((await asPartner.signIn(p.email, p.password)).status).toBe(200);
    expect([401, 403]).toContain((await asPartner.request(url)).status);

    // Only the author changes the text; anyone who writes notes pins
    const noteUrl = `${url}/${made.body.note.id}`;
    expect(
      (await admin2.client.request(noteUrl, { method: 'PATCH', json: { body: 'changed' } })).status,
    ).toBe(403);
    expect((await admin2.client.request(noteUrl, { method: 'PATCH', json: { pinned: true } })).status).toBe(
      200,
    );
    const edited = await admin.client.request(noteUrl, { method: 'PATCH', json: { body: 'Prefers email' } });
    expect(edited.body.note).toMatchObject({ body: 'Prefers email', pinned: true });
    expect(edited.body.note.editedAt).not.toBeNull();

    // Deleting: the author or affiliates.manage, never marketing on someone else's note
    const otherUrl = `${url}/${second.body.note.id}`;
    expect((await marketing.client.request(otherUrl, { method: 'DELETE' })).status).toBe(403);
    expect((await admin2.client.request(otherUrl, { method: 'DELETE' })).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'partner.note_deleted', objectId: p.id } })).toBe(
      1,
    );
    expect((await admin.client.request(url)).body.notes).toHaveLength(1);
  });

  it('keeps notes and tasks to the data scope', async () => {
    const [manager, mine, theirs] = await Promise.all([
      signInStaff('affiliate_manager'),
      partner(),
      partner(),
    ]);
    await prisma.affiliate.update({ where: { id: mine.id }, data: { managerId: manager.user.id } });
    expect(
      (
        await admin.client.request('/api/admin/team', {
          method: 'PATCH',
          json: { id: manager.user.id, dataScope: 'ASSIGNED' },
        })
      ).status,
    ).toBe(200);
    expect((await manager.client.request(`/api/admin/affiliates/${mine.id}/notes`)).status).toBe(200);
    expect((await manager.client.request(`/api/admin/affiliates/${theirs.id}/notes`)).status).toBe(404);
    expect(
      (await manager.client.request(`/api/admin/affiliates/${theirs.id}/tasks`, { json: { title: 'x' } }))
        .status,
    ).toBe(404);
    // A task on their partner cannot go to staff who do not see that partner
    const task = await admin.client.request(`/api/admin/affiliates/${theirs.id}/tasks`, {
      json: { title: 'Not for the manager', assigneeId: manager.user.id },
    });
    expect(task.status).toBe(400);
    expect(task.body.error).toMatch(/can see this partner/);
    const ok = await admin.client.request(`/api/admin/affiliates/${theirs.id}/tasks`, {
      json: { title: `Hidden ${run}` },
    });
    expect(ok.status).toBe(201);
    const all = await manager.client.request('/api/admin/tasks?assignee=all');
    expect(all.body.tasks.some((t: { id: string }) => t.id === ok.body.task.id)).toBe(false);
    expect(
      (await manager.client.request(`/api/admin/tasks/${ok.body.task.id}`, { method: 'DELETE' })).status,
    ).toBe(404);
  });
});

describe('tasks (ADM-8)', () => {
  it('adds, lists, changes, completes, reopens and deletes tasks', async () => {
    const p = await partner();
    const base = `/api/admin/affiliates/${p.id}/tasks`;
    const due = new Date(Date.now() + 2 * 86_400_000);
    const bad = await admin.client.request(base, {
      json: { title: 'x', dueAt: due, remindAt: new Date(due.getTime() + 60_000) },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/before the due date/);
    expect((await admin.client.request(base, { json: { title: 'x', assigneeId: p.user.id } })).status).toBe(
      400,
    );
    expect((await analyst.client.request(base, { json: { title: 'x' } })).status).toBe(403);

    const made = await admin.client.request(base, {
      json: {
        title: `Send the May report ${run}`,
        details: 'With the new landing page',
        dueAt: due,
        remindAt: new Date(due.getTime() - 3_600_000),
        assigneeId: admin2.user.id,
      },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body.task.id;
    expect(made.body.task).toMatchObject({
      status: 'OPEN',
      overdue: false,
      assignee: { id: admin2.user.id },
      createdBy: { id: admin.user.id },
      partner: { id: p.id, code: p.referralCode },
    });

    // On the assignee's list, not on the maker's ("me" = given to me, or made by me for nobody)
    const mine = await admin2.client.request('/api/admin/tasks');
    expect(mine.body.tasks.map((t: { id: string }) => t.id)).toContain(id);
    expect(mine.body.counts.openMine).toBeGreaterThanOrEqual(1);
    expect(
      (await admin.client.request('/api/admin/tasks')).body.tasks.map((t: { id: string }) => t.id),
    ).not.toContain(id);
    expect(
      (await admin2.client.request('/api/admin/tasks?due=overdue')).body.tasks.map(
        (t: { id: string }) => t.id,
      ),
    ).not.toContain(id);
    expect(
      (await admin2.client.request('/api/admin/tasks?due=week')).body.tasks.map((t: { id: string }) => t.id),
    ).toContain(id);

    // Overdue once the due date passes; a new reminder time sends the reminder again
    await prisma.partnerTask.update({ where: { id }, data: { remindedAt: new Date() } });
    const moved = await admin2.client.request(`/api/admin/tasks/${id}`, {
      method: 'PATCH',
      json: { dueAt: new Date(Date.now() - 60_000), remindAt: new Date(Date.now() - 120_000) },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.task).toMatchObject({ overdue: true, remindedAt: null });
    const overdue = await admin2.client.request('/api/admin/tasks?due=overdue');
    expect(overdue.body.tasks.map((t: { id: string }) => t.id)).toContain(id);
    expect(overdue.body.counts.overdueMine).toBeGreaterThanOrEqual(1);
    expect((await admin2.client.request('/api/admin/dashboard')).body.queues.tasksDue).toBeGreaterThanOrEqual(
      1,
    );

    // Done by someone else, then reopened
    const done = await marketing.client.request(`/api/admin/tasks/${id}`, {
      method: 'PATCH',
      json: { status: 'DONE' },
    });
    expect(done.body.task).toMatchObject({
      status: 'DONE',
      overdue: false,
      completedBy: { id: marketing.user.id },
    });
    expect(
      (await admin2.client.request('/api/admin/tasks?status=DONE')).body.tasks.map(
        (t: { id: string }) => t.id,
      ),
    ).toContain(id);
    const reopened = await admin.client.request(`/api/admin/tasks/${id}`, {
      method: 'PATCH',
      json: { status: 'OPEN' },
    });
    expect(reopened.body.task).toMatchObject({ status: 'OPEN', completedAt: null, completedBy: null });

    // On the partner's Notes tab with who it can be given to
    const tab = await admin.client.request(`/api/admin/affiliates/${p.id}/notes`);
    expect(tab.body.tasks.map((t: { id: string }) => t.id)).toEqual([id]);
    expect(tab.body.staff.map((s: { id: string }) => s.id)).toEqual(
      expect.arrayContaining([admin.user.id, admin2.user.id]),
    );

    // Deleting: whoever made it, or affiliates.manage; audited
    expect((await marketing.client.request(`/api/admin/tasks/${id}`, { method: 'DELETE' })).status).toBe(403);
    expect((await admin.client.request(`/api/admin/tasks/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'partner.task_deleted', objectId: p.id } })).toBe(
      1,
    );
  });
});

describe('API tab (ADM-3)', () => {
  it('shows postbacks with delivery health and the account’s keys, and turns a key off', async () => {
    const p = await partner();
    await prisma.postback.create({
      data: {
        affiliateId: p.id,
        trigger: 'PURCHASE',
        urlTemplate: 'https://tracker.example/pb?cid={click_id}&token=secret123',
        secretEnc: 'x',
      },
    });
    await prisma.postbackDelivery.createMany({
      data: [
        {
          affiliateId: p.id,
          trigger: 'PURCHASE',
          status: 'SENT',
          method: 'GET',
          url: 'https://tracker.example/a',
        },
        {
          affiliateId: p.id,
          trigger: 'PURCHASE',
          status: 'SENT',
          method: 'GET',
          url: 'https://tracker.example/b',
        },
        {
          affiliateId: p.id,
          trigger: 'PURCHASE',
          status: 'FAILED',
          method: 'GET',
          url: 'https://tracker.example/c',
          responseCode: 500,
          attempts: 5,
        },
      ],
    });
    const key = await createTestApiKey(p.user.id);
    const res = await analyst.client.request(`/api/admin/affiliates/${p.id}/api`);
    expect(res.status).toBe(200);
    expect(res.body.deliveries).toMatchObject({ sent: 2, failed: 1 });
    expect(res.body.lastFailure).toMatchObject({ responseCode: 500, attempts: 5 });
    expect(res.body.postbacks[0]).toMatchObject({
      trigger: 'PURCHASE',
      host: 'tracker.example',
      isActive: true,
    });
    // The partner's own tokens in the query string are not shown
    expect(JSON.stringify(res.body)).not.toContain('secret123');
    expect(res.body.keys).toHaveLength(1);
    expect(res.body.can.revoke).toBe(false);
    const keyId = res.body.keys[0].id;
    expect(
      (await analyst.client.request(`/api/admin/affiliates/${p.id}/api?keyId=${keyId}`, { method: 'DELETE' }))
        .status,
    ).toBe(403);
    const off = await admin.client.request(`/api/admin/affiliates/${p.id}/api?keyId=${keyId}`, {
      method: 'DELETE',
    });
    expect(off.status).toBe(200);
    expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: keyId } })).isActive).toBe(false);
    expect(key).toBeTruthy();
  });
});

describe('countries and regions (SET-3)', () => {
  it('groups countries into regions, gives them default plans and blocks traders from a country', async () => {
    // Regions: settings.manage to change, names unique
    expect((await analyst.client.request('/api/admin/regions', { json: { name: 'x' } })).status).toBe(403);
    const made = await admin.client.request('/api/admin/regions', { json: { name: `Pacific ${run}` } });
    expect(made.status).toBe(201);
    const region = made.body.region;
    regions.push(region.id);
    expect(
      (await admin.client.request('/api/admin/regions', { json: { name: `pacific ${run}` } })).status,
    ).toBe(409);
    const renamed = await admin.client.request(`/api/admin/regions/${region.id}`, {
      method: 'PATCH',
      json: { name: `Oceania ${run}` },
    });
    expect(renamed.body.region.name).toBe(`Oceania ${run}`);

    // Countries: several at once, codes checked, audited
    expect(
      (
        await analyst.client.request('/api/admin/countries', {
          method: 'PATCH',
          json: { countries: ['TK'], tradersBlocked: true },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await admin.client.request('/api/admin/countries', {
          method: 'PATCH',
          json: { countries: ['XX'], tradersBlocked: true },
        })
      ).status,
    ).toBe(400);
    const put = await admin.client.request('/api/admin/countries', {
      method: 'PATCH',
      json: { countries: [IN_REGION, BLOCKED.toLowerCase()], regionId: region.id },
    });
    expect(put.body).toMatchObject({ ok: true, changed: 2 });
    expect(
      (
        await admin.client.request('/api/admin/countries', {
          method: 'PATCH',
          json: { countries: [BLOCKED], tradersBlocked: true },
        })
      ).status,
    ).toBe(200);
    expect(
      await prisma.auditLog.count({
        where: { action: 'countries.updated', createdAt: { gte: new Date(Date.now() - 60_000) } },
      }),
    ).toBeGreaterThanOrEqual(2);

    // A default plan for the region (plans.manage), shown on the page
    const plan = await makePlan('Oceania CPA', 4_321);
    const assigned = await admin.client.request('/api/admin/plan-assignments', {
      json: {
        planId: plan.id,
        target: 'region',
        targetId: region.id,
        effectiveFrom: new Date(Date.now() - 60_000),
      },
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(201);
    const list = await analyst.client.request('/api/admin/countries');
    expect(list.status).toBe(200);
    const tk = list.body.countries.find((c: { code: string }) => c.code === IN_REGION);
    const nu = list.body.countries.find((c: { code: string }) => c.code === BLOCKED);
    expect(tk).toMatchObject({ regionId: region.id, tradersBlocked: false });
    expect(nu).toMatchObject({ regionId: region.id, tradersBlocked: true });
    expect(list.body.regions.find((r: { id: string }) => r.id === region.id)).toMatchObject({
      countries: 2,
      defaultPlan: { planId: plan.id },
    });
    expect(list.body.can).toMatchObject({ manage: false });

    // A partner from a country in the region earns on the region's plan
    const p = await partner(IN_REGION);
    const ctx = { brandId: DEFAULT_BRAND_ID, source, connectorId: null, traderPlatform: source };
    const buy = async (traderCountry: string, n: number) => {
      const trader = { externalId: `tr-${run}-${n}`, country: traderCountry };
      await ingestEvent(
        prisma,
        {
          type: 'SIGNUP',
          externalId: `su-${run}-${n}`,
          occurredAt: new Date(),
          trader,
          attribution: { referralCode: p.referralCode },
          raw: {},
        },
        ctx,
      );
      const ev = await ingestEvent(
        prisma,
        {
          type: 'PURCHASE',
          externalId: `ord-${run}-${n}`,
          occurredAt: new Date(),
          trader,
          amountCents: 20_000,
          currency: 'USD',
          raw: {},
        },
        ctx,
      );
      expect(ev.status).toBe('PROCESSED');
      return prisma.commission.findMany({
        where: { affiliateId: p.id, event: { externalId: `ord-${run}-${n}` } },
      });
    };
    const earned = await buy('GB', 1);
    expect(earned.map((c) => [c.planId, c.amountCents])).toEqual([[plan.id, 4_321]]);
    // Traders from a blocked country earn nothing
    expect(await buy(BLOCKED, 2)).toHaveLength(0);

    // A region that has had a plan is kept for the history
    expect((await admin.client.request(`/api/admin/regions/${region.id}`, { method: 'DELETE' })).status).toBe(
      409,
    );
    const empty = await admin.client.request('/api/admin/regions', { json: { name: `Empty ${run}` } });
    regions.push(empty.body.region.id);
    expect(
      (await admin.client.request(`/api/admin/regions/${empty.body.region.id}`, { method: 'DELETE' })).status,
    ).toBe(200);
  });
});

describe('bulk changes (ADM-10)', () => {
  it('assigns a plan to several partners from the grid', async () => {
    const [a, b] = await Promise.all([partner(), partner()]);
    const plan = await makePlan('Bulk CPA', 1_500);
    const body = {
      action: 'assignPlan',
      affiliateIds: [a.id, b.id],
      planId: plan.id,
      effectiveFrom: new Date().toISOString(),
      appliesToExisting: false,
    };
    expect((await marketing.client.request('/api/admin/affiliates/batch', { json: body })).status).toBe(403);
    const res = await admin.client.request('/api/admin/affiliates/batch', { json: body });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.changed).toBe(2);
    expect(
      await prisma.planAssignment.count({ where: { planId: plan.id, affiliateId: { in: [a.id, b.id] } } }),
    ).toBe(2);
  });

  it('changes partners from a CSV file, checks it first, and undoes it', async () => {
    const [a, b] = await Promise.all([partner('DE'), partner('DE')]);
    await prisma.affiliate.update({ where: { id: a.id }, data: { tags: ['old'] } });
    const group = await prisma.partnerGroup.create({
      data: { brandId: DEFAULT_BRAND_ID, name: `Group ${run}` },
    });
    const plan = await makePlan('CSV CPA', 2_000);
    const file = [
      'partner,manager,group,add_tags,remove_tags,country,plan,effective_date,applies_to_existing',
      `${a.referralCode},,Group ${run},vip;latam,old,BR,${plan.name},,yes`,
      `${b.email},none,,,,,,,`,
      `${b.referralCode},nobody@example.com,,,,,,,`,
      'NOSUCHCODE,,,,,,,,',
    ].join('\n');
    const send = (dryRun: boolean) =>
      admin.client.request('/api/admin/data/imports', {
        json: { kind: 'PARTNER_CHANGES', fileName: 'changes.csv', csv: file, dryRun, options: {} },
      });
    const check = await send(true);
    expect(check.status, JSON.stringify(check.body)).toBe(200);
    expect(check.body.report.counts).toMatchObject({ updated: 1, skipped: 1, failed: 2 });
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: a.id } })).tags).toEqual(['old']);

    const done = await send(false);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    jobIds.push(done.body.report.jobId);
    const after = await prisma.affiliate.findUniqueOrThrow({ where: { id: a.id } });
    expect(after).toMatchObject({ partnerGroupId: group.id, country: 'BR' });
    expect([...after.tags].sort()).toEqual(['latam', 'vip']);
    const assignment = await prisma.planAssignment.findFirstOrThrow({
      where: { planId: plan.id, affiliateId: a.id },
    });
    expect(assignment.appliesToExisting).toBe(true);

    const undo = await admin.client.request(`/api/admin/data/imports/${done.body.report.jobId}/undo`, {
      json: {},
    });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    const back = await prisma.affiliate.findUniqueOrThrow({ where: { id: a.id } });
    expect(back).toMatchObject({ partnerGroupId: null, country: 'DE', tags: ['old'] });
    expect(await prisma.planAssignment.count({ where: { id: assignment.id } })).toBe(0);
  });
});
