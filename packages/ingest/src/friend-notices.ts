/** What the rest of refer a friend shares: telling the website, and switching a reward's code off. */
import type { Prisma } from '@fb/db';
import { queueWebhook } from './webhooks';

type Tx = Prisma.TransactionClient;

/** The rewards' promo codes stop working: the next push tells the platform. */
export const closeCode = (tx: Tx, rewardIds: string[], now: Date) =>
  tx.friendCode.updateMany({
    where: { rewardId: { in: rewardIds }, active: true },
    data: { active: false, changedAt: now },
  });

/** Queues a webhook about a reward, once per reward and type. Returns how many endpoints get it. */
export async function tellWebsite(
  tx: Tx,
  type: 'friend_reward.given' | 'friend_reward.taken_back',
  rewardId: string,
  now: Date,
): Promise<number> {
  const r = await tx.friendReward.findUniqueOrThrow({
    where: { id: rewardId },
    include: {
      trader: { select: { externalId: true, platform: true } },
      event: { select: { externalId: true } },
      code: true,
    },
  });
  return queueWebhook(
    tx,
    type,
    `${type}:${rewardId}`,
    {
      reward_id: r.id,
      trader_id: r.trader.externalId,
      platform: r.trader.platform,
      for: r.side === 'REFERRER' ? 'referrer' : 'friend',
      kind: r.kind,
      percent: r.percent,
      amount_cents: r.amountCents,
      currency: r.currency,
      code: r.code?.code ?? null,
      code_expires_at: r.code?.expiresAt?.toISOString() ?? null,
      code_used: !!r.code?.uses,
      order_id: r.event.externalId,
      ...(type === 'friend_reward.taken_back' && { was_given: !!r.givenAt }),
      at: now.toISOString(),
    },
    { now, brandId: r.brandId },
  );
}
