/** Reads a partner's loyalty levels over time (loyalty-rules.ts says what they earn). */
import type { Prisma, PrismaClient } from '@fb/db';
import type { LoyaltyVersion } from '@fb/shared/loyalty';
import { type LoyaltyTrack, readLoyaltyRules } from './loyalty-rules';

type Db = PrismaClient | Prisma.TransactionClient;

const planSelect = {
  id: true,
  name: true,
  levels: { select: { id: true, name: true } },
  versions: {
    where: { status: 'APPROVED' },
    select: { id: true, version: true, effectiveFrom: true, rules: true },
    orderBy: { version: 'asc' },
  },
} satisfies Prisma.LoyaltyPlanSelect;

export type StoredVersion = LoyaltyVersion & { id: string };

/** The versions that can be read; one that cannot is left out, so nothing is paid by a guess. */
export function readVersions(
  rows: { id: string; version: number; effectiveFrom: Date; rules: unknown }[],
): StoredVersion[] {
  return rows.flatMap((v) => {
    const rules = readLoyaltyRules(v.rules);
    return rules ? [{ id: v.id, version: v.version, effectiveFrom: v.effectiveFrom, rules }] : [];
  });
}

export async function loyaltyTracks(db: Db, affiliateId: string): Promise<LoyaltyTrack[]> {
  const rows = await db.loyaltyStanding.findMany({
    where: { affiliateId },
    orderBy: [{ fromAt: 'asc' }, { createdAt: 'asc' }],
    select: { planId: true, levelId: true, fromAt: true, toAt: true },
  });
  if (!rows.length) return [];
  const plans = await db.loyaltyPlan.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.planId))] } },
    select: planSelect,
  });
  return plans.map((p) => ({
    planId: p.id,
    planName: p.name,
    levelNames: Object.fromEntries(p.levels.map((l) => [l.id, l.name])),
    versions: readVersions(p.versions),
    stays: rows.filter((r) => r.planId === p.id),
  }));
}
