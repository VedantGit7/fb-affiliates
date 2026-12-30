/**
 * Staff add a new person as a sub-affiliate under a master in one step (Partners → Add
 * sub-affiliate; a partner's Sub-affiliates tab → Add a sub), and the partner search behind the
 * master picker (/api/admin/affiliates/lookup). Also the optional phone and plan of the add forms,
 * and that binary placement keeps to the staff member's data scope.
 */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { waitForEmail } from '../helpers/mailpit';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let master: Awaited<ReturnType<typeof createTestUser>>;

const idOf = (p: Awaited<ReturnType<typeof createTestUser>>) => p.affiliate!.id;

beforeAll(async () => {
  admin = await signInStaff('super_admin');
  master = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'sub-master' });
});

afterAll(async () => {
  await cleanup();
});

describe('adding a sub-affiliate under a master', () => {
  it('creates an active partner under the master in one step, invites them and tells the master', async () => {
    const email = uniqueEmail('staff-sub');
    const since = new Date(Date.now() - 5_000);
    await prisma.user.update({ where: { id: master.user.id }, data: { locale: 'es' } });
    const langs = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['en', 'es'] } });
    const res = await admin.client.request('/api/admin/affiliates', {
      json: { name: 'Sam Sub', email, masterId: idOf(master) },
    });
    await prisma.brand.update({
      where: { id: DEFAULT_BRAND_ID },
      data: { portalLanguages: langs.portalLanguages },
    });
    expect(res.status).toBe(201);
    trackUser(res.body.affiliate.userId);
    expect(res.body).toMatchObject({ invited: true, affiliate: { master: master.affiliate!.referralCode } });

    const sub = await prisma.affiliate.findUniqueOrThrow({ where: { id: res.body.affiliate.id } });
    expect(sub).toMatchObject({ status: 'ACTIVE', masterId: idOf(master), joinedVia: 'STAFF' });
    expect(sub.masterSince).not.toBeNull();
    // In the tree (the closure table the overrides read), one level below the master
    expect(
      await prisma.affiliateTree.findUnique({
        where: { ancestorId_descendantId: { ancestorId: idOf(master), descendantId: sub.id } },
      }),
    ).toMatchObject({ depth: 1 });
    // Master history and the audit log say who did it
    expect(await prisma.affiliateMasterChange.findFirst({ where: { affiliateId: sub.id } })).toMatchObject({
      fromMasterId: null,
      toMasterId: idOf(master),
      reason: 'Added by staff',
      changedById: admin.user.id,
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'partner.created', objectId: sub.id },
    });
    expect(audit.payload).toMatchObject({ master: idOf(master) });

    // The master's notice, in their own language, and no email to the master
    const notice = await prisma.notification.findFirstOrThrow({
      where: { userId: master.user.id, kind: 'sub_added_by_staff' },
    });
    expect(notice).toMatchObject({
      title: 'Sam Sub se ha añadido como tu subafiliado',
      category: 'account',
      url: '/affiliate/subs',
    });
    expect(
      await prisma.emailMessage.count({ where: { toEmail: master.email, createdAt: { gte: since } } }),
    ).toBe(0);

    // The new partner is invited to choose a password, as with "Add a partner"
    expect((await waitForEmail(email, since)).Subject).toMatch(/partner account is ready/i);

    // The master sees them on their own Sub-affiliates page
    const c = new TestClient();
    expect((await c.signIn(master.email, master.password)).status).toBe(200);
    const mine = await c.request('/api/affiliate/subs');
    expect(mine.status).toBe(200);
    expect(mine.body.subs.map((s: { id: string }) => s.id)).toContain(sub.id);
    expect(mine.body.subs.find((s: { id: string }) => s.id === sub.id)).toMatchObject({ joinedVia: 'STAFF' });
  });

  it('takes a master of any status, and refuses one that does not exist (nothing is made)', async () => {
    const suspended = await createTestUser({
      role: 'AFFILIATE',
      status: 'SUSPENDED',
      prefix: 'sub-master-s',
    });
    const ok = await admin.client.request('/api/admin/affiliates', {
      json: { name: 'Under Suspended', email: uniqueEmail('staff-sub-s'), masterId: idOf(suspended) },
    });
    expect(ok.status).toBe(201);
    trackUser(ok.body.affiliate.userId);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: ok.body.affiliate.id } })).masterId).toBe(
      idOf(suspended),
    );

    const email = uniqueEmail('staff-sub-x');
    const bad = await admin.client.request('/api/admin/affiliates', {
      json: { name: 'Nobody', email, masterId: 'no-such-partner' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Choose a master from the list');
    expect(await prisma.user.count({ where: { email } })).toBe(0);
  });

  it('still adds a plain partner without a master', async () => {
    const res = await admin.client.request('/api/admin/affiliates', {
      json: { name: 'No Master', email: uniqueEmail('staff-plain') },
    });
    expect(res.status).toBe(201);
    trackUser(res.body.affiliate.userId);
    expect(res.body.affiliate.master).toBeNull();
    expect(
      (await prisma.affiliate.findUniqueOrThrow({ where: { id: res.body.affiliate.id } })).masterId,
    ).toBeNull();
  });
});

describe('phone and commission plan when staff add a partner', () => {
  it('saves the phone and a plan of their own from now, and refuses a bad phone or an inactive plan', async () => {
    const [plan, archived] = await Promise.all([
      prisma.commissionPlan.create({ data: { name: `Add form ${Date.now()}`, type: 'CPA', cpaCents: 100 } }),
      prisma.commissionPlan.create({
        data: { name: `Add form old ${Date.now()}`, type: 'CPA', cpaCents: 100, status: 'ARCHIVED' },
      }),
    ]);
    try {
      const email = uniqueEmail('staff-phone-plan');
      const res = await admin.client.request('/api/admin/affiliates', {
        json: { name: 'Pia Phone', email, phone: '+44 7946 000000', planId: plan.id, masterId: idOf(master) },
      });
      expect(res.status).toBe(201);
      trackUser(res.body.affiliate.userId);
      expect(res.body.affiliate).toMatchObject({
        phone: '+447946000000',
        plan: { id: plan.id, name: plan.name },
      });
      const made = await prisma.affiliate.findUniqueOrThrow({
        where: { id: res.body.affiliate.id },
        include: { planAssignments: true },
      });
      expect(made.phone).toBe('+447946000000');
      expect(made.planAssignments).toHaveLength(1);
      expect(made.planAssignments[0]).toMatchObject({
        planId: plan.id,
        effectiveTo: null,
        appliesToExisting: false,
        createdById: admin.user.id,
      });
      expect(made.planAssignments[0].effectiveFrom.getTime()).toBeLessThanOrEqual(Date.now());
      const audit = await prisma.auditLog.findFirst({
        where: { action: 'partner.created', objectId: made.id },
      });
      expect(audit?.payload).toMatchObject({ phone: '+447946000000', plan: plan.id });

      // Not a phone number, or not an active plan: refused and nothing is made
      for (const extra of [
        { phone: '12345' },
        { phone: 'call me' },
        { planId: archived.id },
        { planId: 'nope' },
      ]) {
        const bad = uniqueEmail('staff-bad-extra');
        const r = await admin.client.request('/api/admin/affiliates', {
          json: { name: 'Not Made', email: bad, ...extra },
        });
        expect(r.status).toBe(400);
        expect(await prisma.user.count({ where: { email: bad } })).toBe(0);
      }
      // Both are optional
      const plain = await admin.client.request('/api/admin/affiliates', {
        json: { name: 'No Extras', email: uniqueEmail('staff-no-extras') },
      });
      expect(plain.status).toBe(201);
      trackUser(plain.body.affiliate.userId);
      expect(plain.body.affiliate).toMatchObject({ phone: null, plan: null });
      expect(await prisma.planAssignment.count({ where: { affiliateId: plain.body.affiliate.id } })).toBe(0);
    } finally {
      await prisma.planAssignment.deleteMany({ where: { planId: { in: [plan.id, archived.id] } } });
      await prisma.commissionPlan.deleteMany({ where: { id: { in: [plan.id, archived.id] } } });
    }
  });
});

describe('the partner search behind the master picker', () => {
  it('finds partners of every status by name, email or code, and can leave one out', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', status: 'SUSPENDED', prefix: 'picker-find' });
    const code = p.affiliate!.referralCode;
    const find = async (q: string, exclude?: string) => {
      const res = await admin.client.request(
        `/api/admin/affiliates/lookup?q=${encodeURIComponent(q)}${exclude ? `&exclude=${exclude}` : ''}`,
      );
      expect(res.status).toBe(200);
      return res.body.partners as { id: string; status: string; referralCode: string; email: string }[];
    };
    expect((await find(code)).find((r) => r.id === idOf(p))).toMatchObject({
      status: 'SUSPENDED',
      referralCode: code,
      email: p.email,
    });
    expect((await find(p.email.toUpperCase())).map((r) => r.id)).toContain(idOf(p));
    expect((await find(code, idOf(p))).map((r) => r.id)).not.toContain(idOf(p));
    // Empty: the newest partners, at most 20
    const newest = await find('');
    expect(newest.length).toBeGreaterThan(0);
    expect(newest.length).toBeLessThanOrEqual(20);
  });

  it('keeps to the staff member’s data scope, for the search and for the master chosen', async () => {
    const manager = await signInStaff('affiliate_manager');
    const [mine, theirs] = await Promise.all([
      createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'picker-mine' }),
      createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'picker-theirs' }),
    ]);
    await prisma.affiliate.update({ where: { id: idOf(mine) }, data: { managerId: manager.user.id } });
    expect(
      (
        await admin.client.request('/api/admin/team', {
          method: 'PATCH',
          json: { id: manager.user.id, dataScope: 'ASSIGNED' },
        })
      ).status,
    ).toBe(200);

    const seen = await manager.client.request('/api/admin/affiliates/lookup?q=picker-');
    const ids = (seen.body.partners as { id: string }[]).map((r) => r.id);
    expect(ids).toContain(idOf(mine));
    expect(ids).not.toContain(idOf(theirs));

    const email = uniqueEmail('staff-sub-scope');
    const refused = await manager.client.request('/api/admin/affiliates', {
      json: { name: 'Out Of Scope', email, masterId: idOf(theirs) },
    });
    expect(refused.status).toBe(400);
    expect(await prisma.user.count({ where: { email } })).toBe(0);

    // Binary placement: only under a partner in scope (the "Under" list shows only those)
    const placeOut = await manager.client.request(`/api/admin/affiliates/${idOf(mine)}/binary`, {
      method: 'PUT',
      json: { parentCode: theirs.affiliate!.referralCode, side: 'LEFT' },
    });
    expect(placeOut.status).toBe(404);
    expect(await prisma.binaryTree.count({ where: { descendantId: idOf(mine) } })).toBe(0);
  });

  it('is for staff only', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE', prefix: 'picker-partner' });
    const c = new TestClient();
    expect((await c.signIn(p.email, p.password)).status).toBe(200);
    expect((await c.request('/api/admin/affiliates/lookup?q=a')).status).toBe(403);
  });
});
