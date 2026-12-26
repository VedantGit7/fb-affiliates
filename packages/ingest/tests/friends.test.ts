/**
 * Refer a friend (RAF-1 to RAF-3) against the real database, in a brand of its own, so the switch,
 * the rules and the rewards never touch anything else in the shared database.
 */
import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@fb/db';
import type { CanonicalEvent } from '@fb/platforms';
import { signFriendLink } from '@fb/shared/friend-tokens';
import {
  DEFAULT_FRIEND_SETTINGS,
  EXAMPLE_RULES,
  type FriendRules,
  type FriendSettings,
} from '@fb/shared/friends';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decideFriendReview,
  decideFriendRewards,
  friendLinkKey,
  friendMember,
  friendProgram,
  friendRulesAt,
  friendWidgetView,
  type IngestContext,
  ingestEvent,
  newWidgetKey,
  setMemberStatus,
  settleFriendRewards,
  widgetKeys,
} from '../src';

const prisma = createPrismaClient();
const run = randomBytes(4).toString('hex');
const brandId = `raf${run}`;
const source = `raf_${run}`;
const ctx: IngestContext = { brandId, source, connectorId: null, traderPlatform: source };
const users: string[] = [];
let key = '';
let partnerId = '';
let small = '';
let big = '';
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;
const at = (d: string) => new Date(`${d}T12:00:00Z`);
const DAY = 86_400_000;

const send = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type'>) =>
  ingestEvent(
    prisma,
    { externalId: uid('ev'), occurredAt: at('2026-11-02'), trader: { externalId: uid('tr') }, raw: {}, ...e },
    ctx,
  );
const buy = (trader: string, e: Partial<CanonicalEvent> = {}) =>
  send({
    type: 'PURCHASE',
    trader: { externalId: trader },
    product: { externalId: small },
    amountCents: 10_000,
    currency: 'USD',
    ...e,
  });

let version = 0;
/** New rules from the start of time; the newest version counts. */
async function rules(change: Partial<FriendRules> = {}, effectiveFrom = new Date('2020-01-01')) {
  version++;
  return prisma.friendRulesVersion.create({
    data: {
      brandId,
      version,
      effectiveFrom,
      rules: { ...EXAMPLE_RULES, perMonth: null, ...change } as object,
    },
  });
}
const settings = (change: Partial<FriendSettings> = {}, enabled = true) =>
  prisma.friendProgram.update({
    where: { brandId },
    data: { enabled, settings: { ...DEFAULT_FRIEND_SETTINGS, traderPlatform: source, ...change } as object },
  });

/** A trader who bought long ago and has a code. */
async function inviter(email?: string, client?: CanonicalEvent['client']) {
  const externalId = uid('inv');
  await buy(externalId, {
    occurredAt: at('2026-10-01'),
    trader: { externalId, email },
    client,
  });
  const trader = await prisma.trader.findFirstOrThrow({ where: { brandId, externalId } });
  const program = await friendProgram(prisma, brandId);
  const r = await friendMember(prisma, {
    brandId,
    traderId: trader.id,
    settings: program.settings,
    rules: { ...EXAMPLE_RULES },
  });
  if (r.status !== 'ok') throw new Error(`not a member: ${r.status}`);
  return { ...r.member, traderId: trader.id, externalId };
}
const tokenOf = (code: string, opened = at('2026-11-01')) => signFriendLink(code, opened, key);
/** A friend who signs up with the trader's link. */
async function friendOf(code: string, e: Partial<CanonicalEvent> = {}) {
  const externalId = e.trader?.externalId ?? uid('fr');
  await send({
    type: 'SIGNUP',
    attribution: { friendToken: tokenOf(code) },
    ...e,
    trader: { ...e.trader, externalId },
  });
  return externalId;
}
const referral = (externalId: string) =>
  prisma.friendReferral.findFirst({ where: { brandId, trader: { externalId } } });
const rewards = (memberId: string) =>
  prisma.friendReward.findMany({
    where: { memberId },
    orderBy: [{ purchasedAt: 'asc' }, { side: 'asc' }],
  });

beforeAll(async () => {
  await prisma.brand.create({ data: { id: brandId, name: `Refer a friend ${run}` } });
  await prisma.friendProgram.create({ data: { brandId } });
  key = await friendLinkKey(prisma, brandId);
  small = uid('small');
  big = uid('big');
  await prisma.product.createMany({
    data: [
      { brandId, externalId: small, name: 'Small challenge', priceCents: 10_000 },
      { brandId, externalId: big, name: 'Big challenge', priceCents: 50_000 },
    ],
  });
  const user = await prisma.user.create({
    data: { email: `raf.${run}@fb.test`, name: 'Partner', role: 'AFFILIATE', status: 'ACTIVE' },
  });
  users.push(user.id);
  const a = await prisma.affiliate.create({
    data: {
      status: 'ACTIVE',
      brandId,
      userId: user.id,
      referralCode: `RAF${run.toUpperCase()}`,
      payoutDetails: {},
    },
  });
  partnerId = a.id;
});
beforeEach(async () => {
  vi.unstubAllEnvs();
  await settings();
  await rules();
});
afterAll(async () => {
  await prisma.friendReward.deleteMany({ where: { brandId } });
  await prisma.friendReview.deleteMany({ where: { brandId } });
  await prisma.webhookEndpoint.deleteMany({ where: { brandId } });
  await prisma.commission.deleteMany({ where: { affiliateId: partnerId } });
  await prisma.platformEvent.deleteMany({ where: { brandId } });
  await prisma.trader.deleteMany({ where: { brandId } });
  await prisma.product.deleteMany({ where: { brandId } });
  await prisma.friendRulesVersion.deleteMany({ where: { brandId } });
  await prisma.friendProgram.deleteMany({ where: { brandId } });
  await prisma.notification.deleteMany({ where: { dedupeKey: { contains: brandId } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  // The worker's integrity check may have looked at the brand while the test ran
  await prisma.integrityCheck.deleteMany({ where: { brandId } });
  await prisma.brand.delete({ where: { id: brandId } });
  await prisma.$disconnect();
});

describe('a friend joins and buys', () => {
  it('links the friend and gives both sides their reward once', async () => {
    const m = await inviter();
    const friend = await friendOf(m.code);
    expect(await referral(friend)).toMatchObject({ status: 'JOINED', number: 1, via: 'LINK' });

    const event = {
      externalId: uid('order'),
      occurredAt: at('2026-11-05'),
    };
    await buy(friend, event);
    await buy(friend, event); // the same webhook again
    const rows = await rewards(m.id);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.side === 'REFERRER')).toMatchObject({
      traderId: m.traderId,
      kind: 'DISCOUNT',
      percent: 20,
      saleCents: 10_000,
      status: 'WAITING',
      dueAt: new Date(at('2026-11-05').getTime() + 14 * DAY),
    });
    expect(rows.find((r) => r.side === 'FRIEND')).toMatchObject({ percent: 10, status: 'WAITING' });

    // Their next purchase gives nothing: one purchase per friend
    await buy(friend, { occurredAt: at('2026-11-06') });
    expect(await rewards(m.id)).toHaveLength(2);
  });

  it('moves on after the waiting time, gets a code and is given once', async () => {
    const m = await inviter();
    const friend = await friendOf(m.code);
    await buy(friend, { occurredAt: at('2026-11-05') });
    const only = { memberIds: [m.id] };
    expect((await settleFriendRewards(prisma, { ...only, now: at('2026-11-18') })).due).toBe(0);
    expect((await settleFriendRewards(prisma, { ...only, now: at('2026-11-20') })).due).toBe(2);
    expect((await rewards(m.id)).map((r) => r.status)).toEqual(['TO_APPROVE', 'TO_APPROVE']);

    const ids = (await rewards(m.id)).map((r) => r.id);
    await decideFriendRewards(prisma, { brandId, ids, action: 'approve' });
    expect((await settleFriendRewards(prisma, { ...only, now: at('2026-11-21') })).given).toBe(2);
    expect((await settleFriendRewards(prisma, { ...only, now: at('2026-11-21') })).given).toBe(0);
    const codes = await prisma.friendCode.findMany({ where: { rewardId: { in: ids } } });
    expect(codes).toHaveLength(2);
    expect(codes.every((c) => /^THANKS-[A-Z2-9]{8}$/.test(c.code) && c.maxUses === 1)).toBe(true);
    expect(codes[0]?.expiresAt).toEqual(new Date(at('2026-11-21').getTime() + 90 * DAY));
  });

  it('approves by itself when staff chose that', async () => {
    await settings({ approval: 'AUTO' });
    const m = await inviter();
    await buy(await friendOf(m.code), { occurredAt: at('2026-11-05') });
    const r = await settleFriendRewards(prisma, { memberIds: [m.id], now: at('2026-11-20') });
    expect(r).toEqual({ due: 2, given: 2 });
  });

  it('takes a typed code instead of the link, also as the promo code of the purchase', async () => {
    const m = await inviter();
    const friend = uid('fr');
    await buy(friend, { attribution: { promoCode: m.code.toLowerCase() } });
    expect(await referral(friend)).toMatchObject({ status: 'JOINED', via: 'CODE' });
    expect(await rewards(m.id)).toHaveLength(2);

    await settings({ typedCodes: false });
    const other = uid('fr');
    await buy(other, { attribution: { friendCode: m.code } });
    expect(await referral(other)).toMatchObject({ status: 'REFUSED', refusal: 'TYPED_OFF' });
  });

  it('rewards a purchase that arrived before the sign-up', async () => {
    const m = await inviter();
    const friend = uid('fr');
    await buy(friend, { occurredAt: at('2026-11-03') });
    expect(await rewards(m.id)).toHaveLength(0);
    await friendOf(m.code, { occurredAt: at('2026-11-02'), trader: { externalId: friend } });
    expect(await rewards(m.id)).toHaveLength(2);
  });

  it('does nothing while it is off', async () => {
    const m = await inviter();
    await settings({}, false);
    const friend = await friendOf(m.code);
    expect(await referral(friend)).toBeNull();
  });
});

describe('who does not count', () => {
  it('refuses a forged, old or own link, and somebody who bought before', async () => {
    const m = await inviter();
    const real = tokenOf(m.code);
    const other = await inviter();
    const forged = real.replace(m.code, other.code); // another trader's code on this signature
    const cases: [string, Partial<CanonicalEvent>][] = [
      ['FORGED', { attribution: { friendToken: forged } }],
      ['EXPIRED', { attribution: { friendToken: tokenOf(m.code, at('2026-09-01')) } }],
    ];
    for (const [why, e] of cases) {
      const friend = uid('fr');
      await send({ type: 'SIGNUP', trader: { externalId: friend }, ...e });
      expect(await referral(friend)).toMatchObject({ status: 'REFUSED', refusal: why, number: null });
      await buy(friend);
    }
    await friendOf(m.code, { trader: { externalId: m.externalId } });
    expect(await referral(m.externalId)).toMatchObject({ refusal: 'OWN' });
    await friendOf(m.code, { trader: { externalId: other.externalId } });
    expect(await referral(other.externalId)).toMatchObject({ refusal: 'NOT_NEW' });
    expect(await rewards(m.id)).toHaveLength(0);
    expect(await rewards(other.id)).toHaveLength(0);
  });

  it('refuses two traders who invite each other', async () => {
    await rules({ needsPurchase: false });
    const m = await inviter();
    const friend = await friendOf(m.code);
    const trader = await prisma.trader.findFirstOrThrow({ where: { brandId, externalId: friend } });
    const back = await friendMember(prisma, {
      brandId,
      traderId: trader.id,
      settings: (await friendProgram(prisma, brandId)).settings,
      rules: { ...EXAMPLE_RULES, needsPurchase: false },
    });
    if (back.status !== 'ok') throw new Error('not a member');
    await prisma.trader.update({ where: { id: m.traderId }, data: { firstPurchaseAt: null } });
    await friendOf(back.member.code, { trader: { externalId: m.externalId } });
    expect(await referral(m.externalId)).toMatchObject({ refusal: 'LOOP' });
  });

  it('goes by the country, the smallest sale and the product', async () => {
    const productId = (await prisma.product.findFirstOrThrow({ where: { brandId, externalId: big } })).id;
    await rules({
      friendCountries: { mode: 'except', codes: ['FR'] },
      minSaleCents: 5_000,
      rewards: [
        { id: 'b', productIds: [productId], referrer: { kind: 'CREDIT', cents: 5_000 }, friend: null },
        ...EXAMPLE_RULES.rewards,
      ],
    });
    const m = await inviter();
    const french = await friendOf(m.code, { trader: { externalId: uid('fr'), country: 'FR' } });
    expect(await referral(french)).toMatchObject({ refusal: 'COUNTRY' });
    const friend = await friendOf(m.code);
    await buy(friend, { amountCents: 4_000 });
    expect(await rewards(m.id)).toHaveLength(0);
    await buy(friend, { product: { externalId: big }, amountCents: 50_000 });
    expect(await rewards(m.id)).toMatchObject([{ side: 'REFERRER', kind: 'CREDIT', amountCents: 5_000 }]);
  });

  it('counts by the rules of the day of the purchase', async () => {
    await rules(
      { rewards: [{ ...EXAMPLE_RULES.rewards[0]!, referrer: { kind: 'DISCOUNT', percent: 30 } }] },
      at('2026-11-10'),
    );
    const m = await inviter();
    const [early, late] = [await friendOf(m.code), await friendOf(m.code)];
    await buy(early, { occurredAt: at('2026-11-09') });
    await buy(late, { occurredAt: at('2026-11-11') });
    const mine = (await rewards(m.id)).filter((r) => r.side === 'REFERRER');
    expect(mine.map((r) => r.percent)).toEqual([20, 30]);
    expect((await friendRulesAt(prisma, brandId, at('2026-11-09')))?.rules.rewards[0]?.referrer).toEqual({
      kind: 'DISCOUNT',
      percent: 20,
    });
  });

  it('stops at the limits for the trader, and still rewards the friend', async () => {
    await rules({ perMonth: 1, total: 2 });
    const m = await inviter();
    const days = ['2026-11-03', '2026-11-04', '2026-12-03', '2027-01-03'];
    for (const d of days) await buy(await friendOf(m.code), { occurredAt: at(d) });
    const rows = await rewards(m.id);
    expect(rows.filter((r) => r.side === 'REFERRER').map((r) => r.reason)).toEqual([
      null,
      'LIMIT_MONTH',
      null,
      'LIMIT_TOTAL',
    ]);
    expect(rows.filter((r) => r.side === 'FRIEND').map((r) => r.status)).toEqual(days.map(() => 'WAITING'));
  });
});

describe('partners', () => {
  it('leaves a partner’s trader and the partner totals alone', async () => {
    const m = await inviter();
    const referralCode = `RAF${run.toUpperCase()}`;
    const friend = await friendOf(m.code, {
      attribution: { friendToken: tokenOf(m.code), referralCode },
    });
    const trader = await prisma.trader.findFirstOrThrow({ where: { brandId, externalId: friend } });
    expect(trader.affiliateId).toBe(partnerId);
    expect(await referral(friend)).toMatchObject({ status: 'JOINED' });
    const r = await buy(friend);
    expect(r.affiliateId).toBe(partnerId);
    // The partner is paid for this sale already, unless staff say both count
    expect(await rewards(m.id)).toHaveLength(0);

    await rules({ partnerTradersCount: true });
    const ledger = () => prisma.commission.count({ where: { affiliateId: partnerId } });
    const before = await ledger();
    await buy(friend, { occurredAt: at('2026-11-07') });
    expect(await rewards(m.id)).toHaveLength(2);
    expect(await ledger()).toBe(before);
    // A trader who came through nobody still belongs to nobody
    const direct = await friendOf(m.code);
    expect((await buy(direct)).affiliateId).toBeNull();
  });

  it('keeps people with a partner account out, unless staff let them', async () => {
    const program = await friendProgram(prisma, brandId);
    const externalId = uid('p');
    await buy(externalId, { trader: { externalId, email: `RAF.${run}@fb.test` } });
    const trader = await prisma.trader.findFirstOrThrow({ where: { brandId, externalId } });
    const check = (rules: FriendRules) =>
      friendMember(prisma, { brandId, traderId: trader.id, settings: program.settings, rules });
    expect(await check(EXAMPLE_RULES)).toEqual({ status: 'not_available' });
    expect(await check({ ...EXAMPLE_RULES, partnersInvite: true })).toMatchObject({ status: 'ok' });
  });
});

describe('refunds', () => {
  it('takes both rewards back, closes their codes and tells the website once', async () => {
    await settings({ approval: 'AUTO', creditBy: 'WEBSITE' });
    await rules({
      rewards: [
        {
          id: 'x',
          productIds: [],
          referrer: { kind: 'CREDIT', cents: 2_500 },
          friend: { kind: 'DISCOUNT', percent: 10 },
        },
      ],
    });
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        brandId,
        name: 'Site',
        url: 'https://example.test/hook',
        secretEnc: 'x',
        events: ['friend.joined', 'friend_reward.given', 'friend_reward.taken_back'],
      },
    });
    const m = await inviter();
    const friend = await friendOf(m.code);
    const order = uid('order');
    await buy(friend, { externalId: order });
    await settleFriendRewards(prisma, { memberIds: [m.id], now: at('2026-11-20') });
    let rows = await rewards(m.id);
    expect(rows.find((r) => r.side === 'REFERRER')?.status).toBe('GIVEN');
    expect(rows.find((r) => r.side === 'FRIEND')?.status).toBe('APPROVED'); // its code waits for the platform

    const refund = { type: 'REFUND' as const, orderId: order, externalId: uid('re') };
    const trader = { externalId: friend };
    await send({ ...refund, trader, amountCents: 1_000, currency: 'USD', occurredAt: at('2026-11-21') });
    await send({ ...refund, trader, amountCents: 1_000, currency: 'USD', occurredAt: at('2026-11-21') });
    rows = await rewards(m.id);
    expect(rows.map((r) => r.status)).toEqual(['TAKEN_BACK', 'TAKEN_BACK']);
    expect(rows.every((r) => r.refundEventId && r.takenBackAt)).toBe(true);
    const code = await prisma.friendCode.findFirstOrThrow({
      where: { rewardId: { in: rows.map((r) => r.id) } },
    });
    expect(code.active).toBe(false);
    const told = await prisma.webhookDelivery.findMany({ where: { endpointId: endpoint.id } });
    expect(told.map((d) => d.eventType).sort()).toEqual([
      'friend.joined',
      'friend_reward.given',
      'friend_reward.taken_back',
    ]);
    // Nothing is given again afterwards
    expect(await settleFriendRewards(prisma, { memberIds: [m.id], now: at('2026-12-20') })).toEqual({
      due: 0,
      given: 0,
    });
    await prisma.webhookEndpoint.delete({ where: { id: endpoint.id } });
  });

  it('keeps the reward after a part refund when the rules say so, never after a chargeback', async () => {
    await rules({ partialRefund: 'KEEP' });
    const m = await inviter();
    const back = async (type: 'REFUND' | 'CHARGEBACK', orderId: string, trader: string, cents: number) =>
      send({ type, orderId, trader: { externalId: trader }, amountCents: cents, currency: 'USD' });
    const [a, b] = [await friendOf(m.code), await friendOf(m.code)];
    const [orderA, orderB] = [uid('order'), uid('order')];
    await buy(a, { externalId: orderA });
    await buy(b, { externalId: orderB });
    await back('REFUND', orderA, a, 4_000);
    expect((await rewards(m.id)).every((r) => r.status === 'WAITING')).toBe(true);
    await back('REFUND', orderA, a, 6_000);
    await back('CHARGEBACK', orderB, b, 1_000);
    expect((await rewards(m.id)).every((r) => r.status === 'TAKEN_BACK')).toBe(true);
  });

  it('lets the next purchase count after a refunded one', async () => {
    const m = await inviter();
    const friend = await friendOf(m.code);
    const order = uid('order');
    await buy(friend, { externalId: order });
    await send({
      type: 'REFUND',
      orderId: order,
      trader: { externalId: friend },
      occurredAt: at('2026-11-03'),
    });
    await buy(friend, { occurredAt: at('2026-11-04') });
    const rows = await rewards(m.id);
    expect(rows.map((r) => r.status)).toEqual(['TAKEN_BACK', 'TAKEN_BACK', 'WAITING', 'WAITING']);
  });
});

describe('fraud', () => {
  it('holds a trader who invites themselves, and staff decide', async () => {
    const m = await inviter(`self.${run}@gmail.com`, {
      paymentFingerprint: `card-${run}`,
      ip: '203.0.113.9',
    });
    const friend = await friendOf(m.code, {
      trader: { externalId: uid('fr'), email: `s.elf.${run}+2@gmail.com` },
    });
    const sale = await buy(friend, { client: { paymentFingerprint: `card-${run}` } });
    const review = await prisma.friendReview.findUniqueOrThrow({ where: { eventId: sale.eventId } });
    expect(review).toMatchObject({ status: 'PENDING', score: 100 });
    expect((review.reasons as { key: string }[]).map((r) => r.key)).toEqual(['same_payment', 'same_email']);
    expect((await rewards(m.id)).every((r) => r.status === 'REVIEW')).toBe(true);
    // Held ones do not move on by themselves
    expect((await settleFriendRewards(prisma, { memberIds: [m.id], now: at('2027-01-01') })).due).toBe(0);

    await expect(
      decideFriendReview(prisma, { brandId, reviewId: review.id, approve: false }),
    ).rejects.toThrow(/Write why/);
    await decideFriendReview(prisma, { brandId, reviewId: review.id, approve: false, note: 'Same card' });
    expect(await rewards(m.id)).toMatchObject([
      { status: 'REJECTED', reason: 'FRAUD', note: 'Same card' },
      { status: 'REJECTED', reason: 'FRAUD' },
    ]);
    await expect(decideFriendReview(prisma, { brandId, reviewId: review.id, approve: true })).rejects.toThrow(
      /decided already/,
    );
  });

  it('holds friends who share a device, and lets approved ones go on', async () => {
    const m = await inviter();
    const client = { deviceId: `dev-${run}` };
    const [a, b] = [await friendOf(m.code, { client }), await friendOf(m.code, { client })];
    const sale = await buy(a, { client });
    const review = await prisma.friendReview.findUniqueOrThrow({ where: { eventId: sale.eventId } });
    expect(review.reasons).toMatchObject([
      { key: 'shared_between_friends', points: 50, detail: expect.stringContaining('friend 2') },
    ]);
    await decideFriendReview(prisma, { brandId, reviewId: review.id, approve: true });
    expect((await rewards(m.id)).every((r) => r.status === 'WAITING')).toBe(true);
    expect(await referral(b)).toMatchObject({ number: 2 });
  });

  it('refuses a blocked trader’s rewards and new friends', async () => {
    const m = await inviter();
    await buy(await friendOf(m.code));
    await expect(setMemberStatus(prisma, { brandId, memberId: m.id, block: true })).rejects.toThrow(/why/);
    const r = await setMemberStatus(prisma, { brandId, memberId: m.id, block: true, reason: 'Fake friends' });
    expect(r.refused).toBe(1);
    const rows = await rewards(m.id);
    expect(rows.find((x) => x.side === 'REFERRER')).toMatchObject({ status: 'REJECTED', reason: 'BLOCKED' });
    expect(await referral(await friendOf(m.code))).toMatchObject({ refusal: 'BLOCKED' });
  });
});

describe('giving', () => {
  it('asks for a reference, and pays no cash while it is off on the server', async () => {
    await rules({
      rewards: [{ id: 'c', productIds: [], referrer: { kind: 'CASH', cents: 1_500 }, friend: null }],
    });
    const m = await inviter();
    await buy(await friendOf(m.code));
    await settleFriendRewards(prisma, { memberIds: [m.id], now: at('2026-12-01') });
    const ids = (await rewards(m.id)).map((r) => r.id);
    await decideFriendRewards(prisma, { brandId, ids, action: 'approve' });
    expect((await settleFriendRewards(prisma, { memberIds: [m.id] })).given).toBe(0);
    const give = (reference?: string) =>
      decideFriendRewards(prisma, { brandId, ids, action: 'given', reference });
    await expect(give()).rejects.toThrow(/reference/);
    await expect(give('PP-1')).rejects.toThrow(/switched off/);
    vi.stubEnv('FRIENDS_ALLOW_CASH', 'true');
    expect(await give('PP-1')).toEqual(ids);
    expect(await rewards(m.id)).toMatchObject([{ status: 'GIVEN', reference: 'PP-1' }]);
    await expect(give('PP-1')).rejects.toThrow(/changed meanwhile/);
    await expect(decideFriendRewards(prisma, { brandId: 'fb', ids, action: 'approve' })).rejects.toThrow(
      /not found/,
    );
  });

  it('says why credit through the website waits', async () => {
    await settings({ approval: 'AUTO', creditBy: 'WEBSITE' });
    await rules({
      rewards: [{ id: 'c', productIds: [], referrer: { kind: 'CREDIT', cents: 1_500 }, friend: null }],
    });
    const m = await inviter();
    await buy(await friendOf(m.code));
    await settleFriendRewards(prisma, { memberIds: [m.id], now: at('2026-12-01') });
    expect(await rewards(m.id)).toMatchObject([
      { status: 'APPROVED', error: expect.stringContaining('No webhook') },
    ]);
  });
});

describe('the widget', () => {
  const view = async (traderExternalId: string, now = at('2026-11-10')) =>
    (await friendWidgetView(prisma, { brandId, traderExternalId, now })).view;

  it('shows the trader their link, friends and rewards, and nobody’s details', async () => {
    const m = await inviter();
    const friend = await friendOf(m.code, {
      trader: { externalId: uid('fr'), email: `secret.${run}@fb.test`, name: 'Secret Name' },
    });
    await friendOf(m.code);
    await buy(friend, { occurredAt: at('2026-11-05') });
    const v = await view(m.externalId);
    expect(v).toMatchObject({
      status: 'ok',
      code: m.code,
      link: expect.stringMatching(new RegExp(`/f/${m.code}$`)),
      totals: { friends: 2, bought: 1, waiting: 1, given: 0 },
      friends: [
        { number: 2, state: 'joined' },
        { number: 1, state: 'bought' },
      ],
      rewards: [{ friend: 1, state: 'waiting', terms: { kind: 'DISCOUNT', percent: 20 }, code: null }],
    });
    expect(JSON.stringify(v)).not.toMatch(/secret|fr-/i);
    // The friend bought, so they can invite too, and see what they get for joining
    expect(await view(friend)).toMatchObject({ status: 'ok', rewards: [{ friend: null }] });
  });

  it('says when a trader cannot invite yet, or not at all', async () => {
    expect(await view('nobody')).toMatchObject({ status: 'not_yet', code: '' });
    const fresh = uid('tr');
    await send({ type: 'SIGNUP', trader: { externalId: fresh } });
    expect((await view(fresh)).status).toBe('not_yet');
    const m = await inviter();
    await setMemberStatus(prisma, { brandId, memberId: m.id, block: true, reason: 'x' });
    expect((await view(m.externalId)).status).toBe('not_available');
    await settings({}, false);
    expect((await view(m.externalId)).status).toBe('off');
  });

  it('makes one code for a trader who opens it twice at once', async () => {
    const externalId = uid('tr');
    await buy(externalId);
    const codes = await Promise.all([1, 2, 3].map(() => view(externalId)));
    expect(new Set(codes.map((c) => c.code)).size).toBe(1);
    expect(codes[0]?.code).toMatch(/^FRIEND-[A-Z2-9]{6}$/);
  });

  it('keeps the old website key for a day after a new one', async () => {
    const now = at('2026-11-01');
    const first = await newWidgetKey(prisma, brandId, now);
    const second = await newWidgetKey(prisma, brandId, now);
    expect(await widgetKeys(prisma, brandId, now)).toEqual([second, first]);
    expect(await widgetKeys(prisma, brandId, new Date(now.getTime() + 2 * DAY))).toEqual([second]);
  });
});
