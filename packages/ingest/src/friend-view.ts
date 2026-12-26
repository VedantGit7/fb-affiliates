/**
 * What a trader sees in the refer-a-friend widget (RAF-1, BEY-15). The API service asks for it once
 * the website's signature has said who the trader is, and it never holds anybody else's details:
 * friends are numbers.
 */
import type { PrismaClient } from '@fb/db';
import { offersOf, type WidgetReward, type WidgetView } from '@fb/shared/friend-widget';
import { type FriendLook, isFriendLanguage } from '@fb/shared/friends';
import { friendMember, friendProgram, friendRulesAt, friendTermsOf } from './friends';

const LIST = 50;

/** Where the traders' links lead: the brand's tracking domain, or this server's tracker. */
export async function friendTrackerUrl(
  prisma: PrismaClient,
  brandId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const b = await prisma.brand.findUnique({ where: { id: brandId }, select: { trackingDomain: true } });
  const url = b?.trackingDomain
    ? `https://${b.trackingDomain}`
    : env.TRACKER_URL || env.NEXT_PUBLIC_TRACKER_URL || 'http://localhost:3200';
  return url.replace(/\/+$/, '');
}

export interface FriendViewResult {
  view: WidgetView;
  look: FriendLook;
}

export async function friendWidgetView(
  prisma: PrismaClient,
  a: {
    brandId: string;
    /** The trader's ID on the platform, from the signed token */
    traderExternalId: string;
    platform?: string;
    language?: string;
    now?: Date;
  },
): Promise<FriendViewResult> {
  const now = a.now ?? new Date();
  const program = await friendProgram(prisma, a.brandId);
  const { settings, look } = program;
  const [current, brand, trader] = await Promise.all([
    friendRulesAt(prisma, a.brandId, now),
    prisma.brand.findUniqueOrThrow({
      where: { id: a.brandId },
      select: { baseCurrency: true, portalLanguages: true },
    }),
    prisma.trader.findFirst({
      where: {
        brandId: a.brandId,
        platform: a.platform || settings.traderPlatform,
        externalId: a.traderExternalId,
      },
      select: { id: true },
    }),
  ]);
  const wanted = (a.language ?? '').toLowerCase().split('-')[0] ?? '';
  const language = isFriendLanguage(wanted) && brand.portalLanguages.includes(wanted) ? wanted : 'en';
  const view: WidgetView = {
    status: 'off',
    language,
    currency: brand.baseCurrency,
    link: '',
    code: '',
    welcomePercent: null,
    waitDays: current?.rules.waitDays ?? 0,
    offers: [],
    totals: { friends: 0, bought: 0, waiting: 0, given: 0 },
    friends: [],
    rewards: [],
  };
  // Rewards stay to be seen when the programme closes or the trader can no longer invite
  if (trader) await addRewards(prisma, view, trader.id, now);
  if (!program.enabled || !current) return { view, look };
  if (!trader) {
    view.status = current.rules.needsPurchase ? 'not_yet' : 'not_available';
    return { view, look };
  }
  const check = await friendMember(prisma, {
    brandId: a.brandId,
    traderId: trader.id,
    settings,
    rules: current.rules,
  });
  view.status = check.status;
  if (check.status !== 'ok') return { view, look };

  const products = await prisma.product.findMany({
    where: { id: { in: current.rules.rewards.flatMap((r) => r.productIds) } },
    select: { id: true, name: true },
  });
  view.link = `${await friendTrackerUrl(prisma, a.brandId)}/f/${check.member.code}`;
  view.offers = offersOf(current.rules, new Map(products.map((p) => [p.id, p.name])));
  if (settings.typedCodes) {
    view.code = check.member.code;
    // Promised only once the platform gives it
    const welcome = await prisma.friendCode.findUnique({ where: { memberId: check.member.id } });
    if (welcome?.active && welcome.platformCodeId) view.welcomePercent = welcome.value;
  }
  await addFriends(prisma, view, check.member.id);
  return { view, look };
}

async function addFriends(prisma: PrismaClient, view: WidgetView, memberId: string) {
  const rows = await prisma.$queryRaw<
    { number: number; joinedAt: Date; bought: boolean; refunded: boolean }[]
  >`
    SELECT r.number, r.joined_at AS "joinedAt",
      EXISTS (SELECT 1 FROM events e WHERE e.trader_id = r.trader_id AND e.type IN ('PURCHASE', 'RESET')
              AND e.status IN ('PROCESSED', 'UNATTRIBUTED') AND e.occurred_at >= r.joined_at) AS bought,
      COALESCE((SELECT bool_and(w.status = 'TAKEN_BACK') FROM friend_rewards w WHERE w.referral_id = r.id), false)
        AS refunded
    FROM friend_referrals r WHERE r.member_id = ${memberId} AND r.status = 'JOINED'
    ORDER BY r.number DESC`;
  view.totals.friends = rows.length;
  view.totals.bought = rows.filter((r) => r.bought && !r.refunded).length;
  view.friends = rows.slice(0, LIST).map((r) => ({
    number: r.number,
    joinedAt: r.joinedAt.toISOString(),
    state: r.refunded ? 'refunded' : r.bought ? 'bought' : 'joined',
  }));
}

async function addRewards(prisma: PrismaClient, view: WidgetView, traderId: string, now: Date) {
  const rows = await prisma.friendReward.findMany({
    where: { traderId },
    orderBy: [{ purchasedAt: 'desc' }, { id: 'desc' }],
    include: { referral: { select: { number: true } }, code: true },
  });
  const state = (r: (typeof rows)[number]): WidgetReward['state'] =>
    r.status === 'GIVEN'
      ? 'given'
      : r.status === 'REJECTED'
        ? 'rejected'
        : r.status === 'TAKEN_BACK'
          ? 'taken_back'
          : r.status === 'WAITING' && r.dueAt > now
            ? 'waiting'
            : 'checking';
  const rewards = rows.map<WidgetReward>((r) => {
    const s = state(r);
    // A code shows once the platform knows it
    const code = s === 'given' ? r.code : null;
    return {
      friend: r.side === 'REFERRER' ? r.referral.number : null,
      terms: friendTermsOf(r),
      state: s,
      readyAt: r.dueAt.toISOString(),
      code: code?.code ?? null,
      codeUntil: code?.expiresAt?.toISOString() ?? null,
      codeUsed: !!code?.uses,
    };
  });
  view.rewards = rewards.slice(0, LIST);
  view.totals.waiting = rewards.filter((r) => r.state === 'waiting' || r.state === 'checking').length;
  view.totals.given = rewards.filter((r) => r.state === 'given').length;
}
