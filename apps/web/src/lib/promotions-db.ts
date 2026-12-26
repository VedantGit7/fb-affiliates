/** Database helpers for boosts and bounties (server only). */

import { brandNow } from '@/lib/brand-context';
import { prisma } from '@/lib/prisma';

/** Partners by ID or referral code, or which one was not found. */
export async function resolveAffiliates(raw: string[]): Promise<{ ids: string[] } | { error: string }> {
  const wanted = [...new Set(raw.map((r) => r.trim()).filter(Boolean))];
  if (!wanted.length) return { ids: [] };
  const found = await prisma.affiliate.findMany({
    where: {
      brandId: brandNow(),
      OR: [{ id: { in: wanted } }, { referralCode: { in: wanted, mode: 'insensitive' } }],
    },
    select: { id: true, referralCode: true },
  });
  const missing = wanted.find(
    (w) => !found.some((f) => f.id === w || f.referralCode.toLowerCase() === w.toLowerCase()),
  );
  if (missing) return { error: `partner “${missing}” not found (use the ID or referral code)` };
  return { ids: [...new Set(found.map((f) => f.id))] };
}

/** What each promotion paid so far, and the names of the partners they target. */
export async function promotionStats(rows: { id: string; affiliateIds: string[] }[]) {
  const ids = rows.map((r) => r.id);
  const [sums, awards, affiliates] = await Promise.all([
    prisma.commission.groupBy({
      by: ['promotionId'],
      where: { promotionId: { in: ids }, status: { notIn: ['REJECTED', 'CANCELLED'] } },
      _sum: { amountCents: true, reversedCents: true },
      _count: { _all: true },
    }),
    prisma.promotionAward.groupBy({
      by: ['promotionId'],
      where: { promotionId: { in: ids } },
      _count: { _all: true },
    }),
    prisma.affiliate.findMany({
      where: { id: { in: [...new Set(rows.flatMap((r) => r.affiliateIds))] } },
      select: { id: true, referralCode: true, user: { select: { name: true } } },
    }),
  ]);
  const stats = new Map<string, { commissions: number; paidCents: number; awards: number }>();
  for (const id of ids) {
    const s = sums.find((x) => x.promotionId === id);
    stats.set(id, {
      commissions: s?._count._all ?? 0,
      paidCents: (s?._sum.amountCents ?? 0) - (s?._sum.reversedCents ?? 0),
      awards: awards.find((a) => a.promotionId === id)?._count._all ?? 0,
    });
  }
  const names = new Map(affiliates.map((a) => [a.id, { referralCode: a.referralCode, name: a.user.name }]));
  return { stats, names };
}
