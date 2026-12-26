/** Boosts and bounties (SPEC BEY-13): list and create. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { unknownPlanKpis } from '@/lib/kpi-dictionary';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { createPromotionSchema, presentPromotion } from '@/lib/promotions';
import { promotionStats, resolveAffiliates } from '@/lib/promotions-db';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const [rows, groups] = await Promise.all([
    prisma.promotion.findMany({
      where: { brandId: brandNow() },
      include: { createdBy: { select: { name: true } } },
      orderBy: [{ status: 'asc' }, { endsAt: 'desc' }],
      take: 200,
    }),
    prisma.partnerGroup.findMany({ where: { brandId: brandNow() }, select: { id: true, name: true } }),
  ]);
  const { stats, names } = await promotionStats(rows);
  const now = new Date();
  return NextResponse.json({
    promotions: rows.map((p) =>
      presentPromotion(p, stats.get(p.id) ?? { commissions: 0, paidCents: 0, awards: 0 }, names, now),
    ),
    groups,
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = createPromotionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  const p = parsed.data;
  const affiliates = await resolveAffiliates(p.affiliates);
  if ('error' in affiliates) return NextResponse.json({ error: affiliates.error }, { status: 400 });
  const groups = await prisma.partnerGroup.count({
    where: { id: { in: p.partnerGroupIds }, brandId: brandNow() },
  });
  if (groups !== new Set(p.partnerGroupIds).size)
    return NextResponse.json({ error: 'a partner group was not found' }, { status: 400 });
  if (p.kind === 'BOUNTY') {
    const unknown = (await unknownPlanKpis(prisma, [p.kpi as string]))[0];
    if (unknown) return NextResponse.json({ error: `unknown KPI “${unknown}”` }, { status: 400 });
  }
  const boost = p.kind === 'BOOST';
  const row = await prisma.promotion.create({
    data: {
      brandId: brandNow(),
      kind: p.kind,
      name: p.name,
      description: p.description ?? null,
      startsAt: p.startsAt,
      endsAt: p.endsAt,
      affiliateIds: affiliates.ids,
      partnerGroupIds: [...new Set(p.partnerGroupIds)],
      revSharePercent: boost ? (p.revSharePercent ?? null) : null,
      cpaCents: boost ? (p.cpaCents ?? null) : null,
      kpi: boost ? null : p.kpi,
      target: boost ? null : p.target,
      amountCents: boost ? null : p.amountCents,
      createdById: staff?.userId ?? null,
    },
    include: { createdBy: { select: { name: true } } },
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'promotion.create',
    objectType: 'promotion',
    objectId: row.id,
    payload: {
      kind: row.kind,
      name: row.name,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      affiliates: row.affiliateIds.length,
      groups: row.partnerGroupIds.length,
    },
  });
  const { stats, names } = await promotionStats([row]);
  return NextResponse.json(
    {
      promotion: presentPromotion(
        row,
        stats.get(row.id) ?? { commissions: 0, paidCents: 0, awards: 0 },
        names,
      ),
    },
    { status: 201 },
  );
}
