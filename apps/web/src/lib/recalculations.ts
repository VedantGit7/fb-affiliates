/** Recalculation runs (SPEC MTR-7) for the admin: shaped for the UI, with partner and plan names. */
import type { Prisma } from '@fb/db';
import type { RecalcSummary } from '@fb/engine';
import { prisma } from '@/lib/prisma';

export const runInclude = {
  createdBy: { select: { name: true } },
  appliedBy: { select: { name: true } },
} as const;

type Row = Prisma.RecalculationRunGetPayload<{ include: typeof runInclude }>;

export async function presentRun(r: Row, detail: boolean) {
  const summary = (r.summary ?? {}) as Partial<RecalcSummary>;
  const affiliateIds = [
    ...new Set([
      ...(r.affiliateId ? [r.affiliateId] : []),
      ...(detail ? (summary.byAffiliate ?? []).map((a) => a.affiliateId) : []),
    ]),
  ];
  const planIds = [
    ...new Set([
      ...(r.planId ? [r.planId] : []),
      ...(detail ? (summary.changes ?? []).map((c) => c.planId) : []),
    ]),
  ].filter((x): x is string => !!x);
  const [affiliates, plans] = await Promise.all([
    affiliateIds.length
      ? prisma.affiliate.findMany({
          where: { id: { in: affiliateIds } },
          select: { id: true, referralCode: true, user: { select: { name: true } } },
        })
      : [],
    planIds.length
      ? prisma.commissionPlan.findMany({ where: { id: { in: planIds } }, select: { id: true, name: true } })
      : [],
  ]);
  const who = (id: string | null) => {
    const a = affiliates.find((x) => x.id === id);
    return a ? { id: a.id, referralCode: a.referralCode, name: a.user.name } : null;
  };
  const planName = (id: string | null) => plans.find((p) => p.id === id)?.name ?? null;
  return {
    id: r.id,
    status: r.status,
    fromDate: r.fromDate,
    toDate: r.toDate,
    affiliate: who(r.affiliateId),
    plan: r.planId ? { id: r.planId, name: planName(r.planId) } : null,
    events: r.events,
    changes: r.changes,
    deltaCents: r.deltaCents,
    createdBy: r.createdBy?.name ?? null,
    createdAt: r.createdAt,
    appliedBy: r.appliedBy?.name ?? null,
    appliedAt: r.appliedAt,
    ...(detail && {
      byAffiliate: (summary.byAffiliate ?? []).map((a) => ({ ...a, affiliate: who(a.affiliateId) })),
      byKind: summary.byKind ?? [],
      list: (summary.changes ?? []).map((c) => ({
        ...c,
        planName: planName(c.planId),
        affiliate: who(c.affiliateId),
      })),
      more: summary.more ?? 0,
      skipped: summary.skipped ?? 0,
    }),
  };
}
