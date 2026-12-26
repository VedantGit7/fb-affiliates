/**
 * What is on offer for the partner right now (SPEC BEY-13, COM-10): running and upcoming boosts,
 * bounties with their progress (and whether they are won), and where the partner stands in their
 * plan's tiers this period. The portal shows them with a countdown.
 */
import { partnerKpis, tierStatus } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { kpiCatalogue } from '@/lib/kpi-dictionary';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

/** Promotions starting within this many days are shown as coming up */
const UPCOMING_DAYS = 14;

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  const { id, brandId } = me.affiliate;
  const now = new Date();
  const affiliate = await prisma.affiliate.findUniqueOrThrow({
    where: { id },
    select: { partnerGroupId: true },
  });
  const [promotions, awards, tier, catalogue] = await Promise.all([
    prisma.promotion.findMany({
      where: {
        brandId,
        status: 'ACTIVE',
        endsAt: { gt: now },
        startsAt: { lte: new Date(now.getTime() + UPCOMING_DAYS * 86_400_000) },
        OR: [
          { affiliateIds: { isEmpty: true }, partnerGroupIds: { isEmpty: true } },
          { affiliateIds: { has: id } },
          ...(affiliate.partnerGroupId ? [{ partnerGroupIds: { has: affiliate.partnerGroupId } }] : []),
        ],
      },
      orderBy: [{ endsAt: 'asc' }],
      take: 20,
    }),
    prisma.promotionAward.findMany({
      where: { affiliateId: id },
      select: { promotionId: true, createdAt: true },
    }),
    tierStatus(prisma, { brandId, affiliateId: id, at: now }),
    kpiCatalogue(prisma, brandId),
  ]);
  const labelOf = (key: string) => catalogue.find((k) => k.key === key);
  const won = new Map(awards.map((a) => [a.promotionId, a.createdAt]));

  const offers = await Promise.all(
    promotions.map(async (p) => {
      const running = p.startsAt <= now;
      let progress: number | null = null;
      if (p.kind === 'BOUNTY' && running && p.kpi && !won.has(p.id)) {
        const values = await partnerKpis(prisma, { brandId, affiliateId: id, from: p.startsAt, to: now });
        progress = values[p.kpi] ?? null;
      }
      const kpi = p.kpi ? labelOf(p.kpi) : undefined;
      return {
        id: p.id,
        kind: p.kind,
        name: p.name,
        description: p.description,
        startsAt: p.startsAt,
        endsAt: p.endsAt,
        state: running ? 'RUNNING' : 'UPCOMING',
        revSharePercent: p.revSharePercent == null ? null : Number(p.revSharePercent),
        cpaCents: p.cpaCents,
        kpi: p.kpi ? { key: p.kpi, label: kpi?.label ?? p.kpi, kind: kpi?.kind ?? 'number' } : null,
        target: p.target,
        amountCents: p.amountCents,
        progress,
        wonAt: won.get(p.id) ?? null,
      };
    }),
  );
  const tierKpi = tier ? labelOf(tier.tiers.kpi) : undefined;
  return NextResponse.json({
    now,
    offers,
    tier: tier && {
      planName: tier.planName,
      period: { key: tier.period.key, start: tier.period.start, end: tier.period.end },
      mode: tier.tiers.mode,
      kpi: { key: tier.tiers.kpi, label: tierKpi?.label ?? tier.tiers.kpi, kind: tierKpi?.kind ?? 'number' },
      value: tier.value,
      level: tier.level,
      levels: tier.tiers.levels.map((l) => ({
        from: l.from,
        revSharePercent: l.revSharePercent == null ? null : Number(l.revSharePercent),
        cpaCents: l.cpaCents ?? null,
      })),
      next: tier.next,
    },
  });
}
