/**
 * The staff menu choices, the owner's first steps and a partner's first steps (6.68): who may read
 * and change them, what cannot be hidden, steps that tick themselves off from the data, steps
 * marked by hand, and hiding the lists.
 */

import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let owner: Staff;
let manager: Staff;
let before: { hiddenMenuPages: string[]; setupGuide: unknown };
const run = randomBytes(4).toString('hex');

beforeAll(async () => {
  [owner, manager] = await Promise.all([signInStaff('super_admin'), signInStaff('affiliate_manager')]);
  // A partner of our own, so the "first partner" step has data even in an empty database
  await createTestUser({ role: 'AFFILIATE', prefix: `fs-p-${run}` });
  before = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { hiddenMenuPages: true, setupGuide: true },
  });
});

afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { hiddenMenuPages: before.hiddenMenuPages, setupGuide: before.setupGuide as object },
  });
  await cleanup();
});

describe('the staff menu', () => {
  const put = (s: Staff, hidden: unknown) =>
    s.client.request('/api/admin/menu', { method: 'PUT', json: { hidden } });

  it('is read by every staff member and changed only with settings.manage', async () => {
    expect((await manager.client.request('/api/admin/menu')).status).toBe(200);
    expect((await put(manager, ['/admin/loyalty'])).status).toBe(403);
    expect((await new TestClient().request('/api/admin/menu')).status).toBe(401);
  });

  it('keeps the menu order, drops repeats and audits the change', async () => {
    const saved = await put(owner, ['/admin/competitions', '/admin/loyalty', '/admin/loyalty']);
    expect(saved.status).toBe(200);
    expect(saved.body.hidden).toEqual(['/admin/loyalty', '/admin/competitions']);
    expect((await manager.client.request('/api/admin/menu')).body.hidden).toEqual([
      '/admin/loyalty',
      '/admin/competitions',
    ]);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'STAFF_MENU_CHANGED', actorId: owner.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toEqual({ hidden: ['/admin/loyalty', '/admin/competitions'] });
    // A hidden page still opens
    expect((await owner.client.request('/api/admin/loyalty')).status).not.toBe(403);
  });

  it('refuses pages that must stay and pages that do not exist', async () => {
    for (const bad of [['/admin'], ['/admin/program-settings'], ['/admin/settings'], ['/admin/nope'], 'x']) {
      const r = await put(owner, bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await put(owner, [])).body.hidden).toEqual([]);
  });

  it('lets each staff member hide pages from their own menu only (6.69)', async () => {
    await put(owner, ['/admin/loyalty']);
    const mine = await manager.client.request('/api/admin/menu', {
      method: 'PUT',
      json: { mine: ['/admin/reports', '/admin/loyalty'] },
    });
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({
      programme: ['/admin/loyalty'],
      mine: ['/admin/loyalty', '/admin/reports'],
      canManage: false,
    });
    expect(mine.body.hidden).toEqual(['/admin/loyalty', '/admin/reports']);
    // The owner's menu is unchanged, and no audit entry is written for a personal menu
    const own = await owner.client.request('/api/admin/menu');
    expect(own.body).toMatchObject({ programme: ['/admin/loyalty'], mine: [], hidden: ['/admin/loyalty'] });
    for (const bad of [{ mine: ['/admin'] }, { mine: 'x' }, { mine: [], hidden: [] }]) {
      const r = await manager.client.request('/api/admin/menu', { method: 'PUT', json: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    await manager.client.request('/api/admin/menu', { method: 'PUT', json: { mine: [] } });
    await put(owner, []);
  });
});

describe("the owner's first steps", () => {
  const put = (s: Staff, json: Record<string, unknown>) =>
    s.client.request('/api/admin/setup-guide', { method: 'PUT', json });

  it('needs settings.view to read and settings.manage to change', async () => {
    expect((await manager.client.request('/api/admin/setup-guide')).status).toBe(403);
    expect((await put(manager, { hidden: true })).status).toBe(403);
  });

  it('lists seven steps, ticks off what the data shows and lets the owner mark the rest', async () => {
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { setupGuide: {} } });
    const g = await owner.client.request('/api/admin/setup-guide');
    expect(g.status).toBe(200);
    expect(g.body.total).toBe(7);
    expect(g.body.steps.map((s: { key: string }) => s.key)).toEqual([
      'platform',
      'plan',
      'payout',
      'invoice',
      'email',
      'partner',
      'team',
    ]);
    const step = (body: typeof g.body, key: string) =>
      body.steps.find((s: { key: string }) => s.key === key) as {
        auto: boolean;
        marked: boolean;
        done: boolean;
      };
    // There are partners and more than one staff member in the test database
    expect(step(g.body, 'partner')).toMatchObject({ auto: true, done: true });
    expect(step(g.body, 'team')).toMatchObject({ auto: true, done: true });
    // Unmarking a step the data shows as done leaves it done
    expect(step((await put(owner, { step: 'partner', done: false })).body, 'partner').done).toBe(true);

    const marked = await put(owner, { step: 'platform', done: true });
    expect(step(marked.body, 'platform')).toMatchObject({ marked: true, done: true });
    expect(marked.body.done).toBe(g.body.done + (step(g.body, 'platform').done ? 0 : 1));
    const unmarked = await put(owner, { step: 'platform', done: false });
    expect(step(unmarked.body, 'platform').marked).toBe(false);
    expect(
      await prisma.auditLog.count({ where: { action: 'SETUP_GUIDE_CHANGED', actorId: owner.user.id } }),
    ).toBeGreaterThanOrEqual(2);
  });

  it('hides and shows the list, and refuses anything else', async () => {
    expect((await put(owner, { hidden: true })).body.hidden).toBe(true);
    expect((await put(owner, { hidden: false })).body.hidden).toBe(false);
    for (const bad of [{}, { step: 'nope', done: true }, { step: 'team' }, { hidden: 'yes' }, { other: 1 }])
      expect((await put(owner, bad)).status, JSON.stringify(bad)).toBe(400);
  });
});

describe("a partner's first steps", () => {
  it('ticks off from their own data, takes their own marks and hides', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', prefix: `fs-${run}` });
    if (!p.affiliate) throw new Error('No partner made');
    const client = new TestClient();
    expect((await client.signIn(p.email, p.password)).status).toBe(200);
    const get = async () => (await client.request('/api/affiliate/first-steps')).body;
    const put = (json: Record<string, unknown>) =>
      client.request('/api/affiliate/first-steps', { method: 'PUT', json });
    const done = (v: { steps: { key: string; done: boolean }[] }) =>
      Object.fromEntries(v.steps.map((s) => [s.key, s.done]));

    const first = await get();
    expect(first.total).toBe(5);
    // Test partners start with their documents approved
    expect(done(first)).toEqual({
      payout: false,
      documents: true,
      link: false,
      trader: false,
      security: false,
    });

    const marked = await put({ step: 'security', done: true });
    expect(marked.status).toBe(200);
    expect(done(marked.body).security).toBe(true);
    expect(marked.body.done).toBe(2);

    await prisma.shortLink.create({ data: { affiliateId: p.affiliate.id, code: `fs${run}` } });
    const withLink = await get();
    expect(withLink.steps.find((s: { key: string }) => s.key === 'link')).toMatchObject({
      auto: true,
      done: true,
    });

    expect((await put({ hidden: true })).body.hidden).toBe(true);
    expect((await put({ step: 'nope', done: true })).status).toBe(400);
    expect(
      (
        await prisma.affiliate.findUniqueOrThrow({
          where: { id: p.affiliate.id },
          select: { firstSteps: true },
        })
      ).firstSteps,
    ).toEqual({ hidden: true, done: ['security'] });

    // Staff have no partner first steps
    expect((await owner.client.request('/api/affiliate/first-steps')).status).not.toBe(200);
  });
});
