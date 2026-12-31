/**
 * Why someone cannot sign in, and deleting partners (6.71): every sign-in step is recorded with a
 * plain reason and a reference, the sign-in check on the Access tab says what is wrong and offers
 * the fixes, the sign-in page's help form and browser check reach staff, Troubleshoot finds it all,
 * and a partner can be deleted (or closed and erased) so the same person can be invited again.
 */

import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, pruneSignInEvents } from '@fb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, trackUser } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { waitForEmail } from '../helpers/mailpit';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
let admin: Staff;
const run = randomBytes(4).toString('hex');
const traders: string[] = [];
let before: { signInKeepDays: number; signInAlertFailures: number };

const tokens = async (userId: string) =>
  (
    await prisma.verification.findMany({
      where: { value: userId, identifier: { startsWith: 'reset-password:' } },
      orderBy: { createdAt: 'asc' },
    })
  ).map((v) => v.identifier.slice('reset-password:'.length));

/** Records are written after the reply; wait for them */
async function until<T>(get: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 150));
  }
}
const eventOf = (userId: string, outcome: string) =>
  until(() => prisma.signInEvent.findFirst({ where: { userId, outcome }, orderBy: { createdAt: 'desc' } }));
const check = async (affiliateId: string) => {
  const r = await admin.client.request(`/api/admin/affiliates/${affiliateId}/sign-in-check`);
  expect(r.status).toBe(200);
  return r.body.check;
};
async function invite(name: string, email = uniqueEmail(`sit-${run}`)) {
  const res = await admin.client.request('/api/admin/affiliates', { json: { name, email } });
  expect(res.status).toBe(201);
  trackUser(res.body.affiliate.userId);
  return { email, userId: res.body.affiliate.userId as string, id: res.body.affiliate.id as string };
}

beforeAll(async () => {
  admin = await signInStaff('super_admin');
  before = await prisma.brand.findUniqueOrThrow({
    where: { id: DEFAULT_BRAND_ID },
    select: { signInKeepDays: true, signInAlertFailures: true },
  });
});

afterAll(async () => {
  await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: before });
  await prisma.trader.deleteMany({ where: { id: { in: traders } } });
  await cleanup();
});

describe('her case: invited twice, chose a password, then could not sign in', () => {
  it('records each step with its reason and the check says what to do', async () => {
    const p = await invite('Wendy Walker', `walker.${run}@fb.test`);
    const [first] = await tokens(p.userId);
    // Staff sent the invitation again: the first email's link ends
    expect(
      (await admin.client.request('/api/admin/affiliates/invitations', { json: { ids: [p.id] } })).status,
    ).toBe(200);
    const [second] = await tokens(p.userId);
    expect(second).not.toBe(first);

    // The older email's link: the page is told why, with a reference
    const old = await new TestClient().request(
      `/api/auth/reset-password/${first}?callbackURL=${encodeURIComponent('/reset-password?invite=partner')}`,
    );
    expect(old.status).toBe(302);
    const to = new URL(old.headers.get('location') ?? '', 'http://x');
    expect(to.searchParams.get('error')).toBe('INVALID_TOKEN');
    expect(to.searchParams.get('why')).toBe('replaced');
    expect(to.searchParams.get('ref')).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    await eventOf(p.userId, 'link_replaced');
    expect((await check(p.id)).verdict.title).toBe('They used an older link');

    // The newest link works once; using it again says the password is already chosen
    const partner = new TestClient();
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const set = await partner.request('/api/auth/reset-password', {
      json: { token: second, newPassword: password },
    });
    expect(set.status).toBe(200);
    const again = await partner.request('/api/auth/reset-password', {
      json: { token: second, newPassword: password },
    });
    expect(again.status).toBe(400);
    expect(again.body).toMatchObject({ why: 'used' });
    expect(again.body.ref).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);

    // She types the address with a typo: no account, but tied to hers as the likely meant one
    const typo = await partner.signIn(`walkr.${run}@fb.test`, password);
    expect(typo.status).toBe(401);
    expect(typo.body.ref).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    const linked = await until(() =>
      prisma.signInEvent.findFirst({ where: { ref: typo.body.ref, userId: p.userId } }),
    );
    expect(linked).toMatchObject({ outcome: 'no_account', linkedBy: 'close_match', step: 'password' });
    // Tied to her account, so staff see the typo in full
    expect(linked.emailShown).toBe(`walkr.${run}@fb.test`);
    let c = await check(p.id);
    expect(c.verdict.title).toBe('They typed a different email address');
    expect(c.verdict.fixes).toEqual(expect.arrayContaining(['copy_help', 'edit_email']));
    expect(c.help).toContain(p.email);

    // Then the right address with a wrong password, twice
    for (let i = 0; i < 2; i++) expect((await partner.signIn(p.email, 'not-her-password')).status).toBe(401);
    await until(
      async () =>
        (await prisma.signInEvent.count({ where: { userId: p.userId, outcome: 'wrong_password' } })) >= 2,
    );
    c = await check(p.id);
    expect(c.verdict.title).toBe('Wrong password 2 times');
    expect(c.verdict.fixes).toContain('send_link');

    // The reference from her screenshot finds her on Troubleshoot
    const found = await admin.client.request(`/api/admin/troubleshoot?q=${typo.body.ref.toLowerCase()}`);
    expect(found.status).toBe(200);
    expect(found.body.results[0]).toMatchObject({ type: 'person', affiliateId: p.id });
    const byTypo = await admin.client.request(
      `/api/admin/troubleshoot?q=${encodeURIComponent(`walkr.${run}@fb.test`)}`,
    );
    expect(byTypo.body.results.some((r: { affiliateId?: string }) => r.affiliateId === p.id)).toBe(true);

    // Staff send a new password link (she has a password now): the email says so, earlier links end
    const since = new Date();
    const sent = await admin.client.request(`/api/admin/affiliates/${p.id}/sign-in-check`, {
      json: { action: 'send_link' },
    });
    expect(sent.status).toBe(200);
    expect(sent.body.sent).toBe('new_password');
    expect(await tokens(p.userId)).toHaveLength(1);
    const mail = await waitForEmail(p.email, since);
    expect(mail.Subject).toBe('Choose a new password for Funded Beyond Partners');
    expect(
      await prisma.auditLog.count({ where: { action: 'partner.sign_in_link_sent', objectId: p.id } }),
    ).toBe(1);

    // She signs in with the right password: the check says so
    expect((await new TestClient().signIn(p.email, password)).status).toBe(200);
    await eventOf(p.userId, 'ok');
    expect((await check(p.id)).verdict.title).toBe('Signed in fine');
    // Passwords are never recorded
    const all = await prisma.signInEvent.findMany({ where: { userId: p.userId } });
    expect(JSON.stringify(all)).not.toContain(password);
  });

  it('an invited partner who has not chosen a password is told so', async () => {
    const p = await invite('Nora Nopass');
    const r = await new TestClient().signIn(p.email, 'anything-at-all');
    expect(r.status).toBe(401);
    await eventOf(p.userId, 'no_password');
    const c = await check(p.id);
    expect(c.verdict.title).toBe('They have not chosen a password yet');
    // The fix sends the invitation again, not a password link
    const sent = await admin.client.request(`/api/admin/affiliates/${p.id}/sign-in-check`, {
      json: { action: 'send_link' },
    });
    expect(sent.body.sent).toBe('invitation');
  });

  it('too many tries: paused with a reference, and staff are told after the set number of failures', async () => {
    await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { signInAlertFailures: 3 } });
    const p = await createTestUser({ role: 'AFFILIATE', prefix: `sit-many-${run}` });
    const c = new TestClient();
    const replies = [];
    for (let i = 0; i < 6; i++) replies.push(await c.signIn(p.email, `wrong-${i}`));
    const last = replies.at(-1);
    expect(last?.status).toBe(429);
    await eventOf(p.user.id, 'too_many_tries');
    const v = (await check(p.affiliate!.id)).verdict;
    expect(v.title).toBe('Paused after too many tries');
    const notice = await until(() =>
      prisma.notification.findFirst({
        where: { userId: admin.user.id, kind: 'staff.sign_in_trouble', url: { contains: p.affiliate!.id } },
      }),
    );
    expect(notice.title).toContain('cannot sign in');
  });

  it('the browser check and the help form reach staff; the reply never says whether an account exists', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', prefix: `sit-help-${run}` });
    // Someone else cannot add a line to their record
    const stranger = await new TestClient().request('/api/auth/browser-check', { json: { email: p.email } });
    expect(stranger.status).toBe(200);
    // Their own browser, right after the password worked
    const browser = new TestClient();
    expect((await browser.signIn(p.email, p.password)).status).toBe(200);
    await eventOf(p.user.id, 'ok');
    const kept = await browser.request('/api/auth/browser-check', { json: { email: p.email } });
    expect(kept.status).toBe(200);
    await eventOf(p.user.id, 'session_not_kept');
    expect(
      await prisma.signInEvent.count({ where: { userId: p.user.id, outcome: 'session_not_kept' } }),
    ).toBe(1);
    expect((await check(p.affiliate!.id)).verdict.title).toBe('Their browser did not keep the sign-in');

    const help = await new TestClient().request('/api/auth/help', {
      json: { email: p.email, problem: 'password', message: 'It says wrong password' },
    });
    expect(help.status).toBe(200);
    const notice = await until(() =>
      prisma.notification.findFirst({
        where: { userId: admin.user.id, kind: 'staff.sign_in_help', url: { contains: p.affiliate!.id } },
      }),
    );
    expect(notice.body).toContain('It says wrong password');
    const nobody = await new TestClient().request('/api/auth/help', {
      json: { email: uniqueEmail(`sit-nobody-${run}`), problem: 'email' },
    });
    expect(nobody.status).toBe(200);
    expect(Object.keys(nobody.body).sort()).toEqual(Object.keys(help.body).sort());
    // An address tied to no account is kept partly hidden
    const unknown = await until(() => prisma.signInEvent.findFirst({ where: { ref: nobody.body.ref } }));
    expect(unknown.userId).toBeNull();
    expect(unknown.emailShown).toContain('•••');
    expect(
      (await new TestClient().request('/api/auth/help', { json: { email: 'not-an-email', problem: 'x' } }))
        .status,
    ).toBe(400);
  });
});

describe('the fixes on the sign-in check', () => {
  it('turns two-step sign-in off and corrects the email address, audited; needs affiliates.manage', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', prefix: `sit-fix-${run}` });
    await prisma.user.update({ where: { id: p.user.id }, data: { twoFactorEnabled: true } });
    await prisma.twoFactor.create({ data: { userId: p.user.id, secret: 'x', backupCodes: 'x' } });
    const fix = (json: Record<string, unknown>, who = admin) =>
      who.client.request(`/api/admin/affiliates/${p.affiliate!.id}/sign-in-check`, { json });

    const viewer = await signInStaff('analyst');
    expect((await fix({ action: 'two_step_off' }, viewer)).status).toBe(403);
    expect((await fix({ action: 'two_step_off' })).status).toBe(200);
    expect(await prisma.twoFactor.count({ where: { userId: p.user.id } })).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: p.user.id } })).twoFactorEnabled).toBe(false);

    const other = await createTestUser({ role: 'AFFILIATE', prefix: `sit-other-${run}` });
    expect((await fix({ action: 'change_email', email: other.email })).status).toBe(409);
    expect((await fix({ action: 'change_email', email: 'nope' })).status).toBe(400);
    const fresh = uniqueEmail(`sit-fixed-${run}`);
    expect((await fix({ action: 'change_email', email: fresh })).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: p.user.id } })).email).toBe(fresh);
    expect(
      await prisma.auditLog.count({
        where: {
          objectId: p.affiliate!.id,
          action: { in: ['partner.two_step_turned_off', 'partner.email_changed'] },
        },
      }),
    ).toBe(2);
  });
});

describe('deleting a partner so they can be invited again', () => {
  it('removes a partner with nothing attached for good, moves their subs, and frees the email', async () => {
    const p = await invite('Dee Delete');
    const master = await createTestUser({ role: 'AFFILIATE', prefix: `sit-m-${run}` });
    const sub = await admin.client.request('/api/admin/affiliates', {
      json: { name: 'Sid Sub', email: uniqueEmail(`sit-sub-${run}`), masterId: p.id },
    });
    expect(sub.status).toBe(201);
    trackUser(sub.body.affiliate.userId);
    const coupon = await prisma.coupon.create({
      data: {
        code: `SIT${run}`.toUpperCase(),
        discountValue: 10,
        affiliateId: p.id,
        createdBy: admin.user.id,
      },
    });
    const partner = await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } });

    const preview = await admin.client.request(`/api/admin/affiliates/${p.id}/delete`);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ mode: 'delete', blocked: [] });
    expect(preview.body.counts).toMatchObject({ subs: 1, coupons: 1 });

    const manager = await signInStaff('affiliate_manager');
    const del = (json: Record<string, unknown>, who = admin) =>
      who.client.request(`/api/admin/affiliates/${p.id}/delete`, { json });
    expect((await del({ confirm: partner.referralCode, reason: 'Wrong address' }, manager)).status).toBe(403);
    expect((await del({ confirm: 'WRONG', reason: 'Wrong address' })).status).toBe(400);
    expect((await del({ confirm: partner.referralCode, reason: 'x' })).status).toBe(400);
    const ok = await del({
      confirm: partner.referralCode.toLowerCase(),
      reason: 'Wrong address',
      subsTo: master.affiliate!.id,
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, mode: 'delete', email: p.email });

    expect(await prisma.user.count({ where: { id: p.userId } })).toBe(0);
    expect(await prisma.coupon.count({ where: { id: coupon.id } })).toBe(0);
    expect(
      (await prisma.affiliate.findUniqueOrThrow({ where: { id: sub.body.affiliate.id } })).masterId,
    ).toBe(master.affiliate!.id);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'partner.deleted', objectId: p.id },
    });
    expect(audit.payload).toMatchObject({
      referralCode: partner.referralCode,
      way: 'delete',
      reason: 'Wrong address',
    });
    expect(JSON.stringify(audit.payload)).not.toContain(p.email);

    // The same person can be invited again at once
    const back = await admin.client.request('/api/admin/affiliates', {
      json: { name: 'Dee Delete', email: p.email },
    });
    expect(back.status).toBe(201);
    trackUser(back.body.affiliate.userId);
  });

  it('closes and erases a partner with history, keeping the records, and still frees the email', async () => {
    const p = await createTestUser({ role: 'AFFILIATE', prefix: `sit-h-${run}` });
    const t = await prisma.trader.create({
      data: { platform: 'match_trader', externalId: `sit-${run}-T`, affiliateId: p.affiliate!.id },
    });
    traders.push(t.id);
    await prisma.signInEvent.create({
      data: {
        userId: p.user.id,
        step: 'password',
        outcome: 'wrong_password',
        emailHash: 'x',
        emailShown: 'x',
        ref: 'SITAAA',
      },
    });
    const preview = await admin.client.request(`/api/admin/affiliates/${p.affiliate!.id}/delete`);
    expect(preview.body.mode).toBe('erase');

    const exported = await admin.client.request(`/api/admin/affiliates/${p.affiliate!.id}/privacy`);
    expect(exported.body.signInRecord).toEqual([
      expect.objectContaining({ outcome: 'wrong_password', ref: 'SITAAA' }),
    ]);

    const ok = await admin.client.request(`/api/admin/affiliates/${p.affiliate!.id}/delete`, {
      json: { confirm: p.affiliate!.referralCode, reason: 'Asked to leave' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.mode).toBe('erase');
    const after = await prisma.affiliate.findUniqueOrThrow({
      where: { id: p.affiliate!.id },
      include: { user: true },
    });
    expect(after.status).toBe('TERMINATED');
    expect(after.user.email).not.toBe(p.email);
    expect(await prisma.trader.count({ where: { id: t.id } })).toBe(1);
    expect(await prisma.signInEvent.count({ where: { userId: p.user.id } })).toBe(0);

    const back = await admin.client.request('/api/admin/affiliates', {
      json: { name: 'Back Again', email: p.email },
    });
    expect(back.status).toBe(201);
    trackUser(back.body.affiliate.userId);
  });

  it('refuses while partners sit under them in the binary tree', async () => {
    const parent = await createTestUser({ role: 'AFFILIATE', prefix: `sit-bp-${run}` });
    const child = await createTestUser({ role: 'AFFILIATE', prefix: `sit-bc-${run}` });
    await prisma.affiliate.update({
      where: { id: child.affiliate!.id },
      data: { binaryParentId: parent.affiliate!.id, binarySide: 'LEFT', binaryPlacedAt: new Date() },
    });
    try {
      const preview = await admin.client.request(`/api/admin/affiliates/${parent.affiliate!.id}/delete`);
      expect(preview.body.mode).toBe('blocked');
      expect(preview.body.blocked.length).toBeGreaterThan(0);
      const r = await admin.client.request(`/api/admin/affiliates/${parent.affiliate!.id}/delete`, {
        json: { confirm: parent.affiliate!.referralCode, reason: 'Testing' },
      });
      expect(r.status).toBe(409);
      expect(await prisma.user.count({ where: { id: parent.user.id } })).toBe(1);
    } finally {
      await prisma.affiliate.update({
        where: { id: child.affiliate!.id },
        data: { binaryParentId: null, binarySide: null, binaryPlacedAt: null },
      });
    }
  });
});

describe('the sign-in record settings and clean-up', () => {
  it('keeps lines for the set number of days; settings are checked and audited', async () => {
    const put = (json: Record<string, unknown>) =>
      admin.client.request('/api/admin/troubleshoot/settings', { method: 'PUT', json });
    expect((await put({ keepDays: 3 })).status).toBe(400);
    expect((await put({ alertFailures: 51 })).status).toBe(400);
    expect((await put({ keepDays: 30, alertFailures: 0 })).status).toBe(200);
    expect((await admin.client.request('/api/admin/troubleshoot/settings')).body).toEqual({
      keepDays: 30,
      alertFailures: 0,
    });

    const p = await createTestUser({ role: 'AFFILIATE', prefix: `sit-prune-${run}` });
    const line = (days: number, ref: string) =>
      prisma.signInEvent.create({
        data: {
          userId: p.user.id,
          step: 'password',
          outcome: 'ok',
          emailHash: 'x',
          emailShown: 'x',
          ref,
          createdAt: new Date(Date.now() - days * 86_400_000),
        },
      });
    await line(31, 'SITOLD');
    await line(29, 'SITNEW');
    await pruneSignInEvents(prisma);
    expect((await prisma.signInEvent.findMany({ where: { userId: p.user.id } })).map((e) => e.ref)).toEqual([
      'SITNEW',
    ]);
  });
});
