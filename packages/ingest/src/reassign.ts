/**
 * Staff reassign a trader to another partner (SPEC TRK-13, ADM-7).
 * The trader's later events credit the new partner; events already processed keep the
 * commissions they made (a refund still reverses the commission of the partner who earned it).
 * Every change is kept in trader_attributions with the reason. Taking the partner away entirely
 * is not offered: the next event would attribute the trader again from their click.
 *
 * A move can also be scheduled for a later day (bulk reassignment, TRK-13): it waits in
 * scheduled_reassignments and the worker applies it when due (applyDueReassignments). A date in
 * the past is not offered: events already processed keep their partner, so backdating would
 * only pretend.
 */
import type { PrismaClient } from '@fb/db';

export interface ReassignResult {
  ok: boolean;
  error?: string;
  fromAffiliateId?: string | null;
}

export async function reassignTrader(
  prisma: PrismaClient,
  input: {
    traderId: string;
    toAffiliateId: string;
    reason: string;
    staffId: string | null;
    now?: Date;
  },
): Promise<ReassignResult> {
  const reason = input.reason.trim();
  if (!reason) return { ok: false, error: 'Enter a reason' };
  return prisma.$transaction(async (tx) => {
    // The same lock event processing takes, so a purchase being processed sees one partner or the other
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM traders WHERE id = ${input.traderId} FOR NO KEY UPDATE`;
    if (!locked.length) return { ok: false, error: 'Trader not found' };
    const trader = await tx.trader.findUniqueOrThrow({
      where: { id: input.traderId },
      select: { brandId: true, affiliateId: true },
    });
    if (trader.affiliateId === input.toAffiliateId)
      return { ok: false, error: 'The trader already has this partner' };
    const to = await tx.affiliate.findUnique({
      where: { id: input.toAffiliateId },
      select: { brandId: true, status: true },
    });
    if (!to || to.brandId !== trader.brandId) return { ok: false, error: 'Partner not found' };
    if (to.status !== 'ACTIVE') return { ok: false, error: 'Only an active partner can be given traders' };
    const at = input.now ?? new Date();
    await tx.trader.update({
      where: { id: input.traderId },
      data: {
        affiliateId: input.toAffiliateId,
        attributionMethod: 'MANUAL',
      },
    });
    await tx.traderAttribution.create({
      data: {
        traderId: input.traderId,
        fromAffiliateId: trader.affiliateId,
        toAffiliateId: input.toAffiliateId,
        method: 'MANUAL',
        reason,
        changedById: input.staffId,
        effectiveAt: at,
      },
    });
    return { ok: true, fromAffiliateId: trader.affiliateId };
  });
}

/**
 * Applies the scheduled moves that are due, oldest first. One that cannot be applied (the
 * partner is no longer active, the trader already has them) is closed with the reason, so staff
 * see it rather than it being retried for ever.
 */
export async function applyDueReassignments(
  prisma: PrismaClient,
  opts: { now?: Date; limit?: number } = {},
): Promise<{ applied: number; failed: number }> {
  const now = opts.now ?? new Date();
  const due = await prisma.scheduledReassignment.findMany({
    where: { appliedAt: null, cancelledAt: null, error: null, effectiveAt: { lte: now } },
    orderBy: { effectiveAt: 'asc' },
    take: opts.limit ?? 200,
  });
  let applied = 0;
  let failed = 0;
  for (const s of due) {
    // Claimed first (only while still open), so two workers never apply one twice
    const claimed = await prisma.scheduledReassignment.updateMany({
      where: { id: s.id, appliedAt: null, cancelledAt: null, error: null },
      data: { appliedAt: now },
    });
    if (!claimed.count) continue;
    const r = await reassignTrader(prisma, {
      traderId: s.traderId,
      toAffiliateId: s.toAffiliateId,
      reason: s.reason,
      staffId: s.createdById,
      now: s.effectiveAt,
    }).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    if (r.ok) applied++;
    else {
      await prisma.scheduledReassignment.update({
        where: { id: s.id },
        data: { appliedAt: null, error: (r.error ?? 'could not be applied').slice(0, 500) },
      });
      failed++;
    }
  }
  return { applied, failed };
}
