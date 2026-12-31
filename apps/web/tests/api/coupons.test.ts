/**
 * The promo code system against the running app (6.70): the programme's rules staff set, partners
 * asking for codes (checked live, changed or cancelled while waiting), staff approving (with changes)
 * or declining with a reason, the email and bell notice of each decision, codes going live at once
 * when no approval is needed, a partner's own limits, masters making codes for their subs, bulk
 * codes by pattern and from a file, staff with a limited data scope, and a code made with a new
 * partner. Its own partners; the brand's rules are put back.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
type Partner = Awaited<ReturnType<typeof partner>>;
let admin: Staff;
let analyst: Staff;
let p: Partner;
let m: Partner;
let s1: Partner;
let s2: Partner;
const pc = new TestClient();
const mc = new TestClient();
const s1c = new TestClient();
const run = randomBytes(2).toString('hex').toUpperCase();
let saved: unknown;

async function partner() {
  const x = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!x.affiliate) throw new Error('No partner made');
  return { ...x, affiliate: x.affiliate };
}
const RULES = {
  partnerRequests: true,
  needsApproval: true,
  masterCodes: true,
  maxPercent: 20,
  maxFixed: 50,
  maxActive: 3,
  maxDays: 90,
  defaultMaxUses: null,
  minLength: 4,
  maxLength: 20,
  blockedWords: ['ADMIN', 'STAFF', 'TEST'],
};
const rules = (change: Partial<typeof RULES> = {}, who = admin) =>
  who.client.request('/api/admin/coupons/settings', { method: 'PUT', json: { ...RULES, ...change } });
const ask = (body: Record<string, unknown>, who = pc) =>
  who.request('/api/affiliate/promo-codes/requests', {
    json: { discountType: 'PERCENTAGE', discountValue: 10, ...body },
  });
const decide = (id: string, body: Record<string, unknown>, who = admin) =>
  who.client.request(`/api/admin/coupons/requests/${id}`, { json: body });
const check = (code: string, who = pc) =>
  who.request(`/api/affiliate/promo-codes/check?code=${encodeURIComponent(code)}`);
const under = (sub: Partner, master: Partner) =>
  admin.client.request(`/api/admin/affiliates/${sub.affiliate.id}/master`, {
    method: 'PUT',
    json: { masterCode: master.affiliate.referralCode, reason: 'Promo code test' },
  });
const forPartner = (who: Partner) => ({ affiliateId: { in: [who.affiliate.id] } });

beforeAll(async () => {
  [admin, analyst] = await Promise.all([signInStaff('super_admin'), signInStaff('analyst')]);
  [p, m, s1, s2] = await Promise.all([partner(), partner(), partner(), partner()]);
  await Promise.all([
    pc.signIn(p.email, p.password),
    mc.signIn(m.email, m.password),
    s1c.signIn(s1.email, s1.password),
  ]);
  saved = (await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } })).couponSettings;
  expect((await rules()).status).toBe(200);
  for (const sub of [s1, s2]) expect((await under(sub, m)).status).toBe(200);
});

afterAll(async () => {
  await prisma.brand.update({
    where: { id: DEFAULT_BRAND_ID },
    data: { couponSettings: saved as object },
  });
  const ids = [p, m, s1, s2].map((x) => x.affiliate.id);
  await prisma.couponRequest.deleteMany({ where: { affiliateId: { in: ids } } });
  await prisma.coupon.deleteMany({ where: { affiliateId: { in: ids } } });
  await prisma.coupon.deleteMany({ where: { code: { endsWith: run } } });
  await cleanup();
});

describe('the programme’s promo code rules', () => {
  it('staff with full scope change them; checked and audited; others can only read', async () => {
    const got = await analyst.client.request('/api/admin/coupons/settings');
    expect(got.status).toBe(200);
    expect(got.body.settings).toMatchObject({ maxPercent: 20, maxActive: 3, needsApproval: true });
    expect((await rules({}, analyst)).status).toBe(403);
    const bad = await rules({ minLength: 10, maxLength: 6 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/longest code/);
    expect((await rules({ maxPercent: 500 })).status).toBe(400);
    const ok = await rules({ blockedWords: ['admin', ' staff ', 'TEST', 'x y'] });
    expect(ok.status).toBe(200);
    expect(ok.body.settings.blockedWords).toEqual(expect.arrayContaining(['ADMIN', 'STAFF', 'TEST']));
    expect(
      await prisma.auditLog.count({ where: { action: 'coupon.settings', actorId: admin.user.id } }),
    ).toBeGreaterThan(0);
    expect((await rules()).status).toBe(200);
  });
});

describe('a partner asks for a code', () => {
  it('checks the code as it is typed', async () => {
    expect((await check('ab')).body).toMatchObject({ ok: false, code: 'AB' });
    expect((await check(`TEST${run}`)).body.ok).toBe(false);
    expect((await check('BAD!CODE')).body.ok).toBe(false);
    // Spaces become hyphens
    expect((await check(`two words${run}`)).body.code).toBe(`TWO-WORDS${run}`);
    expect((await check(`ok-${run}`)).body).toEqual({ code: `OK-${run}`, ok: true, problem: null });
    const taken = await prisma.coupon.create({
      data: { code: `TAKEN${run}`, discountType: 'PERCENTAGE', discountValue: 5, createdBy: admin.user.id },
    });
    expect((await check(taken.code)).body).toMatchObject({ ok: false, problem: 'This code is taken' });
  });

  it('refuses what is over the limits, and the rules show them', async () => {
    const view = await pc.request('/api/affiliate/promo-codes');
    expect(view.status).toBe(200);
    expect(view.body.rules).toMatchObject({ canRequest: true, needsApproval: true, maxPercent: 20, held: 0 });
    const much = await ask({ code: `MUCH${run}`, discountValue: 25 });
    expect(much.status).toBe(400);
    expect(much.body.error).toMatch(/at most 20%/);
    const long = await ask({
      code: `LONG${run}`,
      expiresAt: new Date(Date.now() + 200 * 86_400_000).toISOString(),
    });
    expect(long.status).toBe(400);
    expect(long.body.error).toMatch(/90 days/);
  });

  it('waits for staff, can be changed while it waits, and holds the code for the partner', async () => {
    const sent = await ask({ code: `ask-${run}`, note: 'My YouTube channel' });
    expect(sent.status).toBe(201);
    expect(sent.body.request).toMatchObject({ code: `ASK-${run}`, status: 'PENDING' });
    const id = sent.body.request.id;
    // Nobody else can ask for it, nor can the partner take it twice
    const other = new TestClient();
    expect((await other.signIn(m.email, m.password)).status).toBe(200);
    expect((await check(`ASK-${run}`, other)).body.problem).toBe('Someone has already asked for this code');
    // Staff hear of it (sent after the answer)
    await expect
      .poll(
        () => prisma.notification.count({ where: { kind: 'staff.coupon_request', userId: admin.user.id } }),
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
    // Changed while it waits; its own code is not "taken" by itself
    const edit = await pc.request(`/api/affiliate/promo-codes/requests/${id}`, {
      method: 'PUT',
      json: { code: `ASK-${run}`, discountType: 'PERCENTAGE', discountValue: 15 },
    });
    expect(edit.status).toBe(200);
    expect((await pc.request(`/api/affiliate/promo-codes/check?code=ASK-${run}&except=${id}`)).body.ok).toBe(
      true,
    );
    // Someone else cannot change or cancel it
    expect(
      (await other.request(`/api/affiliate/promo-codes/requests/${id}`, { method: 'DELETE' })).status,
    ).toBe(404);
    const list = await admin.client.request('/api/admin/coupons/requests?status=PENDING');
    expect(list.status).toBe(200);
    expect(list.body.requests.find((r: { id: string }) => r.id === id)).toMatchObject({
      code: `ASK-${run}`,
      discountValue: 15,
      note: 'My YouTube channel',
      partner: { id: p.affiliate.id },
      requestedBy: null,
    });
    expect(list.body.pending).toBeGreaterThan(0);
  });

  it('staff approve it, changing the discount; it is a live code the partner is told about', async () => {
    const r = await prisma.couponRequest.findFirstOrThrow({ where: { code: `ASK-${run}` } });
    const since = new Date(Date.now() - 2_000);
    // Staff without promo.manage cannot decide
    expect((await decide(r.id, { action: 'approve' }, analyst)).status).toBe(403);
    const ok = await decide(r.id, { action: 'approve', discountValue: 12 });
    expect(ok.status).toBe(200);
    const coupon = await prisma.coupon.findUniqueOrThrow({ where: { id: ok.body.couponId } });
    expect(coupon).toMatchObject({
      code: `ASK-${run}`,
      affiliateId: p.affiliate.id,
      discountValue: 12,
      createdVia: 'REQUEST',
      isActive: true,
    });
    expect(coupon.expiresAt).not.toBeNull(); // the longest life the rules allow
    expect(await prisma.couponRequest.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({
      status: 'APPROVED',
      couponId: coupon.id,
      decidedById: admin.user.id,
    });
    // Deciding twice is refused
    expect((await decide(r.id, { action: 'decline', reason: 'Too late' })).status).toBe(409);
    // The partner's email and bell notice
    expect(
      await prisma.emailMessage.count({
        where: { kind: 'promo_code_approved', toEmail: p.email, createdAt: { gte: since } },
      }),
    ).toBe(1);
    expect(
      await prisma.notification.count({ where: { userId: p.user.id, kind: 'promo_code_approved' } }),
    ).toBe(1);
    const mine = await pc.request('/api/affiliate/promo-codes');
    expect(mine.body.codes.find((c: { code: string }) => c.code === `ASK-${run}`)).toMatchObject({
      state: 'ACTIVE',
      byMaster: null,
      uses: 0,
    });
    expect(mine.body.rules.held).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'coupon.request.approve', objectId: r.id } })).toBe(
      1,
    );
  });

  it('staff decline with a reason the partner sees; cancelling works while it waits', async () => {
    const sent = await ask({ code: `NOPE-${run}` });
    expect(sent.status).toBe(201);
    expect((await decide(sent.body.request.id, { action: 'decline', reason: 'x' })).status).toBe(400);
    expect(
      (await decide(sent.body.request.id, { action: 'decline', reason: 'Too close to our brand name' }))
        .status,
    ).toBe(200);
    const mine = await pc.request('/api/affiliate/promo-codes');
    expect(mine.body.requests.find((r: { code: string }) => r.code === `NOPE-${run}`)).toMatchObject({
      status: 'DECLINED',
      reason: 'Too close to our brand name',
    });
    expect(
      await prisma.emailMessage.count({ where: { kind: 'promo_code_declined', toEmail: p.email } }),
    ).toBe(1);
    // A declined request cannot be changed; a waiting one can be cancelled, which frees the code
    expect(
      (await pc.request(`/api/affiliate/promo-codes/requests/${sent.body.request.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(409);
    const again = await ask({ code: `BACK-${run}` });
    expect(
      (await pc.request(`/api/affiliate/promo-codes/requests/${again.body.request.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(200);
    expect((await check(`BACK-${run}`)).body.ok).toBe(true);
  });

  it('goes live at once when the rules need no approval; refused when asking is off', async () => {
    expect((await rules({ needsApproval: false })).status).toBe(200);
    const sent = await ask({ code: `NOW-${run}` });
    expect(sent.status).toBe(201);
    expect(sent.body.request.status).toBe('APPROVED');
    expect(await prisma.coupon.findUnique({ where: { code: `NOW-${run}` } })).toMatchObject({
      affiliateId: p.affiliate.id,
      createdVia: 'REQUEST',
    });
    expect((await rules({ partnerRequests: false })).status).toBe(200);
    const off = await ask({ code: `OFF-${run}` });
    expect(off.status).toBe(403);
    expect((await pc.request('/api/affiliate/promo-codes')).body.rules.canRequest).toBe(false);
    expect((await rules()).status).toBe(200);
  });

  it('a partner’s own limits come before the programme’s', async () => {
    const limits = `/api/admin/affiliates/${p.affiliate.id}/coupon-limits`;
    expect((await analyst.client.request(limits, { method: 'PUT', json: { maxActive: 2 } })).status).toBe(
      403,
    );
    const set = await admin.client.request(limits, {
      method: 'PUT',
      json: { maxPercent: 30, maxFixed: null, maxActive: 2, maxDays: null },
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({
      own: { maxPercent: 30, maxActive: 2 },
      effective: { maxPercent: 30, maxActive: 2, maxDays: 90 },
      codesHeld: 2,
    });
    // 30% is now within this partner's limit, but they already hold 2 codes
    const full = await ask({ code: `FULL-${run}`, discountValue: 30 });
    expect(full.status).toBe(400);
    expect(full.body.error).toBe('You can have at most 2 codes at once');
    expect((await pc.request('/api/affiliate/promo-codes')).body.rules).toMatchObject({
      maxPercent: 30,
      maxActive: 2,
      held: 2,
    });
    await admin.client.request(limits, {
      method: 'PUT',
      json: { maxPercent: null, maxFixed: null, maxActive: null, maxDays: null },
    });
  });
});

describe('a master makes codes for their subs', () => {
  it('previews a pattern for all subs, then sends them for approval', async () => {
    const view = await mc.request('/api/affiliate/sub-codes');
    expect(view.status).toBe(200);
    expect(view.body.subs.map((s: { id: string }) => s.id).sort()).toEqual(
      [s1.affiliate.id, s2.affiliate.id].sort(),
    );
    const plain = await mc.request('/api/affiliate/sub-codes', {
      json: { pattern: `SAME${run}`, all: true, discountType: 'PERCENTAGE', discountValue: 10 },
    });
    expect(plain.status).toBe(400);
    const body = { pattern: `{CODE}-${run}`, all: true, discountType: 'PERCENTAGE', discountValue: 10 };
    const preview = await mc.request('/api/affiliate/sub-codes', { json: body });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ ready: 2, needsApproval: true });
    expect(preview.body.lines.map((l: { code: string }) => l.code).sort()).toEqual(
      [`${s1.affiliate.referralCode}-${run}`, `${s2.affiliate.referralCode}-${run}`].sort(),
    );
    expect(await prisma.couponRequest.count({ where: { requestedById: m.affiliate.id } })).toBe(0);
    const made = await mc.request('/api/affiliate/sub-codes', { json: { ...body, preview: false } });
    expect(made.status).toBe(200);
    expect(made.body.made).toBe(2);
    const waiting = await prisma.couponRequest.findMany({ where: { requestedById: m.affiliate.id } });
    expect(waiting.map((r) => r.status)).toEqual(['PENDING', 'PENDING']);
    // Staff see who asked
    const list = await admin.client.request('/api/admin/coupons/requests?status=PENDING');
    const one = list.body.requests.find((r: { affiliateId: string }) => r.affiliateId === s1.affiliate.id);
    expect(one.requestedBy).toMatchObject({ id: m.affiliate.id });
    // Approved: the sub has the code, made by their master, and is told; the master sees it
    const r1 = waiting.find((r) => r.affiliateId === s1.affiliate.id);
    if (!r1) throw new Error('No request for the sub');
    expect((await decide(r1.id, { action: 'approve' })).status).toBe(200);
    const subView = await s1c.request('/api/affiliate/promo-codes');
    expect(subView.body.codes).toMatchObject([{ code: r1.code, byMaster: expect.any(String) }]);
    expect(await prisma.emailMessage.count({ where: { kind: 'promo_code_given', toEmail: s1.email } })).toBe(
      1,
    );
    expect(
      await prisma.emailMessage.count({ where: { kind: 'promo_code_approved', toEmail: m.email } }),
    ).toBe(1);
    const after = await mc.request('/api/affiliate/sub-codes');
    const sub1 = after.body.subs.find((s: { id: string }) => s.id === s1.affiliate.id);
    expect(sub1.codes).toMatchObject([{ code: r1.code, state: 'ACTIVE', totalUses: 0, tradersWon: 0 }]);
    expect(after.body.requests.map((r: { affiliateId: string }) => r.affiliateId)).toEqual([s2.affiliate.id]);
  });

  it('only for their own subs, and not when the programme turns it off', async () => {
    const notMine = await mc.request('/api/affiliate/sub-codes', {
      json: { pattern: `X${run}`, subIds: [p.affiliate.id], discountType: 'PERCENTAGE', discountValue: 5 },
    });
    expect(notMine.status).toBe(400);
    expect(notMine.body.error).toBe('No sub-affiliates chosen');
    expect((await rules({ masterCodes: false })).status).toBe(200);
    expect((await mc.request('/api/affiliate/sub-codes')).status).toBe(403);
    expect((await rules()).status).toBe(200);
  });
});

describe('staff make and manage codes', () => {
  it('bulk by pattern: preview with problems, then make the good ones', async () => {
    const body = {
      mode: 'pattern',
      pattern: `{CODE}${run}`,
      partnerIds: [p.affiliate.id, s2.affiliate.id],
      discountType: 'PERCENTAGE',
      discountValue: 20,
    };
    expect((await analyst.client.request('/api/admin/coupons/bulk', { json: body })).status).toBe(403);
    // A code one of them already has is a problem on that line only
    await prisma.coupon.create({
      data: {
        code: `${s2.affiliate.referralCode}${run}`,
        discountType: 'PERCENTAGE',
        discountValue: 5,
        createdBy: admin.user.id,
      },
    });
    const preview = await admin.client.request('/api/admin/coupons/bulk', { json: body });
    expect(preview.status).toBe(200);
    expect(preview.body.ready).toBe(1);
    const bad = preview.body.lines.find((l: { affiliateId: string }) => l.affiliateId === s2.affiliate.id);
    expect(bad.problem).toBe('This code is taken');
    const made = await admin.client.request('/api/admin/coupons/bulk', { json: { ...body, preview: false } });
    expect(made.status).toBe(200);
    expect(
      await prisma.coupon.findUnique({ where: { code: `${p.affiliate.referralCode}${run}` } }),
    ).toMatchObject({ affiliateId: p.affiliate.id, createdVia: 'BULK', discountValue: 20 });
    expect(
      await prisma.auditLog.count({ where: { action: 'coupon.bulk_create', actorId: admin.user.id } }),
    ).toBe(1);
    // A pattern without a name or code would give everyone the same code
    expect(
      (await admin.client.request('/api/admin/coupons/bulk', { json: { ...body, pattern: 'SAME' } })).status,
    ).toBe(400);
  });

  it('bulk from a file: partners by code or email, the same code twice, unknown partners', async () => {
    const preview = await admin.client.request('/api/admin/coupons/bulk', {
      json: {
        mode: 'rows',
        discountType: 'FIXED',
        discountValue: 25,
        rows: [
          { partner: m.affiliate.referralCode.toLowerCase(), code: `FILE1${run}` },
          { partner: s1.email.toUpperCase(), code: `file2${run}`, discountValue: 30 },
          { partner: s2.affiliate.referralCode, code: `FILE1${run}` },
          { partner: 'nobody@fb.test', code: `FILE3${run}` },
        ],
      },
    });
    expect(preview.status).toBe(200);
    const lines = preview.body.lines as {
      code: string;
      affiliateId: string | null;
      problem: string | null;
    }[];
    expect(lines[0]).toMatchObject({
      affiliateId: m.affiliate.id,
      problem: 'The same code twice in this batch',
    });
    expect(lines[1]).toMatchObject({ affiliateId: s1.affiliate.id, code: `FILE2${run}`, problem: null });
    expect(lines[3]).toMatchObject({
      affiliateId: null,
      problem: 'No partner with this referral code or email',
    });
    expect(preview.body.ready).toBe(1);
  });

  it('edit, pause, end and delete a code, all audited', async () => {
    const made = await admin.client.request('/api/admin/coupons', {
      json: { code: `own${run}`, discountType: 'PERCENTAGE', discountValue: 10, affiliateId: p.affiliate.id },
    });
    expect(made.status).toBe(200);
    expect(made.body.coupon).toMatchObject({ code: `OWN${run}`, createdVia: 'STAFF' });
    const id = made.body.coupon.id;
    const paused = await admin.client.request('/api/admin/coupons', {
      method: 'PUT',
      json: { id, isActive: false, discountValue: 15 },
    });
    expect(paused.status).toBe(200);
    // A change that does not name the partner keeps the code theirs
    expect(paused.body.coupon.affiliateId).toBe(p.affiliate.id);
    const list = await admin.client.request(`/api/admin/coupons`);
    expect(list.body.coupons.find((c: { id: string }) => c.id === id)).toMatchObject({
      state: 'PAUSED',
      discountValue: 15,
      partnerName: expect.any(String),
    });
    const ended = await admin.client.request('/api/admin/coupons', {
      method: 'PUT',
      json: { id, expiresAt: new Date(Date.now() - 60_000).toISOString() },
    });
    expect(ended.status).toBe(200);
    expect(
      (await admin.client.request('/api/admin/coupons', { method: 'DELETE', json: { id } })).status,
    ).toBe(200);
    expect(await prisma.coupon.findUnique({ where: { id } })).toBeNull();
    expect(
      await prisma.auditLog.count({
        where: { objectId: id, action: { in: ['coupon.update', 'coupon.delete'] } },
      }),
    ).toBe(3);
  });

  it('staff with a limited data scope work only on codes of partners they see', async () => {
    const manager = await signInStaff('affiliate_manager');
    await prisma.affiliate.update({ where: { id: m.affiliate.id }, data: { managerId: manager.user.id } });
    expect(
      (
        await admin.client.request('/api/admin/team', {
          method: 'PATCH',
          json: { id: manager.user.id, dataScope: 'ASSIGNED' },
        })
      ).status,
    ).toBe(200);
    const mineCode = await manager.client.request('/api/admin/coupons', {
      json: { code: `MGR${run}`, discountType: 'PERCENTAGE', discountValue: 10, affiliateId: m.affiliate.id },
    });
    expect(mineCode.status).toBe(200);
    const theirs = await manager.client.request('/api/admin/coupons', {
      json: {
        code: `MGRX${run}`,
        discountType: 'PERCENTAGE',
        discountValue: 10,
        affiliateId: p.affiliate.id,
      },
    });
    expect(theirs.status).toBe(404);
    const wide = await manager.client.request('/api/admin/coupons', {
      json: { code: `MGRW${run}`, discountType: 'PERCENTAGE', discountValue: 10 },
    });
    expect(wide.status).toBe(403);
    const list = await manager.client.request('/api/admin/coupons');
    expect(list.body.canProgramme).toBe(false);
    // Their partners' codes, and programme-wide codes, which they see but cannot change
    const owners = new Set(list.body.coupons.map((c: { affiliateId: string | null }) => c.affiliateId));
    owners.delete(null);
    expect(owners).toEqual(new Set([m.affiliate.id]));
    // Requests of partners outside the scope are not shown, nor can they be decided
    const sub2 = await prisma.couponRequest.findFirstOrThrow({
      where: { ...forPartner(s2), status: 'PENDING' },
    });
    expect((await decide(sub2.id, { action: 'approve' }, manager)).status).toBe(404);
    const reqs = await manager.client.request('/api/admin/coupons/requests?status=ALL');
    expect(reqs.body.requests.every((r: { affiliateId: string }) => r.affiliateId === m.affiliate.id)).toBe(
      true,
    );
    expect((await rules({}, manager)).status).toBe(403);
  });
});

describe('a promo code with a new partner', () => {
  it('Add partner can make their code in the same step; a taken code adds nobody', async () => {
    const email = uniqueEmail('promo-new');
    const res = await admin.client.request('/api/admin/affiliates', {
      json: {
        name: 'Nova Promo',
        email,
        promoCode: { code: `nova${run}`, discountType: 'PERCENTAGE', discountValue: 10 },
      },
    });
    expect(res.status).toBe(201);
    trackUser(res.body.affiliate.userId);
    expect(res.body.affiliate.promoCode).toBe(`NOVA${run}`);
    expect(await prisma.coupon.findUnique({ where: { code: `NOVA${run}` } })).toMatchObject({
      affiliateId: res.body.affiliate.id,
      createdVia: 'STAFF',
    });
    const other = uniqueEmail('promo-taken');
    const taken = await admin.client.request('/api/admin/affiliates', {
      json: {
        name: 'Taken Promo',
        email: other,
        promoCode: { code: `NOVA${run}`, discountType: 'PERCENTAGE', discountValue: 10 },
      },
    });
    expect(taken.status).toBe(400);
    expect(taken.body.error).toBe('Promo code: This code is taken');
    expect(await prisma.user.count({ where: { email: other } })).toBe(0);
    await prisma.coupon.deleteMany({ where: { affiliateId: res.body.affiliate.id } });
  });
});
