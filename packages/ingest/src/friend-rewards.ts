/**
 * Giving refer-a-friend rewards (SPEC RAF-2):
 *
 *   settleFriendRewards(db)   the worker: rewards whose waiting time is over go to staff (or on by
 *                             themselves); approved ones get their code, or the website is told
 *   pushFriendCodes(db)       the worker: traders' codes and reward codes to the trading platform;
 *                             a reward is given once the platform has its code
 *   decideFriendReview, decideFriendRewards, setMemberStatus    staff
 *
 * Discounts and credit are codes on the platform (or credit through a webhook to the website).
 * Cash is paid by staff outside the system and marked here; it never enters the partners' ledger.
 */
import type { FriendCode, Prisma, PrismaClient } from '@fb/db';
import { notifyStaff } from '@fb/mail';
import { findPlatform, type PlatformPromoCodes } from '@fb/platforms';
import type { FriendSettings, SkipReason } from '@fb/shared/friends';
import { connectorContext } from './connectors';
import { closeCode, tellWebsite } from './friend-notices';
import { freeFriendCode, friendProgram, friendRulesAt } from './friends';
import { PROMO_RETRY_MINUTES, type PushResult } from './promo-push';

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;
const DAY = 86_400_000;
const NOT_GIVEN_YET = ['WAITING', 'REVIEW', 'TO_APPROVE', 'APPROVED'] as const;

/** Cash to traders stays off until the lawyer has answered (docs/OPEN-ITEMS.md 2.8). */
export const friendCashAllowed = (env: NodeJS.ProcessEnv = process.env) => env.FRIENDS_ALLOW_CASH === 'true';

export class FriendError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'FriendError';
  }
}

async function refuse(
  tx: Tx,
  ids: string[],
  reason: SkipReason,
  note: string | null,
  now: Date,
): Promise<number> {
  if (!ids.length) return 0;
  const r = await tx.friendReward.updateMany({
    where: { id: { in: ids }, status: { in: [...NOT_GIVEN_YET] } },
    data: { status: 'REJECTED', reason, note, error: null },
  });
  if (r.count) await closeCode(tx, ids, now);
  return r.count;
}

/** Marks an approved reward as given, once. The website hears of it in the same transaction. */
async function markGiven(
  tx: Tx,
  rewardId: string,
  a: { now: Date; by?: string | null; reference?: string | null },
): Promise<boolean> {
  const r = await tx.friendReward.updateMany({
    where: { id: rewardId, status: 'APPROVED' },
    data: {
      status: 'GIVEN',
      givenAt: a.now,
      givenById: a.by ?? null,
      reference: a.reference?.trim() || null,
      error: null,
    },
  });
  if (r.count) await tellWebsite(tx, 'friend_reward.given', rewardId, a.now);
  return r.count === 1;
}

// ─── The worker ──────────────────────────────────────────────────────

const NO_ENDPOINT =
  'No webhook takes “friend_reward.given” yet: add one for the website under Webhooks, or give credit as a code';
const NO_PLATFORM = 'No connected trading platform takes promo codes yet';

/** Starts giving one approved reward: makes its code, or tells the website. Cash is paid by staff. */
async function give(prisma: PrismaClient, id: string, settings: FriendSettings, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM friend_rewards WHERE id = ${id} AND status = 'APPROVED' FOR NO KEY UPDATE SKIP LOCKED`;
    if (!locked) return false;
    const r = await tx.friendReward.findUniqueOrThrow({ where: { id }, include: { code: true } });
    if (r.kind === 'CASH' || r.code) return false;
    if (r.kind === 'CREDIT' && settings.creditBy === 'WEBSITE') {
      const told = await tx.webhookEndpoint.count({
        where: { brandId: r.brandId, isActive: true, events: { has: 'friend_reward.given' } },
      });
      if (told) return markGiven(tx, id, { now });
      if (r.error !== NO_ENDPOINT)
        await tx.friendReward.update({ where: { id }, data: { error: NO_ENDPOINT } });
      return false;
    }
    await tx.friendCode.create({
      data: {
        brandId: r.brandId,
        kind: 'REWARD',
        rewardId: r.id,
        code: await freeFriendCode(tx, r.brandId, settings.rewardCodePattern),
        discountType: r.kind === 'DISCOUNT' ? 'PERCENTAGE' : 'FIXED',
        value: (r.kind === 'DISCOUNT' ? r.percent : r.amountCents) ?? 0,
        currency: r.currency,
        maxUses: 1,
        expiresAt: r.codeDays ? new Date(now.getTime() + r.codeDays * DAY) : null,
        changedAt: now,
        createdAt: now,
      },
    });
    return true;
  });
}

export interface FriendSettlement {
  /** Rewards whose waiting time ended */
  due: number;
  /** Codes made and credit handed to the website */
  given: number;
}

export async function settleFriendRewards(
  prisma: PrismaClient,
  opts: {
    now?: Date;
    /** Only these traders' friends (tests, which share the database) */
    memberIds?: string[];
    limit?: number;
  } = {},
): Promise<FriendSettlement> {
  const now = opts.now ?? new Date();
  const only = opts.memberIds ? { memberId: { in: opts.memberIds } } : {};
  const due = { ...only, status: 'WAITING' as const, dueAt: { lte: now } };
  const toGive = { ...only, status: 'APPROVED' as const, kind: { not: 'CASH' as const }, code: null };
  const out: FriendSettlement = { due: 0, given: 0 };
  const brands = await prisma.friendReward.findMany({
    where: { OR: [due, toGive] },
    distinct: ['brandId'],
    select: { brandId: true },
  });
  for (const { brandId } of brands) {
    const { settings } = await friendProgram(prisma, brandId);
    const auto = settings.approval === 'AUTO';
    const moved = await prisma.friendReward.updateMany({
      where: { ...due, brandId },
      data: auto ? { status: 'APPROVED', approvedAt: now } : { status: 'TO_APPROVE' },
    });
    out.due += moved.count;
    if (moved.count) await tellApprovers(prisma, brandId, now);
    const approved = await prisma.friendReward.findMany({
      where: { ...toGive, brandId },
      orderBy: { approvedAt: 'asc' },
      select: { id: true },
      take: opts.limit ?? 200,
    });
    for (const r of approved) if (await give(prisma, r.id, settings, now)) out.given++;
  }
  return out;
}

/** Once a day, however many fall due: rewards to approve, or approved cash to pay. */
async function tellApprovers(db: Db, brandId: string, now: Date) {
  const cash = { brandId, status: 'APPROVED' as const, kind: 'CASH' as const };
  for (const [state, title, where] of [
    ['TO_APPROVE', 'Refer a friend: rewards to approve', { brandId, status: 'TO_APPROVE' as const }],
    ['APPROVED', 'Refer a friend: cash rewards to pay', cash],
  ] as const)
    if (await db.friendReward.count({ where }))
      await notifyStaff(db, {
        permission: 'friends.approve',
        affiliateId: null,
        category: 'friend_rewards',
        kind: 'staff.friend_rewards',
        title,
        url: `/admin/friends?state=${state}`,
        dedupeKey: `friend_rewards:${brandId}:${state}:${now.toISOString().slice(0, 10)}`,
        now,
      });
}

// ─── Codes on the trading platform ───────────────────────────────────

/** Every trader's own code gives what the rules say now: made, changed or switched off here. */
async function syncWelcomeCodes(prisma: PrismaClient, brandId: string, now: Date, memberIds?: string[]) {
  const [program, current, brand] = await Promise.all([
    friendProgram(prisma, brandId),
    friendRulesAt(prisma, brandId, now),
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { baseCurrency: true } }),
  ]);
  const percent = program.enabled && program.settings.typedCodes ? (current?.rules.welcomePercent ?? 0) : 0;
  const members = memberIds ?? null;
  if (percent)
    await prisma.$executeRaw`
      INSERT INTO friend_codes (id, brand_id, code, kind, member_id, discount_type, value, currency, active, changed_at, created_at)
      SELECT gen_random_uuid()::text, m.brand_id, m.code, 'WELCOME', m.id, 'PERCENTAGE', ${percent}::int,
             ${brand.baseCurrency}, true, ${now}::timestamp, ${now}::timestamp
      FROM friend_members m
      WHERE m.brand_id = ${brandId} AND m.status = 'ACTIVE'
        AND (${members}::text[] IS NULL OR m.id = ANY(${members}::text[]))
        AND NOT EXISTS (SELECT 1 FROM friend_codes c WHERE c.member_id = m.id)
      ON CONFLICT DO NOTHING`;
  // `active` and the percentage follow the rules, the settings and whether the trader is blocked
  await prisma.$executeRaw`
    UPDATE friend_codes c
    SET active = w.active, value = CASE WHEN w.active THEN ${percent}::int ELSE c.value END, changed_at = ${now}::timestamp
    FROM (SELECT m.id, (m.status = 'ACTIVE' AND ${percent}::int > 0) AS active FROM friend_members m
          WHERE m.brand_id = ${brandId}) w
    WHERE c.member_id = w.id AND c.kind = 'WELCOME'
      AND (${members}::text[] IS NULL OR w.id = ANY(${members}::text[]))
      AND (c.active <> w.active OR (w.active AND c.value <> ${percent}::int))`;
}

/**
 * Pushes codes that are new or changed to the brand's first active connector whose platform takes
 * promo codes, like the partners' coupons (pushPromoCodes). One that failed is tried again later,
 * and the reward shows why it waits.
 */
export async function pushFriendCodes(
  prisma: PrismaClient,
  opts: {
    now?: Date;
    fetch?: typeof fetch;
    connectorIds?: string[];
    /** Only codes of these traders and their friends (tests) */
    memberIds?: string[];
    limit?: number;
  } = {},
): Promise<PushResult> {
  const now = opts.now ?? new Date();
  const result: PushResult = { pushed: 0, failed: 0, skipped: 0 };
  const programs = await prisma.friendProgram.findMany({ select: { brandId: true } });
  if (!programs.length) return result;
  const connectors = await prisma.connector.findMany({
    where: {
      status: { in: ['ACTIVE', 'ERROR'] },
      ...(opts.connectorIds && { id: { in: opts.connectorIds } }),
    },
    orderBy: { createdAt: 'asc' },
  });
  const retryBefore = new Date(now.getTime() - PROMO_RETRY_MINUTES * 60_000);
  for (const { brandId } of programs) {
    await syncWelcomeCodes(prisma, brandId, now, opts.memberIds);
    const ids = opts.memberIds ?? null;
    const due = await prisma.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM friend_codes c LEFT JOIN friend_rewards r ON r.id = c.reward_id
      WHERE c.brand_id = ${brandId}
        AND (${ids}::text[] IS NULL OR COALESCE(c.member_id, r.member_id) = ANY(${ids}::text[]))
        AND (c.pushed_at IS NULL OR c.changed_at > c.pushed_at
          OR (c.push_error IS NOT NULL AND c.pushed_at < ${retryBefore}::timestamp))
      ORDER BY c.kind DESC, c.changed_at LIMIT ${opts.limit ?? 200}`;
    if (!due.length) continue;
    const connector = connectors.find(
      (c) => c.brandId === brandId && findPlatform(c.platform)?.createPromoCodes,
    );
    const codes = await prisma.friendCode.findMany({ where: { id: { in: due.map((d) => d.id) } } });
    codes.sort((a, b) => due.findIndex((d) => d.id === a.id) - due.findIndex((d) => d.id === b.id));
    let api: PlatformPromoCodes | undefined;
    for (const c of codes) {
      const platformId = connector && c.pushConnectorId === connector.id ? c.platformCodeId : null;
      if (!c.active && !platformId) {
        // Never on the platform, so there is nothing to switch off
        await pushed(prisma, c, now, {});
        result.skipped++;
        continue;
      }
      try {
        if (!connector) throw new Error(NO_PLATFORM);
        api ??= findPlatform(connector.platform)?.createPromoCodes?.(
          connectorContext(connector, { fetch: opts.fetch }),
        );
        if (!api) throw new Error(NO_PLATFORM);
        const saved = await api.upsert(
          {
            code: c.code,
            discountType: c.discountType === 'FIXED' ? 'FIXED' : 'PERCENTAGE',
            value: c.value,
            currency: c.currency,
            maxUses: c.maxUses,
            startsAt: null,
            expiresAt: c.expiresAt,
            active: c.active,
            partnerRef: null,
          },
          platformId,
        );
        await pushed(prisma, c, now, { platformCodeId: saved.id, pushConnectorId: connector.id });
        result.pushed++;
      } catch (e) {
        await pushed(prisma, c, now, {
          pushError: (e instanceof Error ? e.message : String(e)).slice(0, 500),
        });
        result.failed++;
      }
    }
  }
  return result;
}

/** Writes how a push went; a reward whose code the platform now has is given. */
async function pushed(
  prisma: PrismaClient,
  c: FriendCode,
  now: Date,
  r: { platformCodeId?: string; pushConnectorId?: string; pushError?: string },
) {
  await prisma.$transaction(async (tx) => {
    await tx.friendCode.update({
      where: { id: c.id },
      data: { ...r, pushError: r.pushError ?? null, pushedAt: now },
    });
    if (!c.rewardId || !c.active) return;
    if (!r.pushError) await markGiven(tx, c.rewardId, { now });
    else
      await tx.friendReward.updateMany({
        where: { id: c.rewardId, status: 'APPROVED' },
        data: { error: r.pushError },
      });
  });
}

// ─── Staff decide ────────────────────────────────────────────────────

/** A purchase held by the fraud rules: approving lets the waiting time run on, rejecting ends it. */
export async function decideFriendReview(
  prisma: PrismaClient,
  a: {
    brandId: string;
    reviewId: string;
    approve: boolean;
    note?: string | null;
    by?: string | null;
    now?: Date;
  },
) {
  const note = a.note?.trim() || null;
  if (!a.approve && !note) throw new FriendError(400, 'Write why the purchase is rejected');
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.friendReview.updateMany({
      where: { id: a.reviewId, brandId: a.brandId, status: 'PENDING' },
      data: {
        status: a.approve ? 'APPROVED' : 'REJECTED',
        note,
        decidedById: a.by ?? null,
        decidedAt: a.now ?? new Date(),
      },
    });
    const review = await tx.friendReview.findFirst({ where: { id: a.reviewId, brandId: a.brandId } });
    if (!review) throw new FriendError(404, 'Review not found');
    if (!claimed.count) throw new FriendError(409, 'This purchase was decided already');
    const rewards = await tx.friendReward.updateMany({
      where: { eventId: review.eventId, status: 'REVIEW' },
      data: a.approve ? { status: 'WAITING' } : { status: 'REJECTED', reason: 'FRAUD', note },
    });
    return { review, rewards: rewards.count };
  });
}

export type RewardDecision = 'approve' | 'refuse' | 'given';

/** Approves, refuses or marks rewards as given (cash paid, or given by hand); returns those changed. */
export async function decideFriendRewards(
  prisma: PrismaClient,
  a: {
    brandId: string;
    ids: string[];
    action: RewardDecision;
    note?: string | null;
    reference?: string | null;
    by?: string | null;
    now?: Date;
  },
): Promise<string[]> {
  const now = a.now ?? new Date();
  const note = a.note?.trim() || null;
  const rows = await prisma.friendReward.findMany({
    where: { brandId: a.brandId, id: { in: a.ids } },
    select: { id: true, kind: true },
  });
  if (rows.length < new Set(a.ids).size) throw new FriendError(404, 'A reward in the list was not found');
  if (a.action === 'refuse' && !note) throw new FriendError(400, 'Write why the reward is refused');
  if (a.action === 'given') {
    if (!a.reference?.trim())
      throw new FriendError(400, 'Write how it was given, e.g. the payment reference');
    if (rows.some((r) => r.kind === 'CASH') && !friendCashAllowed())
      throw new FriendError(403, 'Cash rewards are switched off on this server (FRIENDS_ALLOW_CASH)');
  }
  return prisma.$transaction(async (tx) => {
    const done: string[] = [];
    for (const { id } of rows) {
      let ok: boolean;
      if (a.action === 'refuse') ok = (await refuse(tx, [id], 'STAFF', note, now)) === 1;
      else if (a.action === 'given') {
        ok = await markGiven(tx, id, { now, by: a.by, reference: a.reference });
        // Given by hand because its code never reached the platform: not both
        if (ok)
          await tx.friendCode.updateMany({
            where: { rewardId: id, platformCodeId: null },
            data: { active: false, changedAt: now },
          });
      } else {
        const r = await tx.friendReward.updateMany({
          where: { id, status: 'TO_APPROVE' },
          data: { status: 'APPROVED', approvedAt: now, approvedById: a.by ?? null },
        });
        ok = r.count === 1;
      }
      if (ok) done.push(id);
    }
    if (!done.length) throw new FriendError(409, 'These rewards were changed meanwhile: reload the list');
    return done;
  });
}

/** Staff block a trader (their rewards not given yet are refused) or let them invite again. */
export async function setMemberStatus(
  prisma: PrismaClient,
  a: { brandId: string; memberId: string; block: boolean; reason?: string | null; now?: Date },
): Promise<{ code: string; refused: number }> {
  const now = a.now ?? new Date();
  const reason = a.reason?.trim() || null;
  if (a.block && !reason) throw new FriendError(400, 'Write why the trader is blocked');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM friend_members WHERE id = ${a.memberId} FOR NO KEY UPDATE`;
    const m = await tx.friendMember.findFirst({ where: { id: a.memberId, brandId: a.brandId } });
    if (!m) throw new FriendError(404, 'Trader not found');
    await tx.friendMember.update({
      where: { id: m.id },
      data: a.block
        ? { status: 'BLOCKED', blockedReason: reason, blockedAt: now }
        : { status: 'ACTIVE', blockedReason: null, blockedAt: null },
    });
    if (!a.block) return { code: m.code, refused: 0 };
    const open = await tx.friendReward.findMany({
      where: { memberId: m.id, side: 'REFERRER', status: { in: [...NOT_GIVEN_YET] } },
      select: { id: true },
    });
    const ids = open.map((r) => r.id);
    return { code: m.code, refused: await refuse(tx, ids, 'BLOCKED', reason, now) };
  });
}
