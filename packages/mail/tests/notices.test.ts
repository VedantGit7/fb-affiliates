/**
 * In-app notifications and web push against the real database (COMM-3, BEY-16). Pushes go to a
 * fake push service, so nothing leaves the machine.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID } from '@fb/db';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createNotification,
  deliverDuePushes,
  generateVapidKeys,
  type LevelChange,
  queueEmail,
  queueLoyaltyNotice,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const users: string[] = [];
const env = { ...generateVapidKeys(), VAPID_SUBJECT: 'mailto:ops@example.com' };
const pushEnv = {
  VAPID_PUBLIC_KEY: env.publicKey,
  VAPID_PRIVATE_KEY: env.privateKey,
  VAPID_SUBJECT: env.VAPID_SUBJECT,
};

afterAll(async () => {
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } }); // notifications, devices cascade
  await prisma.$disconnect();
});

async function person(status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE', settings = {}) {
  const u = await prisma.user.create({
    data: {
      email: `nt.${run}.${users.length}@fb.test`,
      name: 'Notice Test',
      role: 'AFFILIATE',
      status,
      notificationSettings: settings,
    },
  });
  users.push(u.id);
  return u;
}

const notice = (userId: string, extra = {}) =>
  createNotification(prisma, {
    userId,
    category: 'new_commission',
    kind: 'test',
    title: 'You earned $1',
    ...extra,
  });

describe('createNotification', () => {
  it('follows the person’s choices and status, and only links to this app', async () => {
    const off = await person('ACTIVE', { inApp: { new_commission: false } });
    expect(await notice(off.id)).toBeNull();
    const gone = await person('SUSPENDED');
    expect(await notice(gone.id)).toBeNull();
    const p = await person();
    const id = await notice(p.id, { url: '//evil.example/x', dedupeKey: `k:${run}` });
    expect(id).toBeTruthy();
    const n = await prisma.notification.findUniqueOrThrow({ where: { id: id as string } });
    expect(n.url).toBeNull();
    expect(n.pushPending).toBe(false); // no device
    expect(await notice(p.id, { dedupeKey: `k:${run}` })).toBeNull();
  });

  it('a queued email with a notice makes one; a security email cannot be queued', async () => {
    const p = await person();
    await queueEmail(prisma, {
      kind: 'payment_failed',
      to: p.email,
      userId: p.id,
      data: { amountCents: 500, currency: 'USD', reason: 'Wallet rejected' },
      dedupeKey: `pf:${run}`,
    });
    const n = await prisma.notification.findFirstOrThrow({ where: { userId: p.id } });
    expect(n).toMatchObject({
      kind: 'payment_failed',
      category: 'account',
      url: '/affiliate/payouts',
      body: 'Wallet rejected',
    });
    await expect(queueEmail(prisma, { kind: 'sign_in_code', to: p.email, userId: p.id })).rejects.toThrow();
  });
});

describe('queueLoyaltyNotice (GAM-1)', () => {
  it('tells a partner about their level once, in their language and by the names staff gave', async () => {
    const plan = await prisma.loyaltyPlan.create({
      data: {
        name: 'Club',
        names: { es: 'Club ES' },
        levels: { create: [{ name: 'One', names: { es: 'Uno' }, colour: '#111111' }] },
      },
      include: { levels: true },
    });
    const brand = await prisma.brand.findUniqueOrThrow({ where: { id: DEFAULT_BRAND_ID } });
    try {
      await prisma.brand.update({ where: { id: DEFAULT_BRAND_ID }, data: { portalLanguages: ['es'] } });
      const member = async (locale: string, prefs = {}, status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') => {
        const u = await person(status);
        await prisma.user.update({ where: { id: u.id }, data: { locale } });
        const a = await prisma.affiliate.create({
          data: {
            status: u.status,
            userId: u.id,
            referralCode: `NT${run}${users.length}`,
            notificationPrefs: prefs,
          },
        });
        return { userId: u.id, affiliateId: a.id };
      };
      const change = (affiliateId: string, more: Partial<LevelChange> = {}): LevelChange => ({
        kind: 'UP',
        planId: plan.id,
        affiliateId,
        fromLevelId: null,
        toLevelId: plan.levels[0]?.id ?? null,
        bonusCents: 5_000,
        periodsLeft: null,
        key: 'k1',
        at: new Date(),
        ...more,
      });
      const tell = (c: LevelChange) => prisma.$transaction((tx) => queueLoyaltyNotice(tx, c));
      const mails = (userId: string) =>
        prisma.emailMessage.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
      const notices = (userId: string) =>
        prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });

      const es = await member('es');
      await tell(change(es.affiliateId));
      await tell(change(es.affiliateId)); // the same change again
      expect(await mails(es.userId)).toMatchObject([
        { kind: 'loyalty_level_up', data: { plan: 'Club ES', level: 'Uno', bonusCents: 5_000 } },
      ]);
      expect(await notices(es.userId)).toMatchObject([
        { category: 'loyalty', title: 'Alcanzaste Uno', url: '/affiliate/loyalty' },
      ]);

      // The email can be turned off, the notification stays; nobody who is suspended is told
      const en = await member('en', { loyalty: false });
      await tell(change(en.affiliateId, { kind: 'AT_RISK', bonusCents: 0, periodsLeft: 1 }));
      expect(await mails(en.userId)).toMatchObject([{ status: 'SKIPPED' }]);
      expect(await notices(en.userId)).toMatchObject([{ kind: 'loyalty_at_risk', category: 'loyalty' }]);
      const gone = await member('en', {}, 'SUSPENDED');
      await tell(change(gone.affiliateId));
      expect(await mails(gone.userId)).toHaveLength(0);
    } finally {
      await prisma.brand.update({
        where: { id: DEFAULT_BRAND_ID },
        data: { portalLanguages: brand.portalLanguages },
      });
      await prisma.loyaltyPlan.delete({ where: { id: plan.id } });
    }
  });
});

describe('deliverDuePushes (BEY-16)', () => {
  it('pushes once per person with something new, and removes devices that are gone', async () => {
    const p = await person();
    const q = await person('ACTIVE', { push: { new_commission: false } });
    const host = '127.0.0.1:4999';
    const ok = await prisma.pushSubscription.create({
      data: {
        userId: p.id,
        endpoint: `http://${host}/push/${run}/ok`,
        p256dh: 'x'.repeat(80),
        auth: 'y'.repeat(20),
      },
    });
    const goneSub = await prisma.pushSubscription.create({
      data: {
        userId: p.id,
        endpoint: `http://${host}/push/${run}/gone`,
        p256dh: 'x'.repeat(80),
        auth: 'y'.repeat(20),
      },
    });
    await prisma.pushSubscription.create({
      data: {
        userId: q.id,
        endpoint: `http://${host}/push/${run}/q`,
        p256dh: 'x'.repeat(80),
        auth: 'y'.repeat(20),
      },
    });
    await notice(p.id);
    await notice(p.id, { title: 'You earned $2' });
    await notice(q.id); // chose no push for this category
    const calls: { url: string; auth: string; body: unknown }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: (init.headers as Record<string, string>).Authorization, body: init.body });
      return new Response(null, { status: url.endsWith('/gone') ? 410 : 201 });
    }) as unknown as typeof fetch;

    const r = await deliverDuePushes(prisma, {
      fetch: fake,
      env: { ...pushEnv, PUSH_EXTRA_HOSTS: host },
      userIds: [p.id, q.id],
    });
    expect(r).toMatchObject({ people: 1, sent: 1, removed: 1 });
    expect(calls.map((c) => c.url).sort()).toEqual([goneSub.endpoint, ok.endpoint].sort());
    for (const c of calls) {
      expect(c.auth).toMatch(/^vapid t=.+, k=/);
      expect(c.body).toBeUndefined();
    }
    expect(await prisma.pushSubscription.count({ where: { id: goneSub.id } })).toBe(0);
    expect(
      (await prisma.pushSubscription.findUniqueOrThrow({ where: { id: ok.id } })).lastSentAt,
    ).not.toBeNull();
    // Nothing left to push
    expect(
      await prisma.notification.count({ where: { userId: { in: [p.id, q.id] }, pushPending: true } }),
    ).toBe(0);
    expect((await deliverDuePushes(prisma, { fetch: fake, env: pushEnv, userIds: [p.id] })).people).toBe(0);
  });

  it('without keys, clears the queue and sends nothing', async () => {
    const p = await person();
    await prisma.pushSubscription.create({
      data: {
        userId: p.id,
        endpoint: `https://fcm.googleapis.com/fcm/send/${run}`,
        p256dh: 'x'.repeat(80),
        auth: 'y'.repeat(20),
      },
    });
    await notice(p.id);
    let called = false;
    const fake = (async () => {
      called = true;
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    expect(await deliverDuePushes(prisma, { fetch: fake, env: {}, userIds: [p.id] })).toMatchObject({
      sent: 0,
    });
    expect(called).toBe(false);
    expect(await prisma.notification.count({ where: { userId: p.id, pushPending: true } })).toBe(0);
  });
});
