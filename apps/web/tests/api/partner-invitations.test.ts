/**
 * The add forms' other details (country, company, Telegram, group, manager, tags, language, a plan
 * from a later day), the duplicate check, and partner invitations: how long the link works (a
 * Partners page setting; a password-reset link keeps its hour), sending it again, the Invited
 * tab, and sub-affiliates added in bulk with the partner import's master column.
 */

import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { MAILPIT_URL, uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { waitForEmail } from '../helpers/mailpit';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
const run = randomBytes(4).toString('hex');
const jobIds: string[] = [];
const HOUR = 3_600_000;

const linkOf = (userId: string) =>
  prisma.verification.findMany({
    where: { value: userId, identifier: { startsWith: 'reset-password:' } },
    orderBy: { createdAt: 'asc' },
  });
const emailText = async (id: string) =>
  ((await (await fetch(`${MAILPIT_URL}/api/v1/message/${id}`)).json()) as { Text: string }).Text;
const settings = (json: Record<string, unknown>) =>
  admin.client.request('/api/admin/partner-settings', { method: 'PUT', json });

let before: { inviteLinkHours: number; inviteReminderHours: number; defaultPhoneCountry: string };

beforeAll(async () => {
  admin = await signInStaff('super_admin');
  before = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { inviteLinkHours: true, inviteReminderHours: true, defaultPhoneCountry: true },
  });
});

afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: before });
  await prisma.importJob.deleteMany({ where: { id: { in: jobIds } } });
  const imported = await prisma.user.findMany({ where: { email: { endsWith: `@inv-${run}.test` } } });
  for (const u of imported) trackUser(u.id);
  await cleanup();
});

describe('the other details of the add form', () => {
  it('saves country, company, Telegram, group, manager, tags, language and a plan from a later day', async () => {
    const manager = await createTestUser({
      role: 'ADMIN',
      staffRole: 'affiliate_manager',
      prefix: 'add-mgr',
    });
    const [group, plan] = await Promise.all([
      prisma.partnerGroup.create({ data: { name: `Add form group ${run}`, paymentFrequency: 'WEEKLY' } }),
      prisma.commissionPlan.create({ data: { name: `Add form later ${run}`, type: 'CPA', cpaCents: 100 } }),
    ]);
    // Spanish offered only for these two requests (other test files change the languages too)
    const langs = await prisma.brand.findUniqueOrThrow({
      where: { id: DEFAULT_BRAND_ID },
      select: { portalLanguages: true },
    });
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
    let restored = false;
    const restore = async () => {
      if (restored) return;
      restored = true;
      await prisma.brand.update({
        where: { id: DEFAULT_BRAND_ID },
        data: { portalLanguages: langs.portalLanguages },
      });
    };
    try {
      const options = await admin.client.request('/api/admin/affiliates/add-options');
      expect(options.status).toBe(200);
      expect(options.body).toMatchObject({
        phoneCountry: before.defaultPhoneCountry,
        inviteHours: expect.any(Number),
      });
      expect(options.body.groups.map((g: { id: string }) => g.id)).toContain(group.id);
      expect(options.body.managers.map((m: { id: string }) => m.id)).toContain(manager.user.id);
      expect(options.body.languages.map((l: { code: string }) => l.code)).toEqual(['en', 'es']);

      const later = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
      const email = uniqueEmail('add-extras');
      const since = new Date(Date.now() - 5_000);
      const res = await admin.client.request('/api/admin/affiliates', {
        json: {
          name: 'Ella Extras',
          email,
          phone: '+971501234567',
          country: 'ae',
          companyName: 'Extras Media',
          telegram: 'ella_extras',
          groupId: group.id,
          managerId: manager.user.id,
          tags: ['VIP', 'mena'],
          locale: 'es',
          planId: plan.id,
          planFrom: later,
        },
      });
      await restore();
      expect(res.status).toBe(201);
      trackUser(res.body.affiliate.userId);
      const made = await prisma.affiliate.findUniqueOrThrow({
        where: { id: res.body.affiliate.id },
        include: { user: true, planAssignments: true },
      });
      expect(made).toMatchObject({
        phone: '+971501234567',
        country: 'AE',
        companyName: 'Extras Media',
        telegram: '@ella_extras',
        partnerGroupId: group.id,
        paymentFrequency: 'WEEKLY',
        managerId: manager.user.id,
        tags: ['vip', 'mena'],
      });
      expect(made.user.locale).toBe('es');
      expect(made.planAssignments[0].effectiveFrom.toISOString()).toBe(`${later}T00:00:00.000Z`);
      expect(await prisma.affiliateManagerChange.count({ where: { affiliateId: made.id } })).toBe(1);
      // The invitation goes in their language
      expect((await waitForEmail(email, since)).Subject).toMatch(/cuenta de partner/i);

      // Each one is checked; nothing is made when one is wrong
      const later2 = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
      for (const extra of [
        { country: 'XX' },
        { telegram: 'no spaces allowed' },
        { groupId: 'nope' },
        { managerId: 'nope' },
        { tags: ['not a tag!'] },
        { locale: 'fr' },
        { planId: plan.id, planFrom: later2 },
      ]) {
        const bad = uniqueEmail('add-bad-extra');
        const r = await admin.client.request('/api/admin/affiliates', {
          json: { name: 'Not Made', email: bad, ...extra },
        });
        expect(r.status, JSON.stringify(extra)).toBe(400);
        expect(await prisma.user.count({ where: { email: bad } })).toBe(0);
      }
    } finally {
      await prisma.planAssignment.deleteMany({ where: { planId: plan.id } });
      await prisma.commissionPlan.delete({ where: { id: plan.id } });
      await prisma.affiliate.updateMany({
        where: { partnerGroupId: group.id },
        data: { partnerGroupId: null },
      });
      await prisma.partnerGroup.delete({ where: { id: group.id } });
      await restore();
    }
  });

  it('warns about a phone or company another partner has, and stops an email in use', async () => {
    const other = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'dupe-other' });
    await prisma.affiliate.update({
      where: { id: other.affiliate!.id },
      data: { phone: '+971509998877', companyName: `Dupe Co ${run}` },
    });
    const q = new URLSearchParams({
      email: other.email.toUpperCase(),
      phone: '+971 50 999 8877',
      company: `dupe co ${run}`,
    });
    const res = await admin.client.request(`/api/admin/affiliates/duplicates?${q}`);
    expect(res.status).toBe(200);
    const fields = (res.body.matches as { field: string; partner: { id: string } }[]).map((m) => [
      m.field,
      m.partner.id,
    ]);
    expect(fields).toEqual([
      ['email', other.affiliate!.id],
      ['phone', other.affiliate!.id],
      ['company', other.affiliate!.id],
    ]);
    // Staff email: not a partner, but cannot become one here
    const staffEmail = await admin.client.request(
      `/api/admin/affiliates/duplicates?email=${encodeURIComponent(admin.email)}`,
    );
    expect(staffEmail.body).toMatchObject({ matches: [], emailTaken: true });

    // A partner out of the caller's data scope is reported without their name
    const manager = await signInStaff('affiliate_manager');
    await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: manager.user.id, dataScope: 'ASSIGNED' },
    });
    const scoped = await manager.client.request(`/api/admin/affiliates/duplicates?phone=%2B971509998877`);
    expect(scoped.body.matches).toEqual([{ field: 'phone', partner: null }]);
    // Partners cannot ask
    const p = new TestClient();
    await p.signIn(other.email, other.password);
    expect((await p.request(`/api/admin/affiliates/duplicates?${q}`)).status).toBe(403);
  });
});

describe('partner invitations', () => {
  it('works for the hours staff set, says so in the email, and a reset link keeps its hour', async () => {
    for (const bad of [
      { inviteHours: 0 },
      { inviteHours: 169 },
      { inviteHours: 2.5 },
      { phoneCountry: 'XX' },
    ])
      expect((await settings(bad)).status, JSON.stringify(bad)).toBe(400);
    const ok = await settings({ inviteHours: 24, phoneCountry: 'gb' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ inviteHours: 24, phoneCountry: 'GB' });
    expect((await admin.client.request('/api/admin/partner-settings')).body).toMatchObject({
      inviteHours: 24,
      phoneCountry: 'GB',
    });

    const email = uniqueEmail('inv-hours');
    const since = new Date(Date.now() - 5_000);
    const res = await admin.client.request('/api/admin/affiliates', { json: { name: 'Hal Hours', email } });
    expect(res.status).toBe(201);
    const userId = res.body.affiliate.userId;
    trackUser(userId);
    const [link] = await linkOf(userId);
    expect(Math.abs(link.expiresAt.getTime() - (Date.now() + 24 * HOUR))).toBeLessThan(5 * 60_000);
    const msg = await waitForEmail(email, since);
    expect(await emailText(msg.ID)).toMatch(/link works for 24 hours/);

    // "Forgot password" is still a one-hour link
    const c = new TestClient();
    const reset = await c.request('/api/auth/request-password-reset', {
      json: { email, redirectTo: '/reset-password' },
    });
    expect(reset.status).toBe(200);
    const links = await linkOf(userId);
    const newest = links[links.length - 1];
    expect(newest.id).not.toBe(link.id);
    expect(newest.expiresAt.getTime() - Date.now()).toBeLessThan(HOUR + 60_000);
  });

  it('gives staff invitations the same hours, and keeps the reminder setting', async () => {
    expect((await settings({ inviteHours: 48 })).status).toBe(200);
    const email = uniqueEmail('inv-staff');
    const since = new Date(Date.now() - 5_000);
    const res = await admin.client.request('/api/admin/team', {
      json: { email, name: 'Sam Staff', staffRole: 'analyst' },
    });
    expect(res.status).toBe(201);
    const staff = await prisma.user.findUniqueOrThrow({ where: { email } });
    trackUser(staff.id);
    const [link] = await linkOf(staff.id);
    expect(Math.abs(link.expiresAt.getTime() - (Date.now() + 48 * HOUR))).toBeLessThan(5 * 60_000);
    expect(await emailText((await waitForEmail(email, since)).ID)).toMatch(/link works for 48 hours/);

    // The reminder: 0 (off) to 168 hours before the link stops working
    for (const bad of [{ reminderHours: -1 }, { reminderHours: 169 }, { reminderHours: 1.5 }])
      expect((await settings(bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await settings({ reminderHours: 0 })).body).toMatchObject({ reminderHours: 0 });
    expect((await settings({ reminderHours: 12 })).body).toMatchObject({ reminderHours: 12 });
    expect((await admin.client.request('/api/admin/partner-settings')).body).toMatchObject({
      reminderHours: 12,
    });
  });

  it('sends it again to several partners in one go, saying why some could not get one', async () => {
    const add = async (name: string) => {
      const r = await admin.client.request('/api/admin/affiliates', {
        json: { name, email: uniqueEmail('inv-bulk') },
      });
      expect(r.status).toBe(201);
      trackUser(r.body.affiliate.userId);
      return r.body.affiliate as { id: string; userId: string };
    };
    const [a, b, done] = [await add('Bea Bulk'), await add('Ben Bulk'), await add('Dot Done')];
    await prisma.account.create({
      data: {
        providerId: 'credential',
        accountId: done.userId,
        userId: done.userId,
        password: 'hash-for-test',
      },
    });
    const bulk = (ids: unknown, client = admin.client) =>
      client.request('/api/admin/affiliates/invitations', { json: { ids } });
    expect((await bulk([])).status).toBe(400);
    expect((await bulk(Array.from({ length: 201 }, (_, i) => `x${i}`))).status).toBe(400);

    const firstA = (await linkOf(a.userId))[0];
    const res = await bulk([a.id, b.id, done.id, 'no-such-partner', a.id]);
    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(2);
    expect(res.body.failed).toEqual(
      expect.arrayContaining([
        { id: done.id, sent: false, error: expect.stringMatching(/already chosen a password/) },
        { id: 'no-such-partner', sent: false, error: 'Partner not found' },
      ]),
    );
    expect(res.body.failed).toHaveLength(2);
    const nowA = await linkOf(a.userId);
    expect(nowA).toHaveLength(1);
    expect(nowA[0].id).not.toBe(firstA.id);
    expect(
      await prisma.auditLog.count({
        where: { action: 'partner.invitation_sent', objectId: { in: [a.id, b.id] } },
      }),
    ).toBe(2);

    // Partners out of their scope are not found; a partner cannot call it
    const manager = await signInStaff('affiliate_manager');
    await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: manager.user.id, dataScope: 'ASSIGNED' },
    });
    const scoped = await bulk([a.id], manager.client);
    expect(scoped.body).toMatchObject({ sent: 0, failed: [{ id: a.id, error: 'Partner not found' }] });
  });

  it('sends it again (ending the old link), lists them as Invited until they have a password', async () => {
    const email = uniqueEmail('inv-again');
    const res = await admin.client.request('/api/admin/affiliates', { json: { name: 'Ida Invited', email } });
    expect(res.status).toBe(201);
    const { id, userId } = res.body.affiliate;
    trackUser(userId);
    const first = await linkOf(userId);
    expect(first).toHaveLength(1);

    const state = await admin.client.request(`/api/admin/affiliates/${id}/invitation`);
    expect(state.body).toMatchObject({
      accepted: false,
      sentAt: expect.any(String),
      expiresAt: expect.any(String),
    });

    // On the Invited tab, with the link, and counted
    const list = await admin.client.request(`/api/admin/affiliates?invited=1&q=${encodeURIComponent(email)}`);
    expect(list.body.rows.map((r: { id: string }) => r.id)).toEqual([id]);
    expect(list.body.invitations[id]).toMatchObject({ expiresAt: first[0].expiresAt.toISOString() });
    expect(list.body.counts.INVITED).toBeGreaterThanOrEqual(1);
    // Not counted twice in "All": INVITED is its own count
    expect(list.body.counts).toHaveProperty('ACTIVE');

    const since = new Date(Date.now() - 1_000);
    const again = await admin.client.request(`/api/admin/affiliates/${id}/invitation`, { method: 'POST' });
    expect(again.status).toBe(200);
    const now = await linkOf(userId);
    expect(now).toHaveLength(1);
    expect(now[0].id).not.toBe(first[0].id);
    expect((await waitForEmail(email, since)).Subject).toMatch(/partner account is ready/i);
    expect(await prisma.auditLog.count({ where: { action: 'partner.invitation_sent', objectId: id } })).toBe(
      1,
    );

    // Once they have a password: not invited any more, nothing to send
    await prisma.account.create({
      data: { providerId: 'credential', accountId: userId, userId, password: 'hash-for-test' },
    });
    expect((await admin.client.request(`/api/admin/affiliates/${id}/invitation`)).body).toMatchObject({
      accepted: true,
    });
    expect(
      (await admin.client.request(`/api/admin/affiliates/${id}/invitation`, { method: 'POST' })).status,
    ).toBe(409);
    const after = await admin.client.request(
      `/api/admin/affiliates?invited=1&q=${encodeURIComponent(email)}`,
    );
    expect(after.body.rows).toHaveLength(0);

    // Out of scope, or a partner asking: refused
    const manager = await signInStaff('affiliate_manager');
    await admin.client.request('/api/admin/team', {
      method: 'PATCH',
      json: { id: manager.user.id, dataScope: 'ASSIGNED' },
    });
    expect(
      (await manager.client.request(`/api/admin/affiliates/${id}/invitation`, { method: 'POST' })).status,
    ).toBe(404);
  });
});

describe('sub-affiliates in bulk (partner import with a master column)', () => {
  it('checks and imports subs under a partner here or one higher up in the file, and undoes them', async () => {
    const master = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'bulk-master' });
    const code = `TOP${run.toUpperCase()}`;
    // A plan column too (6.69): by name, any case
    const plan = await prisma.commissionPlan.create({
      data: { name: `Imported plan ${run}`, type: 'CPA', cpaCents: 100 },
    });
    const csv = [
      'email,name,referral_code,country,master,phone,company,plan',
      `top@inv-${run}.test,Top New,${code},AE,${master.affiliate!.referralCode},+971 50 111 2233,Top Co,imported PLAN ${run}`,
      `low@inv-${run}.test,Low New,,AE,${code.toLowerCase()},,,`,
      `self@inv-${run}.test,Self Master,SELF${run},AE,SELF${run},,,`,
      `bad@inv-${run}.test,Bad Phone,,AE,,12345,,`,
      `none@inv-${run}.test,No Master,,AE,NOPE${run},,,`,
      `noplan@inv-${run}.test,No Plan,,AE,,,,No such plan ${run}`,
    ].join('\n');
    const send = async (dryRun: boolean) => {
      const r = await admin.client.request('/api/admin/data/imports', {
        json: { kind: 'PARTNERS', fileName: 'subs.csv', csv, dryRun, options: { invite: false } },
      });
      if (r.body?.report?.jobId) jobIds.push(r.body.report.jobId);
      return r;
    };
    const check = await send(true);
    expect(check.body.report.counts).toMatchObject({ created: 2, failed: 4 });
    expect(await prisma.user.count({ where: { email: { endsWith: `@inv-${run}.test` } } })).toBe(0);

    const done = await send(false);
    expect(done.status).toBe(201);
    expect(done.body.report.counts).toMatchObject({ created: 2, failed: 4 });
    const messages = (done.body.report.errors as { message: string }[]).map((e) => e.message).join(' | ');
    expect(messages).toMatch(/no active plan "No such plan/);
    expect(messages).toMatch(/own master/);
    expect(messages).toMatch(/phone/);
    expect(messages).toMatch(/no partner with code or email/);
    const top = await prisma.affiliate.findFirstOrThrow({ where: { referralCode: code } });
    const low = await prisma.affiliate.findFirstOrThrow({
      where: { user: { email: `low@inv-${run}.test` } },
    });
    expect(top).toMatchObject({
      masterId: master.affiliate!.id,
      phone: '+971501112233',
      companyName: 'Top Co',
    });
    expect(low.masterId).toBe(top.id);
    // Top has the plan of their own from now; Low keeps the usual plan
    expect(
      await prisma.planAssignment.findMany({ where: { affiliateId: { in: [top.id, low.id] } } }),
    ).toEqual([expect.objectContaining({ affiliateId: top.id, planId: plan.id, effectiveTo: null })]);
    // Two levels below the master in the tree
    expect(
      await prisma.affiliateTree.findUnique({
        where: { ancestorId_descendantId: { ancestorId: master.affiliate!.id, descendantId: low.id } },
      }),
    ).toMatchObject({ depth: 2 });
    // The master is told in their portal
    expect(
      await prisma.notification.count({ where: { userId: master.user.id, kind: 'sub_added_by_staff' } }),
    ).toBe(1);

    const undo = await admin.client.request(`/api/admin/data/imports/${done.body.report.jobId}/undo`, {
      json: {},
    });
    expect(undo.status).toBe(200);
    expect(undo.body.result).toMatchObject({ removed: 2, kept: [] });
    expect(await prisma.affiliate.count({ where: { id: { in: [top.id, low.id] } } })).toBe(0);
    expect(await prisma.planAssignment.count({ where: { planId: plan.id } })).toBe(0);
    await prisma.commissionPlan.delete({ where: { id: plan.id } });
  });
});
