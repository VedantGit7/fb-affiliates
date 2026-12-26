/** Partner news (COMM-2) against the real database: who gets it, once each, and how it stops. */
import { randomBytes } from 'node:crypto';
import { createPrismaClient, DEFAULT_BRAND_ID, type UserStatus } from '@fb/db';
import { EVERY_ACTIVE_PARTNER, type Segment } from '@fb/shared/broadcasts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  audience,
  cancelBroadcast,
  deliverDueEmails,
  type MailMessage,
  queueEmail,
  runBroadcasts,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const tag = `bc-${run}`;
const users: string[] = [];
const broadcasts: string[] = [];
let staff: string;
/** Sees only partners from Spain */
let spain: string;
const p: Record<string, { id: string; userId: string; email: string }> = {};

async function user(role: 'ADMIN' | 'AFFILIATE', extra: object = {}) {
  const u = await prisma.user.create({
    data: {
      email: `bc.${run}.${users.length}@fb.test`,
      name: 'Jo Partner',
      role,
      status: 'ACTIVE',
      ...extra,
    },
  });
  users.push(u.id);
  return u;
}
async function partner(
  key: string,
  opts: { status?: UserStatus; locale?: string; country?: string; tags?: string[]; prefs?: object } = {},
) {
  const u = await user('AFFILIATE', { status: opts.status ?? 'ACTIVE', locale: opts.locale ?? 'en' });
  const a = await prisma.affiliate.create({
    data: {
      userId: u.id,
      status: opts.status ?? 'ACTIVE',
      referralCode: `BC${run}${key}`.toUpperCase(),
      payoutDetails: {},
      country: opts.country ?? 'DE',
      tags: opts.tags ?? [tag],
      notificationPrefs: opts.prefs ?? {},
    },
  });
  p[key] = { id: a.id, userId: u.id, email: u.email };
}
const seg = (s: Partial<Segment> = {}): Segment => ({ ...EVERY_ACTIVE_PARTNER, tags: [tag], ...s });
const who = async (s: Segment, staffId = staff) => {
  const ids = await audience(prisma, s, { brandId: DEFAULT_BRAND_ID, staffId });
  return Object.keys(p)
    .filter((k) => ids.includes(p[k]?.id as string))
    .sort()
    .join('');
};
async function broadcast(data: object = {}) {
  const b = await prisma.broadcast.create({
    data: {
      name: `test ${run}`,
      status: 'SCHEDULED',
      scheduledAt: new Date(),
      sentById: staff,
      segment: seg() as object,
      content: {
        en: {
          subject: 'News for {firstName}',
          body: 'Your code is {referralCode}.\n\nBye',
          actionLabel: 'See',
        },
        es: { subject: 'Novedades', body: 'Hola {firstName}', actionLabel: 'Ver' },
      },
      actionUrl: '/affiliate/creatives',
      ...data,
    },
  });
  broadcasts.push(b.id);
  return b.id;
}
const work = (id: string, opts = {}) => runBroadcasts(prisma, { ids: [id], ...opts });
const mails = (id: string) =>
  prisma.emailMessage.findMany({
    where: { broadcastRecipient: { broadcastId: id } },
    include: { broadcastRecipient: true },
  });

beforeAll(async () => {
  staff = (await user('ADMIN', { staffRole: 'super_admin' })).id;
  spain = (await user('ADMIN', { staffRole: 'affiliate_manager', scopeCountries: ['ES'] })).id;
  await partner('a');
  await partner('b', { locale: 'es', country: 'ES' });
  await partner('c', { prefs: { program_news: false } });
  await partner('d', { status: 'SUSPENDED' });
  await partner('e', { status: 'TERMINATED' });
  await partner('x', { tags: [] });
  const today = new Date(new Date().toISOString().slice(0, 10));
  const day = (n: number) => new Date(today.getTime() - n * 86_400_000);
  const row = (k: string, n: number, data: object) => ({
    day: day(n),
    brandId: DEFAULT_BRAND_ID,
    affiliateId: p[k]?.id as string,
    ...data,
  });
  await prisma.dailyStat.createMany({
    data: [
      row('a', 0, { purchases: 1, revenueCents: 30_000 }),
      row('a', 6, { purchases: 1, revenueCents: 30_000, refundCents: 5_000 }),
      row('b', 40, { purchases: 3, revenueCents: 90_000 }),
    ],
  });
});

afterAll(async () => {
  await prisma.broadcast.deleteMany({ where: { id: { in: broadcasts } } });
  await prisma.emailMessage.deleteMany({ where: { userId: { in: users } } });
  await prisma.dailyStat.deleteMany({ where: { affiliateId: { in: Object.values(p).map((x) => x.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe('who gets it', () => {
  it('status, tags, countries, groups and managers', async () => {
    expect(await who(seg())).toBe('abc');
    expect(await who(seg({ statuses: ['ACTIVE', 'SUSPENDED'] }))).toBe('abcd');
    expect(await who(seg({ countries: ['ES'] }))).toBe('b');
    expect(await who(seg({ groupIds: ['none'], managerIds: ['none'] }))).toBe('abc');
    expect(await who(seg({ groupIds: ['nosuchgroup'] }))).toBe('');
  });
  it('results, counting partners without any as zero', async () => {
    const rule = (days: number, op: 'gte' | 'lte', value: number) =>
      seg({ rules: [{ measure: 'netSalesCents', days, op, value }] });
    expect(await who(rule(7, 'gte', 55_000))).toBe('a');
    expect(await who(rule(7, 'gte', 55_001))).toBe('');
    expect(await who(rule(30, 'lte', 0))).toBe('bc');
    expect(await who(rule(90, 'gte', 1))).toBe('ab');
    expect(await who(rule(0, 'gte', 60_000))).toBe('b');
  });
  it('only partners the staff member may see', async () => {
    expect(await who(seg(), spain)).toBe('b');
    expect(await who(seg(), p.a?.userId)).toBe('');
  });
});

describe('sending', () => {
  it('once to each, in their language, with a way out; skips those who turned news off', async () => {
    const id = await broadcast();
    expect(await work(id, { batch: 2 })).toEqual({ started: 1, queued: 2, finished: 0, failed: 0 });
    // Someone who joins the segment later is not added
    await prisma.affiliate.update({ where: { id: p.x?.id }, data: { tags: [tag] } });
    expect(await work(id, { batch: 2 })).toMatchObject({ queued: 1, finished: 1 });
    await prisma.affiliate.update({ where: { id: p.x?.id }, data: { tags: [] } });
    expect(await work(id)).toEqual({ started: 0, queued: 0, finished: 0, failed: 0 });
    const list = await mails(id);
    const of = (k: string) => list.find((m) => m.affiliateId === p[k]?.id);
    expect(list).toHaveLength(3);
    expect(of('a')).toMatchObject({ subject: 'News for Jo', locale: 'en', status: 'QUEUED', bulk: true });
    expect(of('b')).toMatchObject({ subject: 'Novedades', locale: 'es' });
    expect(of('c')).toMatchObject({ status: 'SKIPPED', error: 'Turned off by the partner' });
    const notice = await prisma.notification.findFirstOrThrow({ where: { userId: p.a?.userId } });
    expect(notice).toMatchObject({
      category: 'program_news',
      url: '/affiliate/news',
      body: `Your code is BC${run}A. Bye`.replace(run, run.toUpperCase()),
    });

    // Other emails first, then the news
    await queueEmail(prisma, {
      kind: 'payment_failed',
      to: p.a?.email as string,
      userId: p.a?.userId,
      affiliateId: p.a?.id,
      data: { amountCents: 1 },
    });
    const sent: MailMessage[] = [];
    const send = async (m: MailMessage) => {
      sent.push(m);
      return { ok: true, transport: 'log' as const };
    };
    const affiliateIds = Object.values(p).map((x) => x.id);
    await deliverDueEmails(prisma, { send, affiliateIds, bulk: false });
    expect(sent.map((m) => m.subject)).toEqual([expect.stringMatching(/payment/i)]);
    await deliverDueEmails(prisma, { send, affiliateIds, bulk: true, concurrency: 3 });
    expect(sent).toHaveLength(3);
    const a = sent.find((m) => m.subject === 'News for Jo') as MailMessage;
    const token = of('a')?.broadcastRecipient?.token;
    expect(a.headers?.['List-Unsubscribe']).toMatch(new RegExp(`^<http.*/api/unsubscribe\\?t=${token}>$`));
    expect(a.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(a.html).toContain(`/unsubscribe?t=${token}`);
    expect(a.html).toContain('/affiliate/creatives');
    expect(a.text).toContain('Bye');
    expect(sent[0]?.headers).toBeUndefined();
  });

  it('escapes what staff wrote', async () => {
    const id = await broadcast({
      content: { en: { subject: 'a<b', body: '<script>x</script>' } },
      actionUrl: null,
    });
    await work(id);
    let html = '';
    await deliverDueEmails(prisma, {
      affiliateIds: [p.a?.id as string],
      send: async (m) => {
        html = m.html;
        return { ok: true, transport: 'log' };
      },
    });
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('two workers at once still send one each', async () => {
    const id = await broadcast();
    await Promise.all([work(id), work(id), work(id)]);
    await work(id);
    expect(await mails(id)).toHaveLength(3);
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id } })).status).toBe('SENT');
  });

  it('waits for its time, and can be stopped before and during sending', async () => {
    const later = await broadcast({ scheduledAt: new Date(Date.now() + 3_600_000) });
    expect((await work(later)).started).toBe(0);
    expect(await cancelBroadcast(prisma, later)).toBe(0);
    expect(await work(later, { now: new Date(Date.now() + 7_200_000) })).toMatchObject({ started: 0 });

    const id = await broadcast();
    await work(id, { batch: 1 });
    const stopped = (await cancelBroadcast(prisma, id)) as number;
    expect(stopped).toBeGreaterThanOrEqual(2);
    await work(id);
    const list = await mails(id);
    expect(list).toHaveLength(1);
    expect(list[0]?.status).toBe('SKIPPED');
    expect(await cancelBroadcast(prisma, id)).toBeNull();
  });

  it('does not start for someone who lost the right to send, or for nobody', async () => {
    const id = await broadcast({ sentById: spain });
    await prisma.user.update({ where: { id: spain }, data: { staffRole: 'analyst' } });
    expect(await work(id)).toMatchObject({ failed: 1, queued: 0 });
    const none = await broadcast({ segment: seg({ tags: [`none-${run}`] }) as object });
    await work(none);
    expect(await prisma.broadcast.findUniqueOrThrow({ where: { id: none } })).toMatchObject({
      status: 'CANCELLED',
      error: expect.stringMatching(/No partner/),
    });
  });
});
