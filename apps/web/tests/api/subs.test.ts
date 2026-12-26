/**
 * Sub-affiliates against the running app (SPEC MT-1, MT-2, MT-3, MT-5, PRT-12, BEY-6): joining
 * with a sub link or an invite link, invite-only sign-up, staff invites that approve and group,
 * moving a partner under another master (and what is refused), the trees staff and partners see,
 * plans with overrides and the simulator's chain. Its own partners.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, signupFields, trackUser } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
let analyst: Staff;
const run = randomBytes(3).toString('hex');
const plans: string[] = [];
const groups: string[] = [];
const pa = new TestClient();
const pb = new TestClient();
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;
let wasInviteOnly = false;

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}

/** Signs up from a fresh address (the sign-up limit is per address). */
async function register(link: { sub?: string; invite?: string } = {}) {
  const email = uniqueEmail(`sub-${run}`);
  const r = await new TestClient().request('/api/auth/register', {
    json: { name: 'Sam Sub', email, password: 'a-long-password-1', ...(await signupFields()), ...link },
  });
  const user = await prisma.user.findUnique({ where: { email }, include: { affiliates: true } });
  if (user) trackUser(user.id);
  return { ...r, user, affiliate: user?.affiliates[0] ?? null };
}

beforeAll(async () => {
  [admin, analyst] = await Promise.all([signInStaff('super_admin'), signInStaff('analyst')]);
  [a, b] = await Promise.all([partner(), partner()]);
  await Promise.all([pa.signIn(a.email, a.password), pb.signIn(b.email, b.password)]);
  wasInviteOnly = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).inviteOnly;
});

afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { inviteOnly: wasInviteOnly } });
  await prisma.planAssignment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.commissionPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.partnerInvite.deleteMany({ where: { partnerGroupId: { in: groups } } });
  await prisma.partnerGroup.deleteMany({ where: { id: { in: groups } } });
  await cleanup();
});

describe('joining as a sub-affiliate (MT-1, BEY-6)', () => {
  it('makes a partner who signs up with a sub link the sub of its owner', async () => {
    const check = await new TestClient().request(`/api/auth/join?sub=${a.affiliate.referralCode}`);
    expect(check.status).toBe(200);
    expect(check.body.invitedBy).toBeTruthy();
    expect(check.body.invitedBy).not.toContain(' '); // first name only

    const r = await register({ sub: a.affiliate.referralCode.toLowerCase() });
    expect(r.status).toBe(200);
    expect(r.affiliate).toMatchObject({ masterId: a.affiliate.id, joinedVia: 'SUB_LINK' });
    const tree = await prisma.affiliateTree.findMany({ where: { descendantId: r.affiliate?.id } });
    expect(tree).toEqual([expect.objectContaining({ ancestorId: a.affiliate.id, depth: 1 })]);
    const audit = await prisma.auditLog.findFirst({
      where: { objectId: r.affiliate?.id, action: { startsWith: 'partner.applied' } },
    });
    expect(audit?.payload).toMatchObject({ master: a.affiliate.referralCode, invite: null });

    const bad = await register({ sub: `nope-${run}` });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('This sub-affiliate link is not valid.');
    expect(bad.user).toBeNull();
    expect((await new TestClient().request(`/api/auth/join?sub=nope-${run}`)).body.error).toBeTruthy();
  });

  it('lets a partner make, use up and withdraw invite links, and nobody else withdraw them', async () => {
    const past = await pa.request('/api/affiliate/invites', { json: { expiresAt: '2020-01-01' } });
    expect(past.status).toBe(400);
    const made = await pa.request('/api/affiliate/invites', { json: { label: 'YouTube', maxUses: 1 } });
    expect(made.status).toBe(201);
    const invite = made.body.invite;
    expect(invite).toMatchObject({ label: 'YouTube', uses: 0, maxUses: 1, state: 'ACTIVE' });
    expect(invite.url).toContain(`/register?invite=${invite.code}`);
    // Partners cannot approve people or choose a group
    expect((await pa.request('/api/affiliate/invites', { json: { autoApprove: true } })).status).toBe(400);

    const joined = await register({ invite: invite.code });
    expect(joined.status).toBe(200);
    expect(joined.affiliate).toMatchObject({ masterId: a.affiliate.id, joinedVia: 'INVITE' });
    const again = await register({ invite: invite.code });
    expect(again.status).toBe(400);
    expect(again.body.message).toBe('This invite link has been used up.');

    const other = await pa.request('/api/affiliate/invites', { json: { label: 'Blog' } });
    expect(
      (await pb.request(`/api/affiliate/invites/${other.body.invite.id}`, { method: 'DELETE' })).status,
    ).toBe(404);
    expect(
      (await pa.request(`/api/affiliate/invites/${other.body.invite.id}`, { method: 'DELETE' })).status,
    ).toBe(200);
    const list = await pa.request('/api/affiliate/invites');
    expect(list.body.invites.map((i: { label: string; state: string }) => [i.label, i.state])).toEqual([
      ['Blog', 'WITHDRAWN'],
      ['YouTube', 'USED_UP'],
    ]);
    expect((await register({ invite: other.body.invite.code })).body.message).toBe(
      'This invite link was withdrawn.',
    );
  });

  it('takes sign-ups with an invite only when the programme is invite-only', async () => {
    expect(
      (
        await analyst.client.request('/api/admin/partner-settings', {
          method: 'PUT',
          json: { inviteOnly: true },
        })
      ).status,
    ).toBe(403);
    const on = await admin.client.request('/api/admin/partner-settings', {
      method: 'PUT',
      json: { inviteOnly: true },
    });
    expect(on.status).toBe(200);
    expect(on.body.inviteOnly).toBe(true);

    const plain = await register();
    expect(plain.status).toBe(403);
    expect(plain.user).toBeNull();
    expect((await register({ sub: a.affiliate.referralCode })).status).toBe(403);
    expect((await new TestClient().request('/api/auth/join')).body.inviteOnly).toBe(true);
    // The partner's sub link is hidden; invite links still work
    expect((await pa.request('/api/affiliate/subs')).body).toMatchObject({ link: null, inviteOnly: true });

    const group = await prisma.partnerGroup.create({
      data: { brandId: DEFAULT_BRAND_ID, name: `Invited ${run}` },
    });
    groups.push(group.id);
    expect((await analyst.client.request('/api/admin/invites', { json: { label: 'Expo' } })).status).toBe(
      403,
    );
    const staffInvite = await admin.client.request('/api/admin/invites', {
      json: { label: 'Expo', autoApprove: true, partnerGroupId: group.id },
    });
    expect(staffInvite.status).toBe(201);
    expect(staffInvite.body.invite).toMatchObject({ autoApprove: true, partnerGroup: `Invited ${run}` });
    // An invite on a partner's behalf cannot approve or group people
    const behalf = await admin.client.request('/api/admin/invites', {
      json: { masterCode: a.affiliate.referralCode, autoApprove: true },
    });
    expect(behalf.status).toBe(400);

    const joined = await register({ invite: staffInvite.body.invite.code });
    expect(joined.status).toBe(200);
    expect(joined.user?.status).toBe('ACTIVE');
    expect(joined.affiliate).toMatchObject({
      masterId: null,
      partnerGroupId: group.id,
      joinedVia: 'INVITE',
    });

    const listed = await analyst.client.request('/api/admin/invites?who=staff');
    expect(listed.status).toBe(200);
    expect(
      listed.body.invites.find((i: { id: string }) => i.id === staffInvite.body.invite.id),
    ).toMatchObject({
      uses: 1,
    });
    expect(
      (await admin.client.request(`/api/admin/invites/${staffInvite.body.invite.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(200);

    await admin.client.request('/api/admin/partner-settings', { method: 'PUT', json: { inviteOnly: false } });
    expect((await register()).status).toBe(200);
  });
});

describe('the tree (MT-1, MT-5, PRT-12)', () => {
  let c: Awaited<ReturnType<typeof partner>>;

  it('moves a partner and their subs under another master, and refuses loops', async () => {
    c = await partner();
    const put = (id: string, body: unknown, who = admin) =>
      who.client.request(`/api/admin/affiliates/${id}/master`, { method: 'PUT', json: body });

    expect(
      (await put(b.affiliate.id, { masterCode: a.affiliate.referralCode, reason: 'ok' }, analyst)).status,
    ).toBe(403);
    expect((await put(b.affiliate.id, { masterCode: a.affiliate.referralCode, reason: '' })).status).toBe(
      400,
    );
    // c under b, then b (with c) under a
    expect(
      (await put(c.affiliate.id, { masterCode: b.affiliate.referralCode, reason: 'Brought by B' })).body,
    ).toEqual({
      changed: true,
      master: b.affiliate.referralCode,
    });
    const moved = await put(b.affiliate.id, { masterCode: a.affiliate.referralCode, reason: 'Team merge' });
    expect(moved.status).toBe(200);
    expect(
      await prisma.affiliateTree.findUnique({
        where: { ancestorId_descendantId: { ancestorId: a.affiliate.id, descendantId: c.affiliate.id } },
      }),
    ).toMatchObject({ depth: 2 });

    const loop = await put(a.affiliate.id, { masterCode: c.affiliate.referralCode, reason: 'Loop' });
    expect(loop.status).toBe(409);
    expect(loop.body.error).toMatch(/own subs/);
    expect((await put(a.affiliate.id, { masterCode: a.affiliate.referralCode, reason: 'Self' })).status).toBe(
      409,
    );
    expect((await put(a.affiliate.id, { masterCode: `nope-${run}`, reason: 'Who' })).status).toBe(404);
    expect(
      (await put(b.affiliate.id, { masterCode: a.affiliate.referralCode, reason: 'Same' })).body.changed,
    ).toBe(false);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'partner.master_changed', objectId: b.affiliate.id },
    });
    expect(audit?.payload).toMatchObject({ to: a.affiliate.id, reason: 'Team merge' });
  });

  it('shows staff the chain, the tree with each sub’s results, history and invites', async () => {
    const r = await analyst.client.request(`/api/admin/affiliates/${c.affiliate.id}/subs`);
    expect(r.status).toBe(200);
    expect(
      r.body.chain.map((m: { referralCode: string; depth: number }) => [m.referralCode, m.depth]),
    ).toEqual([
      [b.affiliate.referralCode, 1],
      [a.affiliate.referralCode, 2],
    ]);
    expect(r.body.history[0]).toMatchObject({
      from: null,
      to: b.affiliate.referralCode,
      reason: 'Brought by B',
    });

    const top = await analyst.client.request(
      `/api/admin/affiliates/${a.affiliate.id}/subs?from=2026-01-01&to=2026-12-31`,
    );
    expect(top.body.chain).toEqual([]);
    const depths = top.body.subs.map((s: { id: string; depth: number }) => [s.id, s.depth]);
    expect(depths).toContainEqual([b.affiliate.id, 1]);
    expect(depths).toContainEqual([c.affiliate.id, 2]);
    expect(top.body.subs[0]).toHaveProperty('commissionCents');
    expect(top.body.invites.length).toBeGreaterThanOrEqual(2);
    expect(top.body.link).toContain(`/register?sub=${a.affiliate.referralCode}`);
  });

  it('shows a partner their sub link, master and everyone below them, without their commission', async () => {
    const r = await pa.request('/api/affiliate/subs');
    expect(r.status).toBe(200);
    expect(r.body.link).toContain(`/register?sub=${a.affiliate.referralCode}`);
    expect(r.body.master).toBeNull();
    expect(r.body.totals.subs).toBe(r.body.subs.length);
    expect(r.body.totals.subs).toBeGreaterThanOrEqual(3);
    expect(r.body.subs.every((s: Record<string, unknown>) => !('commissionCents' in s))).toBe(true);
    const mine = await pb.request('/api/affiliate/subs');
    expect(mine.body.master).toMatchObject({ referralCode: a.affiliate.referralCode });
    expect(mine.body.subs.map((s: { id: string }) => s.id)).toEqual([c.affiliate.id]);
    expect((await admin.client.request('/api/affiliate/subs')).status).toBe(403);
  });

  it('pays the chain on a plan with overrides, and the simulator shows every level', async () => {
    const plan = (overrides: unknown) =>
      admin.client.request('/api/admin/plans', {
        json: {
          name: `Subs plan ${run} ${plans.length}`,
          type: 'REVSHARE',
          revSharePercent: 20,
          revShareScope: 'ALL_PURCHASES',
          overrides,
        },
      });
    expect((await plan({ levels: [] })).body.error).toMatch(/at least one level/);
    expect((await plan({ levels: ['101'] })).status).toBe(400);
    expect((await plan({ levels: ['10'], basis: 'GROSS' })).status).toBe(400);
    const made = await plan({ basis: 'COMMISSION', levels: ['10', null], deeper: '5' });
    expect(made.status).toBe(201);
    plans.push(made.body.plan.id);
    expect(made.body.plan.overrides).toEqual({ basis: 'COMMISSION', levels: ['10', null], deeper: '5' });
    for (const p of [a, b, c])
      await prisma.planAssignment.create({
        data: {
          planId: made.body.plan.id,
          affiliateId: p.affiliate.id,
          effectiveFrom: new Date('2026-01-01'),
        },
      });

    const sim = await analyst.client.request('/api/admin/plans/simulate', {
      json: { affiliate: c.affiliate.referralCode, type: 'PURCHASE', amountCents: 10_000 },
    });
    expect(sim.status).toBe(200);
    // c earns 20% of $100; b (level 1) 10% of that; a (level 2) nothing at level 2
    expect(sim.body.chain.map((l: { level: number; totalCents: number }) => [l.level, l.totalCents])).toEqual(
      [
        [0, 2_000],
        [1, 200],
        [2, 0],
      ],
    );
    expect(sim.body.chain[1].affiliate.referralCode).toBe(b.affiliate.referralCode);
    expect(sim.body.chain[2].skipped[0].reason).toBe('no override rate for level 2');
    expect(sim.body).toMatchObject({ totalCents: 2_200, overridesCents: 200, warning: null });

    const cleared = await admin.client.request(`/api/admin/plans/${made.body.plan.id}`, {
      method: 'PATCH',
      json: { overrides: null },
    });
    expect(cleared.body.plan.overrides).toBeNull();
    const portal = await pa.request('/api/affiliate/subs');
    expect(portal.body.overrides).toBeNull();
  });
});
