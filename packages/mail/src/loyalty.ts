/**
 * Tells a partner their loyalty level changed, or is about to (GAM-1): the email and the
 * notification made with it. Given to @fb/engine's settleLoyalty and setLoyaltyLevel, which call
 * it in the change's transaction, so a level and its message go together.
 */
import type { Prisma } from '@fb/db';
import { localText } from '@fb/shared/loyalty';
import { offeredLanguage, queueEmail } from './outbox';

/** The same as @fb/engine's LoyaltyChange (the engine does not depend on this package). */
export interface LevelChange {
  kind: 'UP' | 'DOWN' | 'AT_RISK';
  planId: string;
  affiliateId: string;
  fromLevelId: string | null;
  toLevelId: string | null;
  bonusCents: number;
  periodsLeft: number | null;
  key: string;
  at: Date;
}

const KINDS = { UP: 'loyalty_level_up', DOWN: 'loyalty_level_down', AT_RISK: 'loyalty_at_risk' } as const;

export async function queueLoyaltyNotice(tx: Prisma.TransactionClient, c: LevelChange): Promise<void> {
  const [affiliate, plan, levels] = await Promise.all([
    tx.affiliate.findUnique({
      where: { id: c.affiliateId },
      select: {
        brandId: true,
        brand: { select: { baseCurrency: true } },
        userId: true,
        status: true,
        user: { select: { email: true, locale: true } },
      },
    }),
    tx.loyaltyPlan.findUnique({ where: { id: c.planId }, select: { name: true, names: true } }),
    tx.loyaltyLevel.findMany({
      where: { id: { in: [c.fromLevelId, c.toLevelId].filter((x): x is string => !!x) } },
    }),
  ]);
  if (affiliate?.status !== 'ACTIVE' || !plan) return;
  const locale = await offeredLanguage(tx, affiliate.user.locale, affiliate.brandId);
  const level = (id: string | null) => {
    const l = levels.find((x) => x.id === id);
    return {
      name: l ? localText(l.name, l.names, locale) : null,
      description: l ? localText(l.description, l.descriptions, locale) : '',
    };
  };
  const to = level(c.toLevelId);
  await queueEmail(tx, {
    kind: KINDS[c.kind],
    to: affiliate.user.email,
    userId: affiliate.userId,
    affiliateId: c.affiliateId,
    data: {
      plan: localText(plan.name, plan.names, locale),
      level: to.name,
      previousLevel: level(c.fromLevelId).name,
      description: to.description || null,
      bonusCents: c.bonusCents > 0 ? c.bonusCents : null,
      currency: affiliate.brand.baseCurrency,
      periodsLeft: c.periodsLeft,
    },
    dedupeKey: `loyalty:${c.key}:${c.affiliateId}`,
    now: c.at,
  });
}
