/**
 * Splits a partner sets for their own subs against the running app (SPEC MT-4, lib/master-splits):
 * the programme switch and highest share staff set, the share for all, groups and a sub's own share
 * (most specific wins, capped), splits staff set by hand that the partner cannot change until staff
 * hand them back, turning the switch off, moving a sub to another master, the sub's email, audit
 * and permissions. Its own partners; the brand's settings are put back.
 */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
type Partner = Awaited<ReturnType<typeof partner>>;
let admin: Staff;
let analyst: Staff;
let m: Partner;
let other: Partner;
let s1: Partner;
let s2: Partner;
const pm = new TestClient();
const ps = new TestClient();
let saved: { masterSplits: boolean; masterSplitMax: { toString(): string } };
const today = () => new Date().toISOString().slice(0, 10);

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  return { ...p, affiliate: p.affiliate };
}
const under = (sub: Partner, master: Partner) =>
  admin.client.request(`/api/admin/affiliates/${sub.affiliate.id}/master`, {
    method: 'PUT',
    json: { masterCode: master.affiliate.referralCode, reason: 'Split choices test' },
  });
const choose = (body: unknown, who = pm) => who.request('/api/affiliate/sub-splits', { json: body });
const program = (body: unknown, who = admin) =>
  who.client.request('/api/admin/master-splits', { method: 'PUT', json: body });
/** The split in force for a sub now: [percent, source], or null. */
async function current(sub: Partner) {
  const now = new Date();
  const r = await prisma.affiliateSplit.findFirst({
    where: {
      affiliateId: sub.affiliate.id,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    },
  });
  return r ? [r.percent.toString(), r.source] : null;
}
const row = (body: { subs: { id: string }[] }, sub: Partner) =>
  body.subs.find((x) => x.id === sub.affiliate.id);

beforeAll(async () => {
  [admin, analyst] = await Promise.all([signInStaff('super_admin'), signInStaff('analyst')]);
  [m, other, s1, s2] = await Promise.all([partner(), partner(), partner(), partner()]);
  await Promise.all([pm.signIn(m.email, m.password), ps.signIn(s1.email, s1.password)]);
  saved = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { masterSplits: true, masterSplitMax: true },
  });
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { masterSplits: false } });
  for (const sub of [s1, s2]) expect((await under(sub, m)).status).toBe(200);
});

afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { masterSplits: saved.masterSplits, masterSplitMax: saved.masterSplitMax.toString() },
  });
  await prisma.affiliateSplit.deleteMany({
    where: { affiliateId: { in: [s1, s2].map((p) => p.affiliate.id) } },
  });
  await prisma.masterSubGroup.deleteMany({
    where: { masterId: { in: [m.affiliate.id, other.affiliate.id] } },
  });
  await cleanup();
});

describe('splits partners set for their subs (MT-4)', () => {
  it('stays with staff while the programme switch is off', async () => {
    const view = await pm.request('/api/affiliate/sub-splits');
    expect(view.status).toBe(200);
    expect(view.body.enabled).toBe(false);
    const r = await choose({ action: 'all', percent: '10' });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/Funded Beyond sets/);
  });

  it('is switched on by staff who may change settings, with a highest share', async () => {
    expect((await program({ enabled: true }, analyst)).status).toBe(403);
    expect((await analyst.client.request('/api/admin/master-splits')).status).toBe(200);
    for (const max of ['0', '100', 'x', '12.345']) expect((await program({ max })).status, max).toBe(400);
    const on = await program({ enabled: true, max: '20' });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    // Other partners' choices may change too (changed counts the whole programme)
    expect(on.body).toMatchObject({ enabled: true, max: '20' });
  });

  it('gives every sub the share for all, and tells them', async () => {
    expect((await choose({ action: 'all', percent: '25' })).status).toBe(400); // above 20
    expect((await choose({ action: 'all', percent: '10.123' })).status).toBe(400);
    const r = await choose({ action: 'all', percent: '10' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.changed).toBe(2);
    expect(row(r.body, s1)).toMatchObject({ current: '10', from: 'ALL', own: null });
    expect(await current(s1)).toEqual(['10', 'MASTER']);
    expect(await current(s2)).toEqual(['10', 'MASTER']);
    const mail = await prisma.emailMessage.findFirst({
      where: { kind: 'split_changed', affiliateId: s1.affiliate.id },
    });
    expect(mail?.data).toMatchObject({ before: null, after: '10', masterCode: m.affiliate.referralCode });
    const audit = await prisma.auditLog.findFirst({
      where: { objectId: m.affiliate.id, action: 'partner.sub_splits_changed' },
    });
    expect(audit).toBeTruthy();
    // The same choice again changes nothing
    expect((await choose({ action: 'all', percent: '10' })).body.changed).toBe(0);
  });

  it('lets a group’s share win over the one for all, and a sub’s own over both', async () => {
    const g = await choose({ action: 'group', name: 'Top team', percent: '15' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const group = g.body.groups.find((x: { name: string }) => x.name === 'Top team');
    expect(group).toMatchObject({ percent: '15', members: 0 });
    expect((await choose({ action: 'group', name: 'Top team', percent: '12' })).status).toBe(409);

    const put = await choose({ action: 'subs', ids: [s1.affiliate.id, s2.affiliate.id], groupId: group.id });
    expect(put.body.changed).toBe(2);
    expect(await current(s2)).toEqual(['15', 'MASTER']);

    const own = await choose({ action: 'subs', ids: [s1.affiliate.id], own: '5' });
    expect(row(own.body, s1)).toMatchObject({ current: '5', from: 'OWN', own: '5' });
    expect(row(own.body, s2)).toMatchObject({ current: '15', from: 'GROUP' });

    // 0 for one sub: no split for them at all
    const none = await choose({ action: 'subs', ids: [s1.affiliate.id], own: '0' });
    expect(row(none.body, s1)).toMatchObject({ current: null, from: 'OWN' });
    expect(await current(s1)).toBeNull();

    // Clearing the own share goes back to the group's; editing the group moves its members
    await choose({ action: 'subs', ids: [s1.affiliate.id], own: null });
    const edit = await choose({ action: 'group', id: group.id, name: 'Top team', percent: '18' });
    expect(edit.body.changed).toBe(2);
    expect(await current(s1)).toEqual(['18', 'MASTER']);
  });

  it('caps every choice at the highest share, for the programme or for one partner', async () => {
    const own = await admin.client.request(`/api/admin/affiliates/${m.affiliate.id}/split-choices`, {
      method: 'PUT',
      json: { max: '12' },
    });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body).toMatchObject({ ownMax: '12', changed: 2 });
    expect(own.body.choices).toMatchObject({ max: '12', all: '10' });
    expect(await current(s2)).toEqual(['12', 'MASTER']);
    const view = await pm.request('/api/affiliate/sub-splits');
    expect(row(view.body, s2)).toMatchObject({ current: '12', capped: true, from: 'GROUP' });
    expect((await choose({ action: 'all', percent: '15' })).status).toBe(400);

    const back = await admin.client.request(`/api/admin/affiliates/${m.affiliate.id}/split-choices`, {
      method: 'PUT',
      json: { max: null },
    });
    expect(back.body).toMatchObject({ ownMax: null, changed: 2 });
    expect(await current(s2)).toEqual(['18', 'MASTER']);
  });

  it('leaves a split staff set by hand alone until staff hand it back', async () => {
    const set = await admin.client.request(`/api/admin/affiliates/${s1.affiliate.id}/split`, {
      json: { percent: '30', from: today(), note: 'Agreed with both' },
    });
    expect(set.status, JSON.stringify(set.body)).toBe(201);
    expect(set.body.splits[0]).toMatchObject({ percent: '30', source: 'STAFF' });
    const view = await pm.request('/api/affiliate/sub-splits');
    expect(row(view.body, s1)).toMatchObject({ current: '30', from: 'STAFF' });
    const tried = await choose({ action: 'subs', ids: [s1.affiliate.id], own: '2' });
    expect(tried.body.changed).toBe(0);
    expect(await current(s1)).toEqual(['30', 'STAFF']);

    expect(
      (
        await analyst.client.request(`/api/admin/affiliates/${s1.affiliate.id}/split-choices`, {
          method: 'PUT',
          json: { handBack: true },
        })
      ).status,
    ).toBe(403);
    const handed = await admin.client.request(`/api/admin/affiliates/${s1.affiliate.id}/split-choices`, {
      method: 'PUT',
      json: { handBack: true },
    });
    expect(handed.status, JSON.stringify(handed.body)).toBe(200);
    expect(handed.body).toMatchObject({ splitByStaff: false, changed: 1 });
    expect(await current(s1)).toEqual(['2', 'MASTER']);
    await choose({ action: 'subs', ids: [s1.affiliate.id], own: null });
  });

  it('falls back to the share for all when a group is removed', async () => {
    const view = await pm.request('/api/affiliate/sub-splits');
    const group = view.body.groups[0];
    const r = await choose({ action: 'deleteGroup', id: group.id });
    expect(r.status).toBe(200);
    expect(r.body.groups).toEqual([]);
    expect(row(r.body, s2)).toMatchObject({ current: '10', from: 'ALL', groupId: null });
  });

  it('refuses subs and groups that are not the partner’s', async () => {
    expect((await choose({ action: 'subs', ids: [other.affiliate.id], own: '5' })).status).toBe(404);
    expect((await choose({ action: 'deleteGroup', id: 'nope' })).status).toBe(404);
    expect((await choose({ action: 'subs', ids: [s1.affiliate.id], groupId: 'nope' })).status).toBe(404);
    expect((await choose({ action: 'subs', ids: [s1.affiliate.id] })).status).toBe(400);
    // A sub without subs of their own sees nothing to choose for
    const sub = await ps.request('/api/affiliate/sub-splits');
    expect(sub.body.subs).toEqual([]);
  });

  it('ends partners’ splits when switched off, keeps the choices, and brings them back', async () => {
    const off = await program({ enabled: false });
    expect(off.body.enabled).toBe(false);
    expect(off.body.changed).toBeGreaterThanOrEqual(2);
    expect(await current(s1)).toBeNull();
    expect(await current(s2)).toBeNull();
    const kept = await prisma.affiliate.findUniqueOrThrow({ where: { id: m.affiliate.id } });
    expect(kept.subSplitDefault?.toString()).toBe('10');
    const on = await program({ enabled: true });
    expect(on.body.changed).toBeGreaterThanOrEqual(2);
    expect(await current(s1)).toEqual(['10', 'MASTER']);
    const mails = await prisma.emailMessage.findMany({
      where: { kind: 'split_changed', affiliateId: s1.affiliate.id },
    });
    expect(mails.some((x) => (x.data as { after?: unknown }).after === null)).toBe(true);
  });

  it('gives a declined sub no split, and tells only subs who can sign in', async () => {
    await prisma.affiliate.update({ where: { id: s1.affiliate.id }, data: { status: 'REJECTED' } });
    await prisma.affiliate.update({ where: { id: s2.affiliate.id }, data: { status: 'PENDING' } });
    const mails = () =>
      prisma.emailMessage.count({ where: { kind: 'split_changed', affiliateId: s2.affiliate.id } });
    const before = await mails();
    const r = await choose({ action: 'all', percent: '11' });
    expect(r.body.changed).toBe(2);
    expect(row(r.body, s1)).toBeUndefined();
    expect(await current(s1)).toBeNull();
    expect(await current(s2)).toEqual(['11', 'MASTER']);
    expect(await mails()).toBe(before);
    await prisma.affiliate.updateMany({
      where: { id: { in: [s1.affiliate.id, s2.affiliate.id] } },
      data: { status: 'ACTIVE' },
    });
    expect((await choose({ action: 'all', percent: '10' })).body.changed).toBe(2);
  });

  it('drops the old master’s choices when a sub moves to another master', async () => {
    await choose({ action: 'subs', ids: [s2.affiliate.id], own: '7' });
    expect((await under(s2, other)).status).toBe(200);
    const moved = await prisma.affiliate.findUniqueOrThrow({ where: { id: s2.affiliate.id } });
    expect(moved.masterSplitPercent).toBeNull();
    expect(moved.masterGroupId).toBeNull();
    expect(await current(s2)).toBeNull(); // the new master chose nothing
    const view = await pm.request('/api/affiliate/sub-splits');
    expect(row(view.body, s2)).toBeUndefined();
  });
});
