/**
 * Refer a friend (SPEC RAF-1 to RAF-3, BEY-15): who invited whom, and what both get for it.
 *
 *   friendStep(tx, …)          the event pipeline, for every processed event: links a new trader to
 *                              the one who invited them, makes the rewards of a friend's purchase,
 *                              and takes them back after a refund or chargeback
 *   friendMember(db, …)        a trader's own code, made when they first open the widget
 *   the rest is giving the rewards (./friend-rewards) and showing them (./friend-view)
 *
 * It stands beside the partner programme and never in it: the pipeline gives the sale to a partner
 * (or nobody) before this step runs, and nothing here writes commissions, the ledger, attribution
 * or the partner reports. A reward is one row per purchase and side (unique in the database), so a
 * webhook sent twice, a sync or a second try can never give it again.
 */
import { randomBytes, randomInt } from 'node:crypto';
import type { FriendReward, Prisma, PrismaClient } from '@fb/db';
import { readFriendRules } from '@fb/engine';
import { notifyStaff } from '@fb/mail';
import { friendKeyContext, readFriendLink } from '@fb/shared/friend-tokens';
import {
  cleanFriendCode,
  codeFrom,
  countryAllowed,
  type FriendFraud,
  type FriendLook,
  type FriendRewardTerms,
  type FriendRules,
  type FriendSettings,
  friendFraud,
  friendLook,
  friendSettings,
  isFriendCode,
  OPEN_REWARD_STATES,
  type Refusal,
  rewardRowFor,
  type SkipReason,
} from '@fb/shared/friends';
import { decryptSecret, encryptSecret } from '@fb/shared/secret-box';
import { localDay } from '@fb/shared/time-zone';
import { assessFriend } from './friend-fraud';
import { closeCode, tellWebsite } from './friend-notices';
import { queueWebhook } from './webhooks';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;
const DAY = 86_400_000;

// ─── The programme, its rules and keys ───────────────────────────────

export interface FriendProgramState {
  brandId: string;
  enabled: boolean;
  settings: FriendSettings;
  fraud: FriendFraud;
  look: FriendLook;
}

export async function friendProgram(db: Db, brandId: string): Promise<FriendProgramState> {
  const row = await db.friendProgram.findUnique({ where: { brandId } });
  return {
    brandId,
    enabled: row?.enabled ?? false,
    settings: friendSettings(row?.settings),
    fraud: friendFraud(row?.fraud),
    look: friendLook(row?.look),
  };
}

export interface RulesInForce {
  id: string;
  version: number;
  rules: FriendRules;
}
/** The rules that counted at a moment: the newest approved version that had begun by then. */
export async function friendRulesAt(db: Db, brandId: string, at: Date): Promise<RulesInForce | null> {
  const row = await db.friendRulesVersion.findFirst({
    where: { brandId, status: 'APPROVED', effectiveFrom: { lte: at } },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, rules: true },
  });
  const rules = readFriendRules(row?.rules);
  return row && rules ? { id: row.id, version: row.version, rules } : null;
}

/** The key that signs traders' links, made the first time it is needed. */
export async function friendLinkKey(db: Db, brandId: string): Promise<string> {
  const context = friendKeyContext(brandId, 'link');
  const read = async () =>
    (await db.friendProgram.findUnique({ where: { brandId }, select: { linkKeyEnc: true } }))?.linkKeyEnc;
  let enc = await read();
  if (!enc) {
    const made = encryptSecret(randomBytes(32).toString('base64url'), context);
    await db.friendProgram.upsert({ where: { brandId }, create: { brandId }, update: {} });
    // Another program may have made one meanwhile: the first stays
    await db.friendProgram.updateMany({ where: { brandId, linkKeyEnc: null }, data: { linkKeyEnc: made } });
    enc = (await read()) as string;
  }
  return decryptSecret(enc, context);
}

/** A new key for the website, returned once; the one before works for another day. */
export async function newWidgetKey(prisma: PrismaClient, brandId: string, now = new Date()): Promise<string> {
  const key = `fbw_${randomBytes(32).toString('base64url')}`;
  const enc = encryptSecret(key, friendKeyContext(brandId, 'widget'));
  await prisma.$transaction(async (tx) => {
    const old = await tx.friendProgram.upsert({ where: { brandId }, create: { brandId }, update: {} });
    await tx.friendProgram.update({
      where: { brandId },
      data: {
        widgetKeyEnc: enc,
        widgetKeyChangedAt: now,
        oldWidgetKeyEnc: old.widgetKeyEnc,
        oldWidgetKeyUntil: old.widgetKeyEnc ? new Date(now.getTime() + DAY) : null,
      },
    });
  });
  return key;
}

/** The keys a widget token may be signed with now. */
export async function widgetKeys(db: Db, brandId: string, now = new Date()): Promise<string[]> {
  const row = await db.friendProgram.findUnique({
    where: { brandId },
    select: { widgetKeyEnc: true, oldWidgetKeyEnc: true, oldWidgetKeyUntil: true },
  });
  const context = friendKeyContext(brandId, 'widget');
  return [
    row?.widgetKeyEnc,
    row?.oldWidgetKeyUntil && row.oldWidgetKeyUntil > now ? row.oldWidgetKeyEnc : null,
  ].flatMap((enc) => (enc ? [decryptSecret(enc, context)] : []));
}

/** A code nobody has: no other trader, reward, partner, coupon or promo code a partner asked for. */
export async function freeFriendCode(db: Db, brandId: string, pattern: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const code = codeFrom(pattern, randomInt);
    const taken = await Promise.all([
      db.friendMember.count({ where: { brandId, code } }),
      db.friendCode.count({ where: { brandId, code } }),
      db.affiliate.count({ where: { referralCode: { equals: code, mode: 'insensitive' } } }),
      db.coupon.count({ where: { code: { equals: code, mode: 'insensitive' } } }),
      db.couponRequest.count({ where: { code: { equals: code, mode: 'insensitive' }, status: 'PENDING' } }),
    ]);
    if (taken.every((n) => n === 0)) return code;
  }
  throw new Error('No free code left for this pattern: use more letters and digits');
}

// ─── Who may invite ──────────────────────────────────────────────────

export type MemberCheck =
  | { status: 'ok'; member: { id: string; code: string } }
  | { status: 'not_yet' | 'not_available' };

/** The trader's own membership, made the first time when they may invite. */
export async function friendMember(
  prisma: PrismaClient,
  a: { brandId: string; traderId: string; settings: FriendSettings; rules: FriendRules },
): Promise<MemberCheck> {
  const trader = await prisma.trader.findFirst({
    where: { id: a.traderId, brandId: a.brandId },
    select: {
      id: true,
      country: true,
      emailHash: true,
      affiliateId: true,
      firstPurchaseAt: true,
      friendMember: { select: { id: true, code: true, status: true } },
    },
  });
  if (!trader || trader.friendMember?.status === 'BLOCKED') return { status: 'not_available' };
  // Once in, a later change of who may start does not take a trader's link away
  if (trader.friendMember) return { status: 'ok', member: trader.friendMember };
  const { rules } = a;
  if (!countryAllowed(rules.memberCountries, trader.country)) return { status: 'not_available' };
  if (!rules.partnerTradersInvite && trader.affiliateId) return { status: 'not_available' };
  if (!rules.partnersInvite && trader.emailHash) {
    const [hit] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM affiliates a JOIN users u ON u.id = a.user_id
      WHERE a.brand_id = ${a.brandId}
        AND encode(sha256(convert_to(lower(btrim(u.email)), 'UTF8')), 'hex') = ${trader.emailHash}`;
    if (hit?.n) return { status: 'not_available' };
  }
  if (rules.needsPurchase && !trader.firstPurchaseAt) return { status: 'not_yet' };
  for (let attempt = 1; ; attempt++) {
    try {
      const member = await prisma.friendMember.create({
        data: {
          brandId: a.brandId,
          traderId: trader.id,
          code: await freeFriendCode(prisma, a.brandId, a.settings.codePattern),
        },
        select: { id: true, code: true },
      });
      return { status: 'ok', member };
    } catch (e) {
      // Opened twice at once: the other one made it
      const there = await prisma.friendMember.findUnique({
        where: { traderId: trader.id },
        select: { id: true, code: true },
      });
      if (there) return { status: 'ok', member: there };
      if (attempt >= 3) throw e;
    }
  }
}

// ─── The event pipeline ──────────────────────────────────────────────

/** What the sign-up or checkout said about who invited the trader */
export interface FriendEvidence {
  /** fbp_friend, signed by the tracker */
  token?: string;
  /** A code the friend typed */
  code?: string;
}

type EventRow = NonNullable<Awaited<ReturnType<Tx['platformEvent']['findUnique']>>>;

/** Called by the pipeline for each event it processed, in the same transaction. */
export async function friendStep(
  tx: Tx,
  a: { eventId: string; purchaseId?: string | null; evidence: FriendEvidence; now: Date },
): Promise<void> {
  const ev = await tx.platformEvent.findUniqueOrThrow({ where: { id: a.eventId } });
  if (!ev.traderId || ev.status === 'RECEIVED' || ev.status === 'FAILED') return;
  if (ev.type === 'REFUND' || ev.type === 'CHARGEBACK') {
    if (a.purchaseId) await takeBack(tx, a.purchaseId, ev, a.now);
    return;
  }
  if (ev.type !== 'SIGNUP' && ev.type !== 'PURCHASE' && ev.type !== 'RESET') return;
  if (ev.type !== 'SIGNUP' && ev.coupon) await codeUsed(tx, ev);

  const program = await friendProgram(tx, ev.brandId);
  if (!program.enabled) return;
  const before = await tx.friendReferral.findUnique({
    where: { traderId: ev.traderId },
    select: { status: true },
  });
  const isNew = before?.status !== 'JOINED' && (await link(tx, ev, ev.traderId, program, a.evidence));
  if (!isNew && before?.status !== 'JOINED') return;
  const referral = await tx.friendReferral.findUniqueOrThrow({
    where: { traderId: ev.traderId },
    include: { member: { include: { trader: { select: { externalId: true, platform: true } } } } },
  });
  if (isNew)
    await queueWebhook(
      tx,
      'friend.joined',
      `friend:${referral.id}`,
      {
        trader_id: referral.member.trader.externalId,
        platform: referral.member.trader.platform,
        friend_trader_id: ev.traderExternalId,
        friend_number: referral.number,
        code: referral.member.code,
        at: ev.occurredAt.toISOString(),
      },
      { now: a.now, brandId: ev.brandId },
    );
  // A purchase can arrive before the sign-up that names who invited the buyer
  const sales = isNew
    ? await tx.platformEvent.findMany({
        where: {
          traderId: ev.traderId,
          type: { in: ['PURCHASE', 'RESET'] },
          status: { in: ['PROCESSED', 'UNATTRIBUTED'] },
          occurredAt: { gte: referral.joinedAt },
        },
        orderBy: { occurredAt: 'asc' },
      })
    : ev.type === 'SIGNUP'
      ? []
      : [ev];
  for (const sale of sales) await rewardPurchase(tx, sale, referral, program, a.now);
}

/** Finds who invited a trader from what came with the event. True when the trader is now a friend. */
async function link(
  tx: Tx,
  ev: EventRow,
  traderId: string,
  program: FriendProgramState,
  evidence: FriendEvidence,
): Promise<boolean> {
  const signed = evidence.token ? readFriendLink(evidence.token, await friendLinkKey(tx, ev.brandId)) : null;
  const typed = [evidence.code, ev.coupon].map((c) => cleanFriendCode(c ?? '')).find(isFriendCode);
  const byCode = (c: string) =>
    tx.friendMember.findUnique({
      where: { brandId_code: { brandId: ev.brandId, code: cleanFriendCode(c) } },
      select: { id: true, traderId: true, status: true },
    });
  // A good link first; a bad one does not stop a code the friend also typed
  const tries: { member: NonNullable<Awaited<ReturnType<typeof byCode>>>; via: 'LINK' | 'CODE' }[] = [];
  for (const [code, via] of [
    [signed?.code, 'LINK'],
    [typed, 'CODE'],
  ] as const) {
    const member = code ? await byCode(code) : null;
    if (member) tries.push({ member, via });
  }
  if (!tries.length) return false;

  const trader = await tx.trader.findUniqueOrThrow({
    where: { id: traderId },
    select: { country: true, firstPurchaseAt: true },
  });
  const current = await friendRulesAt(tx, ev.brandId, ev.occurredAt);
  if (!current) return false;
  const refusal = async (t: (typeof tries)[number]): Promise<Refusal | null> => {
    if (t.via === 'LINK' && signed) {
      if (!signed.valid) return 'FORGED';
      const age = ev.occurredAt.getTime() - signed.openedAt.getTime();
      // Up to a day "before" the sign-up is only clocks and time zones that differ
      if (age > program.settings.linkDays * DAY || age < -DAY) return 'EXPIRED';
    }
    if (t.via === 'CODE' && !program.settings.typedCodes) return 'TYPED_OFF';
    if (t.member.traderId === traderId) return 'OWN';
    if (t.member.status === 'BLOCKED') return 'BLOCKED';
    if (trader.firstPurchaseAt && trader.firstPurchaseAt < ev.occurredAt) return 'NOT_NEW';
    if (!countryAllowed(current.rules.friendCountries, trader.country)) return 'COUNTRY';
    return (await invitedBy(tx, t.member.traderId, traderId)) ? 'LOOP' : null;
  };
  const save = (
    t: (typeof tries)[number],
    state: { status: 'JOINED'; number: number } | { status: 'REFUSED'; refusal: Refusal },
  ) => {
    const data = {
      memberId: t.member.id,
      number: null,
      refusal: null,
      ...state,
      via: t.via,
      openedAt: t.via === 'LINK' ? (signed?.openedAt ?? null) : null,
      joinedAt: ev.occurredAt,
    };
    return tx.friendReferral.upsert({
      where: { traderId },
      create: { brandId: ev.brandId, traderId, ...data },
      update: data,
    });
  };
  let refused: { t: (typeof tries)[number]; why: Refusal } | null = null;
  for (const t of tries) {
    const why = await refusal(t);
    if (why) {
      refused ??= { t, why };
      continue;
    }
    // Two friends of one trader at once: numbered one after the other
    await tx.$queryRaw`SELECT id FROM friend_members WHERE id = ${t.member.id} FOR NO KEY UPDATE`;
    const top = await tx.friendReferral.aggregate({
      where: { memberId: t.member.id },
      _max: { number: true },
    });
    await save(t, { status: 'JOINED', number: (top._max.number ?? 0) + 1 });
    return true;
  }
  // Kept with the reason, so staff can answer "why did my friend not count?"
  if (refused) await save(refused.t, { status: 'REFUSED', refusal: refused.why });
  return false;
}

/** Whether `traderId` was invited by `by`, directly or through others. */
async function invitedBy(tx: Tx, traderId: string, by: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ n: number }[]>`
    WITH RECURSIVE up AS (
      SELECT m.trader_id, 1 AS depth FROM friend_referrals r JOIN friend_members m ON m.id = r.member_id
      WHERE r.trader_id = ${traderId} AND r.status = 'JOINED'
      UNION
      SELECT m.trader_id, up.depth + 1 FROM up
      JOIN friend_referrals r ON r.trader_id = up.trader_id AND r.status = 'JOINED'
      JOIN friend_members m ON m.id = r.member_id WHERE up.depth < 100)
    SELECT COUNT(*)::int AS n FROM up WHERE trader_id = ${by}`;
  return !!row?.n;
}

const termsData = (t: FriendRewardTerms) =>
  t.kind === 'DISCOUNT' ? { kind: t.kind, percent: t.percent } : { kind: t.kind, amountCents: t.cents };
export const friendTermsOf = (
  r: Pick<FriendReward, 'kind' | 'percent' | 'amountCents'>,
): FriendRewardTerms =>
  r.kind === 'DISCOUNT'
    ? { kind: 'DISCOUNT', percent: r.percent ?? 0 }
    : { kind: r.kind, cents: r.amountCents ?? 0 };

/** The rewards of one purchase of a friend, by the rules that counted on its day. */
async function rewardPurchase(
  tx: Tx,
  ev: EventRow,
  referral: { id: string; memberId: string; traderId: string; joinedAt: Date },
  program: FriendProgramState,
  now: Date,
): Promise<void> {
  if (ev.status !== 'PROCESSED' && ev.status !== 'UNATTRIBUTED') return;
  if (ev.occurredAt < referral.joinedAt) return;
  const sale = ev.netBaseCents ?? 0;
  const current = await friendRulesAt(tx, ev.brandId, ev.occurredAt);
  if (!current || sale <= 0 || sale < current.rules.minSaleCents) return;
  const { rules } = current;
  if (ev.type === 'RESET' && !rules.resets) return;
  // The partner is paid for this sale already
  if (ev.affiliateId && !rules.partnerTradersCount) return;
  const row = rewardRowFor(rules, ev.productId);
  if (!row) return;

  // Two friends buying at once count one after the other against the limits
  await tx.$queryRaw`SELECT id FROM friend_members WHERE id = ${referral.memberId} FOR NO KEY UPDATE`;
  const member = await tx.friendMember.findUniqueOrThrow({ where: { id: referral.memberId } });
  const earlier = await tx.friendReward.findMany({
    where: { referralId: referral.id, eventId: { not: ev.id }, status: { not: 'TAKEN_BACK' } },
    distinct: ['eventId'],
    select: { id: true },
  });
  if (rules.purchasesPerFriend && earlier.length >= rules.purchasesPerFriend) return;
  if (await refunded(tx, ev, rules)) return;

  const brand = await tx.brand.findUniqueOrThrow({
    where: { id: ev.brandId },
    select: { baseCurrency: true, timeZone: true },
  });
  const blocked = member.status === 'BLOCKED';
  const limit = async (): Promise<SkipReason | null> => {
    if (blocked) return 'BLOCKED';
    if (rules.perMonth == null && rules.total == null) return null;
    const counted = await tx.friendReward.findMany({
      where: { memberId: member.id, side: 'REFERRER', status: { notIn: ['REJECTED', 'TAKEN_BACK'] } },
      select: { purchasedAt: true },
    });
    if (rules.total != null && counted.length >= rules.total) return 'LIMIT_TOTAL';
    const month = (d: Date) => localDay(d, brand.timeZone).slice(0, 7);
    const inMonth = counted.filter((c) => month(c.purchasedAt) === month(ev.occurredAt)).length;
    return rules.perMonth != null && inMonth >= rules.perMonth ? 'LIMIT_MONTH' : null;
  };
  const shared = {
    brandId: ev.brandId,
    referralId: referral.id,
    memberId: member.id,
    eventId: ev.id,
    rulesId: current.id,
    saleCents: sale,
    currency: brand.baseCurrency,
    codeDays: rules.codeDays,
    purchasedAt: ev.occurredAt,
    dueAt: new Date(ev.occurredAt.getTime() + rules.waitDays * DAY),
  };
  const state = (reason: SkipReason | null) =>
    reason ? { status: 'REJECTED' as const, reason } : { status: 'WAITING' as const };
  const data: Prisma.FriendRewardCreateManyInput[] = [];
  if (row.referrer)
    data.push({
      ...shared,
      side: 'REFERRER',
      traderId: member.traderId,
      ...termsData(row.referrer),
      ...state(await limit()),
    });
  // The friend bought in good faith: a trader over their limit does not cost them anything
  if (row.friend)
    data.push({
      ...shared,
      side: 'FRIEND',
      traderId: referral.traderId,
      ...termsData(row.friend),
      ...state(blocked ? 'BLOCKED' : null),
    });
  const made = await tx.friendReward.createMany({ data, skipDuplicates: true });
  if (!made.count || data.every((d) => d.status === 'REJECTED')) return;

  const risk = await assessFriend(
    tx,
    {
      memberId: member.id,
      inviterId: member.traderId,
      friendId: referral.traderId,
      joinedAt: referral.joinedAt,
    },
    program.fraud,
  );
  if (risk.score < program.fraud.threshold) return;
  await tx.friendReward.updateMany({
    where: { eventId: ev.id, status: 'WAITING' },
    data: { status: 'REVIEW' },
  });
  await tx.friendReview.create({
    data: {
      brandId: ev.brandId,
      eventId: ev.id,
      referralId: referral.id,
      score: risk.score,
      threshold: program.fraud.threshold,
      reasons: risk.reasons as unknown as Prisma.InputJsonArray,
    },
  });
  await notifyStaff(tx, {
    permission: 'fraud.review',
    affiliateId: null,
    category: 'fraud',
    kind: 'staff.friend_review',
    title: 'A friend’s purchase is held for review',
    body: ev.traderExternalId ? `Trader ${ev.traderExternalId}` : null,
    url: '/admin/fraud?tab=friends',
    dedupeKey: `friend_review:${ev.id}`,
    now,
  });
}

// ─── Refunds ─────────────────────────────────────────────────────────

/** Whether what came back on a purchase takes its rewards back, by the rules of the purchase. */
async function refunded(tx: Tx, sale: EventRow, rules: FriendRules): Promise<boolean> {
  const back = await tx.platformEvent.findMany({
    where: {
      brandId: sale.brandId,
      traderId: sale.traderId,
      source: { in: [sale.source, 'manual'] },
      type: { in: ['REFUND', 'CHARGEBACK'] },
      status: { notIn: ['RECEIVED', 'FAILED'] },
      orderId: { in: [sale.externalId, sale.orderId].filter((x): x is string => !!x) },
    },
    select: { type: true, amountCents: true },
  });
  if (!back.length) return false;
  if (rules.partialRefund === 'TAKE_BACK' || back.some((b) => b.type === 'CHARGEBACK')) return true;
  const total = back.reduce((s, b) => s + (b.amountCents ?? sale.amountCents ?? 0), 0);
  return total >= (sale.amountCents ?? 0);
}

async function takeBack(tx: Tx, purchaseId: string, refund: EventRow, now: Date): Promise<void> {
  const rewards = await tx.friendReward.findMany({
    where: { eventId: purchaseId, status: { in: OPEN_REWARD_STATES } },
    include: { rules: { select: { rules: true } }, event: true },
  });
  const [first] = rewards;
  const rules = first && readFriendRules(first.rules.rules);
  if (!first || !rules || !(await refunded(tx, first.event, rules))) return;
  for (const r of rewards) {
    // Checked again as it is written: staff or the worker may be giving it right now
    const moved = await tx.friendReward.updateManyAndReturn({
      where: { id: r.id, status: { in: OPEN_REWARD_STATES } },
      data: { status: 'TAKEN_BACK', takenBackAt: now, refundEventId: refund.id, error: null },
      select: { givenAt: true },
    });
    if (!moved[0]) continue;
    await closeCode(tx, [r.id], now);
    // The website only has something to undo when it was told of the reward
    if (moved[0].givenAt) await tellWebsite(tx, 'friend_reward.taken_back', r.id, now);
  }
  await tx.friendReview.updateMany({
    where: { eventId: purchaseId, status: 'PENDING' },
    data: { status: 'REJECTED', note: 'The purchase was refunded', decidedAt: now },
  });
}

/** A purchase made with a code of refer a friend: counted on the code, so its cost can be seen. */
async function codeUsed(tx: Tx, ev: EventRow): Promise<void> {
  const code = cleanFriendCode(ev.coupon ?? '');
  if (!isFriendCode(code)) return;
  await tx.friendCode.updateMany({
    where: { brandId: ev.brandId, code },
    data: { uses: { increment: 1 }, usedAt: ev.occurredAt },
  });
}
