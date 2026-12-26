/**
 * Per-partner totals for the admin Partners list, from the platform data (traders, events,
 * commissions) rather than the old Refferq counters. Clicks come from the daily report totals:
 * counting a busy partner's raw clicks took seconds on a full database (step 5.3).
 */
import type { PrismaClient } from '@fb/db';

export interface PartnerStats {
  /** Tracked clicks, bots left out */
  clicks: number;
  /** Traders attributed to the partner */
  leads: number;
  /** Attributed traders who have bought at least once */
  customers: number;
  /** Net sales in base currency: purchases and resets minus refunds and chargebacks */
  revenueCents: number;
  /** Commission earned, net of reversals (rejected and cancelled lines left out) */
  earningsCents: number;
}

const EMPTY: PartnerStats = { clicks: 0, leads: 0, customers: 0, revenueCents: 0, earningsCents: 0 };

export async function partnerStats(
  db: Pick<PrismaClient, 'trader' | 'platformEvent' | 'commission' | '$queryRaw'>,
  affiliateIds: string[],
): Promise<Map<string, PartnerStats>> {
  const stats = new Map<string, PartnerStats>(affiliateIds.map((id) => [id, { ...EMPTY }]));
  if (!affiliateIds.length) return stats;
  const where = { affiliateId: { in: affiliateIds } };
  const [clicks, traders, customers, events, commissions] = await Promise.all([
    db.$queryRaw<{ affiliate_id: string; n: bigint }[]>`
      SELECT affiliate_id, SUM(clicks)::bigint AS n FROM daily_stats
      WHERE affiliate_id = ANY(${affiliateIds}::text[]) GROUP BY 1`,
    db.trader.groupBy({ by: ['affiliateId'], where, _count: { _all: true } }),
    db.trader.groupBy({
      by: ['affiliateId'],
      where: { ...where, firstPurchaseAt: { not: null } },
      _count: { _all: true },
    }),
    db.platformEvent.groupBy({
      by: ['affiliateId', 'type'],
      where: { ...where, status: 'PROCESSED', type: { in: ['PURCHASE', 'RESET', 'REFUND', 'CHARGEBACK'] } },
      _sum: { netBaseCents: true },
    }),
    db.commission.groupBy({
      by: ['affiliateId'],
      where: { ...where, status: { notIn: ['REJECTED', 'CANCELLED', 'REVERSED'] } },
      _sum: { amountCents: true, reversedCents: true },
    }),
  ]);
  const at = (id: string | null) => (id ? stats.get(id) : undefined);
  for (const row of clicks) {
    const s = at(row.affiliate_id);
    if (s) s.clicks = Number(row.n);
  }
  for (const row of traders) {
    const s = at(row.affiliateId);
    if (s) s.leads = row._count._all;
  }
  for (const row of customers) {
    const s = at(row.affiliateId);
    if (s) s.customers = row._count._all;
  }
  for (const row of events) {
    const s = at(row.affiliateId);
    const cents = row._sum.netBaseCents ?? 0;
    if (s) s.revenueCents += row.type === 'PURCHASE' || row.type === 'RESET' ? cents : -cents;
  }
  for (const row of commissions) {
    const s = at(row.affiliateId);
    if (s) s.earningsCents = (row._sum.amountCents ?? 0) - (row._sum.reversedCents ?? 0);
  }
  return stats;
}
